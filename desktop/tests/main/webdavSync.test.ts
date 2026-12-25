import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { decryptSyncJson, encryptSyncJson, isServiceError } from '../../src/main/services/crypto/envelopeCrypto'
import type { PreOverwriteBackupResult, SyncDataPort } from '../../src/main/services/ports'
import { SyncOverwriteTokenStore } from '../../src/main/services/sync/overwriteGuard'
import {
  SyncCredentialStore,
  validateWebdavUrl,
  type SecretCipher,
  type WebdavCredentials
} from '../../src/main/services/sync/syncCredentialStore'
import {
  buildWebdavObjectUrl,
  executeWebdavOverwrite,
  previewWebdavOverwrite,
  test as testWebdav,
  WEBDAV_SYNC_OBJECT,
  type FetchFn
} from '../../src/main/services/sync/webdavSync'
import { APP_ID, type CardStepSyncEnvelopeV1, type CreditCardRow } from '../../src/shared/types'

const tempDirs: string[] = []
async function makeTmpDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cardstep-webdav-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeCard(id: string, name: string, updatedAt: string): CreditCardRow {
  return {
    id,
    name,
    issuer: 'Bank',
    last4: '1234',
    currency: 'CNY',
    credit_limit_minor: 1000000,
    billing_day: 5,
    due_day: 23,
    repay_mode: 'manual',
    remind_days_json: '[3,1,0]',
    reminder_enabled: 1,
    annual_fee_mode: 'none',
    annual_fee_minor: 0,
    annual_fee_target_count: 0,
    annual_fee_target_minor: 0,
    annual_fee_cycle_start: '',
    annual_fee_manual_swipes: 0,
    annual_fee_waived: 0,
    accent_color: '#D6B872',
    memo: '',
    sort_order: 0,
    archived_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: updatedAt
  }
}

function makeEnvelope(deviceId: string, cards: CreditCardRow[]): CardStepSyncEnvelopeV1 {
  return {
    schemaVersion: 1,
    appId: APP_ID,
    deviceId,
    exportedAt: '2026-01-10T00:00:00.000Z',
    cards,
    statements: [],
    transactions: [],
    installments: [],
    dismissals: []
  }
}

class MemorySyncPort implements SyncDataPort {
  private readonly id: string
  state: CardStepSyncEnvelopeV1
  replaceCalls = 0

  constructor(deviceId: string, initial: CardStepSyncEnvelopeV1) {
    this.id = deviceId
    this.state = initial
  }

  deviceId(): string {
    return this.id
  }

  exportEnvelope(): CardStepSyncEnvelopeV1 {
    return structuredClone(this.state)
  }

  replaceAllFromEnvelope(envelope: CardStepSyncEnvelopeV1): void {
    this.replaceCalls += 1
    this.state = structuredClone(envelope)
  }

  applyEnvelope(envelope: CardStepSyncEnvelopeV1): void {
    this.replaceAllFromEnvelope(envelope)
  }
}

function fakeCipher(available = true): SecretCipher {
  return {
    isAvailable: () => available,
    encrypt: (plain) => Buffer.from(`ENC:${plain}`, 'utf8'),
    decrypt: (buf) => {
      const s = buf.toString('utf8')
      if (!s.startsWith('ENC:')) throw new Error('bad cipher')
      return s.slice(4)
    }
  }
}

async function expectErrorCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise
    expect.unreachable(`Expected ServiceError(${code})`)
  } catch (err) {
    expect(isServiceError(err), `Expected ServiceError, got ${String(err)}`).toBe(true)
    if (isServiceError(err)) expect(err.code).toBe(code)
  }
}

const BASE_CREDS: WebdavCredentials = {
  url: 'https://dav.example.com/cardstep/',
  username: 'alice',
  password: 'dav-password',
  passphrase: 'sync-e2e-passphrase'
}

describe('SyncCredentialStore', () => {
  it('encrypts secrets at rest, strips them from WebdavStatus, keeps omitted secrets, and enforces HTTPS + safeStorage', async () => {
    const dir = await makeTmpDir()
    const storePath = join(dir, 'webdav.json')
    const store = new SyncCredentialStore(storePath, fakeCipher(true))

    const initial = await store.getStatus()
    expect(initial.configured).toBe(false)
    expect(initial.secureStorageAvailable).toBe(true)

    await expectErrorCode(
      store.saveConfig({ url: 'http://insecure.example.com/dav', username: 'u', password: 'p', passphrase: 'secret-pass' }),
      'HTTPS_REQUIRED'
    )

    // Short passphrase (< 6 chars) rejected with VALIDATION_ERROR (D-2)
    await expectErrorCode(
      store.saveConfig({ url: 'https://dav.example.com/cardstep', username: 'alice', password: 'p', passphrase: '12345' }),
      'VALIDATION_ERROR'
    )

    const saved = await store.saveConfig({
      url: 'https://dav.example.com/cardstep///',
      username: 'alice',
      password: 'secret-password',
      passphrase: 'secret-passphrase'
    })
    expect(saved).toEqual({
      configured: true,
      url: 'https://dav.example.com/cardstep',
      username: 'alice',
      hasPassword: true,
      hasPassphrase: true,
      lastSyncAt: null,
      lastResult: 'never',
      lastErrorCode: null,
      secureStorageAvailable: true
    })

    // Plaintext secrets never appear in the persisted file
    const rawOnDisk = await readFile(storePath, 'utf8')
    expect(rawOnDisk).not.toContain('secret-password')
    expect(rawOnDisk).not.toContain('secret-passphrase')

    // Updating username without password/passphrase keeps stored secrets
    await store.saveConfig({ url: 'https://dav.example.com/cardstep', username: 'bob' })
    const creds = await store.loadCredentials()
    expect(creds).toEqual({
      url: 'https://dav.example.com/cardstep',
      username: 'bob',
      password: 'secret-password',
      passphrase: 'secret-passphrase'
    })

    const afterOk = await store.recordSyncOutcome({ ok: true, syncedAt: '2026-02-01T00:00:00.000Z' })
    expect(afterOk.lastResult).toBe('ok')
    expect(afterOk.lastSyncAt).toBe('2026-02-01T00:00:00.000Z')
    expect(afterOk.lastErrorCode).toBeNull()

    const afterErr = await store.recordSyncOutcome({ ok: false, errorCode: 'NETWORK_ERROR' })
    expect(afterErr.lastResult).toBe('error')
    expect(afterErr.lastErrorCode).toBe('NETWORK_ERROR')

    const cleared = await store.clear()
    expect(cleared.configured).toBe(false)
    expect(await store.loadCredentials()).toBeNull()

    // Unavailable secureStorage refuses to persist secrets
    const lockedStore = new SyncCredentialStore(join(dir, 'locked.json'), fakeCipher(false))
    await expectErrorCode(
      lockedStore.saveConfig({
        url: 'https://dav.example.com/cardstep',
        username: 'alice',
        password: 'p',
        passphrase: 'secret-pass'
      }),
      'SECURE_STORAGE_UNAVAILABLE'
    )
  })
})

describe('webdavSync (Direct Overwrite Preview + Confirmed Execute)', () => {
  it('rejects non-HTTPS URLs with HTTPS_REQUIRED without calling fetch', async () => {
    let called = false
    const mockFetch: FetchFn = async () => {
      called = true
      return new Response(null, { status: 200 })
    }
    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', []))
    const tokenStore = new SyncOverwriteTokenStore()

    await expectErrorCode(
      previewWebdavOverwrite(
        port,
        { ...BASE_CREDS, url: 'http://dav.example.com/cardstep' },
        'push_overwrite',
        tokenStore,
        { fetch: mockFetch }
      ),
      'HTTPS_REQUIRED'
    )
    await expectErrorCode(
      testWebdav({ ...BASE_CREDS, url: 'http://dav.example.com/cardstep' }, { fetch: mockFetch }),
      'HTTPS_REQUIRED'
    )
    expect(called).toBe(false)
  })

  it('test() probes collection (PROPFIND) and object (HEAD) for remoteExists', async () => {
    const calls: Array<{ method: string; url: string; auth: string | null }> = []
    let exists = false

    const mockFetch: FetchFn = async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const headers = new Headers(init?.headers)
      calls.push({ method, url, auth: headers.get('authorization') })
      if (method === 'PROPFIND' && url.endsWith('/cardstep/')) {
        return new Response(null, { status: 207 })
      }
      if (method === 'HEAD' && url.endsWith(`/${WEBDAV_SYNC_OBJECT}`)) {
        return new Response(null, { status: exists ? 200 : 404 })
      }
      return new Response(null, { status: 500 })
    }

    const r1 = await testWebdav(BASE_CREDS, { fetch: mockFetch })
    expect(r1).toEqual({ reachable: true, remoteExists: false })
    expect(calls[0].auth).toBe(`Basic ${Buffer.from('alice:dav-password').toString('base64')}`)

    exists = true
    const r2 = await testWebdav(BASE_CREDS, { fetch: mockFetch })
    expect(r2).toEqual({ reachable: true, remoteExists: true })
  })

  it('executes two-step push_overwrite (CSSYNC01 PUT) and rejects unconfirmed or reused tokens fail-closed', async () => {
    const cardA = makeCard('11111111-1111-4111-8111-111111111111', 'Local Card', '2026-01-10T00:00:00.000Z')
    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', [cardA]))
    const tokenStore = new SyncOverwriteTokenStore()

    let uploaded: Buffer | null = null
    let backupCalls = 0
    const createBackup = (): PreOverwriteBackupResult => {
      backupCalls += 1
      return { filePath: '/tmp/bak.sqlite', fileName: 'pre-overwrite-20260115-100000.sqlite' }
    }

    const mockFetch: FetchFn = async (input, init) => {
      expect(String(input)).toBe(`https://dav.example.com/cardstep/${WEBDAV_SYNC_OBJECT}`)
      const method = init?.method ?? 'GET'
      if (method === 'GET') return new Response(null, { status: 404 })
      if (method === 'PUT') {
        uploaded = Buffer.from(init?.body as Uint8Array)
        return new Response(null, { status: 201 })
      }
      return new Response(null, { status: 500 })
    }

    const preview = await previewWebdavOverwrite(port, BASE_CREDS, 'push_overwrite', tokenStore, {
      fetch: mockFetch
    })
    expect(preview.remoteExists).toBe(false)
    expect(preview.localCounts.cards).toBe(1)
    expect(preview.requiresConfirmation).toBe(true)

    // Unconfirmed overwrite rejected fail-closed
    await expectErrorCode(
      executeWebdavOverwrite(
        port,
        BASE_CREDS,
        { direction: 'push_overwrite', previewToken: preview.previewToken, confirmedOverwrite: false },
        tokenStore,
        createBackup,
        { fetch: mockFetch }
      ),
      'OVERWRITE_CONFIRMATION_REQUIRED'
    )
    expect(uploaded).toBeNull()

    // Confirmed overwrite succeeds
    const report = await executeWebdavOverwrite(
      port,
      BASE_CREDS,
      { direction: 'push_overwrite', previewToken: preview.previewToken, confirmedOverwrite: true },
      tokenStore,
      createBackup,
      { fetch: mockFetch, now: () => new Date('2026-01-15T10:00:00.000Z') }
    )
    expect(report).toEqual({
      pulled: false,
      pushed: true,
      direction: 'push_overwrite',
      cards: 1,
      transactions: 0,
      statements: 0,
      installments: 0,
      backupFileName: null,
      finishedAt: '2026-01-15T10:00:00.000Z'
    })
    expect(backupCalls).toBe(0)
    expect(uploaded).not.toBeNull()
    const decoded = (await decryptSyncJson(uploaded!, BASE_CREDS.passphrase)) as CardStepSyncEnvelopeV1
    expect(decoded.cards.map((c) => c.id)).toEqual([cardA.id])

    // Reusing consumed token fails closed
    await expectErrorCode(
      executeWebdavOverwrite(
        port,
        BASE_CREDS,
        { direction: 'push_overwrite', previewToken: preview.previewToken, confirmedOverwrite: true },
        tokenStore,
        createBackup,
        { fetch: mockFetch }
      ),
      'OVERWRITE_CONFIRMATION_REQUIRED'
    )
  })

  it('executes pull_overwrite directly replacing local DB after automatic pre-overwrite backup (no merge)', async () => {
    const cardA = makeCard('11111111-1111-4111-8111-111111111111', 'Local Card', '2026-01-10T00:00:00.000Z')
    const cardB = makeCard('22222222-2222-4222-8222-222222222222', 'Remote Card', '2026-01-11T00:00:00.000Z')
    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', [cardA]))
    const remoteBlob = await encryptSyncJson(makeEnvelope('dev-b', [cardB]), BASE_CREDS.passphrase)
    const tokenStore = new SyncOverwriteTokenStore()

    const events: string[] = []
    const trackedPort: SyncDataPort = {
      deviceId: () => port.deviceId(),
      exportEnvelope: () => port.exportEnvelope(),
      replaceAllFromEnvelope: (env) => {
        events.push('replace')
        port.replaceAllFromEnvelope(env)
      },
      applyEnvelope: (env) => port.applyEnvelope(env)
    }

    const createBackup = (): PreOverwriteBackupResult => {
      events.push('backup')
      return { filePath: '/tmp/pre-overwrite-20260115-100000.sqlite', fileName: 'pre-overwrite-20260115-100000.sqlite' }
    }

    const mockFetch: FetchFn = async (_input, init) => {
      if ((init?.method ?? 'GET') === 'GET') {
        return new Response(new Uint8Array(remoteBlob), { status: 200 })
      }
      return new Response(null, { status: 500 })
    }

    const preview = await previewWebdavOverwrite(trackedPort, BASE_CREDS, 'pull_overwrite', tokenStore, {
      fetch: mockFetch
    })
    expect(preview.remoteExists).toBe(true)
    expect(preview.remoteCounts?.cards).toBe(1)

    const report = await executeWebdavOverwrite(
      trackedPort,
      BASE_CREDS,
      { direction: 'pull_overwrite', previewToken: preview.previewToken, confirmedOverwrite: true },
      tokenStore,
      createBackup,
      { fetch: mockFetch }
    )

    expect(events).toEqual(['backup', 'replace'])
    expect(report.pulled).toBe(true)
    expect(report.pushed).toBe(false)
    expect(report.direction).toBe('pull_overwrite')
    expect(report.backupFileName).toBe('pre-overwrite-20260115-100000.sqlite')
    expect(port.replaceCalls).toBe(1)
    // Direct overwrite: cardA is completely replaced by cardB!
    expect(port.state.cards.map((c) => c.id)).toEqual([cardB.id])
  })

  it('retries HTTP 423 / 503 up to 3 times with exponential backoff, and throws REMOTE_BUSY if still locked', async () => {
    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', []))
    const tokenStore = new SyncOverwriteTokenStore()
    const sleeps: number[] = []
    let getAttempts = 0

    const flakyFetch: FetchFn = async () => {
      getAttempts += 1
      if (getAttempts <= 3) return new Response(null, { status: getAttempts === 2 ? 503 : 423 })
      return new Response(null, { status: 404 })
    }

    const preview = await previewWebdavOverwrite(port, BASE_CREDS, 'push_overwrite', tokenStore, {
      fetch: flakyFetch,
      sleep: async (ms) => {
        sleeps.push(ms)
      },
      baseBackoffMs: 100
    })
    expect(preview.remoteExists).toBe(false)
    expect(getAttempts).toBe(4) // 1 initial + 3 retries
    expect(sleeps).toEqual([100, 200, 400])

    // Persistent 423 exceeds 3 retries -> REMOTE_BUSY
    const sleeps2: number[] = []
    const alwaysBusy: FetchFn = async () => new Response(null, { status: 423 })
    await expectErrorCode(
      previewWebdavOverwrite(port, BASE_CREDS, 'push_overwrite', tokenStore, {
        fetch: alwaysBusy,
        sleep: async (ms) => {
          sleeps2.push(ms)
        },
        baseBackoffMs: 50
      }),
      'REMOTE_BUSY'
    )
    expect(sleeps2).toEqual([50, 100, 200])
  })

  it('maps 401/403 to AUTH_FAILED, 404 on pull execute to NOT_FOUND, and fetch rejection to NETWORK_ERROR', async () => {
    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', []))
    const tokenStore = new SyncOverwriteTokenStore()
    const createBackup = (): PreOverwriteBackupResult => ({ filePath: '/tmp/b.sqlite', fileName: 'b.sqlite' })

    await expectErrorCode(
      previewWebdavOverwrite(port, BASE_CREDS, 'push_overwrite', tokenStore, {
        fetch: async () => new Response(null, { status: 401 })
      }),
      'AUTH_FAILED'
    )
    await expectErrorCode(
      previewWebdavOverwrite(port, BASE_CREDS, 'push_overwrite', tokenStore, {
        fetch: async () => new Response(null, { status: 403 })
      }),
      'AUTH_FAILED'
    )
    await expectErrorCode(
      previewWebdavOverwrite(port, BASE_CREDS, 'push_overwrite', tokenStore, {
        fetch: async () => {
          throw new TypeError('ECONNREFUSED')
        }
      }),
      'NETWORK_ERROR'
    )

    const emptyPullPreview = await previewWebdavOverwrite(port, BASE_CREDS, 'pull_overwrite', tokenStore, {
      fetch: async () => new Response(null, { status: 404 })
    })
    expect(emptyPullPreview.remoteExists).toBe(false)
    await expectErrorCode(
      executeWebdavOverwrite(
        port,
        BASE_CREDS,
        { direction: 'pull_overwrite', previewToken: emptyPullPreview.previewToken, confirmedOverwrite: true },
        tokenStore,
        createBackup,
        { fetch: async () => new Response(null, { status: 404 }) }
      ),
      'NOT_FOUND'
    )
  })

  it('normalizes full object URL ending in /cardstep-sync-v1.enc, enforces >=6 passphrase, and blocks HTTP downgrade redirects (D-2 & D-4)', async () => {
    expect(validateWebdavUrl('https://dav.example.com/cardstep/cardstep-sync-v1.enc')).toBe(
      'https://dav.example.com/cardstep'
    )
    expect(buildWebdavObjectUrl('https://dav.example.com/cardstep/cardstep-sync-v1.enc')).toBe(
      `https://dav.example.com/cardstep/${WEBDAV_SYNC_OBJECT}`
    )
    expect(buildWebdavObjectUrl('https://dav.example.com/cardstep-sync-v1.enc')).toBe(
      `https://dav.example.com/${WEBDAV_SYNC_OBJECT}`
    )

    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', []))
    const tokenStore = new SyncOverwriteTokenStore()

    // Short passphrase rejected (D-2)
    await expectErrorCode(
      previewWebdavOverwrite(port, { ...BASE_CREDS, passphrase: 'short' }, 'push_overwrite', tokenStore),
      'VALIDATION_ERROR'
    )

    // Redirects (especially HTTPS -> HTTP downgrade) rejected with HTTPS_REQUIRED and redirect='manual' passed
    let seenRedirect: RequestInit['redirect']
    const redirectFetch: FetchFn = async (_input, init) => {
      seenRedirect = init?.redirect
      return new Response(null, {
        status: 302,
        headers: { Location: 'http://downgraded.example.com/cardstep-sync-v1.enc' }
      })
    }
    await expectErrorCode(
      previewWebdavOverwrite(port, BASE_CREDS, 'push_overwrite', tokenStore, { fetch: redirectFetch }),
      'HTTPS_REQUIRED'
    )
    expect(seenRedirect).toBe('manual')
  })

  it('N03: binds preview token to remote ETag/content, sends If-Match/If-None-Match, aborts on remote drift, and attaches AbortSignal timeout', async () => {
    const cardLocal = makeCard('11111111-1111-4111-8111-111111111111', 'Local', '2026-01-10T00:00:00.000Z')
    const cardRemoteV1 = makeCard('22222222-2222-4222-8222-222222222222', 'Remote V1', '2026-01-11T00:00:00.000Z')
    const cardRemoteV2 = makeCard('33333333-3333-4333-8333-333333333333', 'Remote V2', '2026-01-12T00:00:00.000Z')
    const blobV1 = await encryptSyncJson(makeEnvelope('dev-b', [cardRemoteV1]), BASE_CREDS.passphrase)
    const blobV2 = await encryptSyncJson(makeEnvelope('dev-c', [cardRemoteV2]), BASE_CREDS.passphrase)

    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', [cardLocal]))
    const tokenStore = new SyncOverwriteTokenStore()
    const createBackup = (): PreOverwriteBackupResult => ({ filePath: '/tmp/b.sqlite', fileName: 'b.sqlite' })

    // 1. ETag present -> PUT sends If-Match and aborts on HTTP 412 with REMOTE_CONFLICT
    let seenIfMatch: string | null = null
    let seenSignal: AbortSignal | null | undefined
    const etagConflictFetch: FetchFn = async (_input, init) => {
      seenSignal = init?.signal
      const method = init?.method ?? 'GET'
      if (method === 'GET') {
        return new Response(new Uint8Array(blobV1), { status: 200, headers: { ETag: '"etag-v1"' } })
      }
      if (method === 'PUT') {
        seenIfMatch = new Headers(init?.headers).get('if-match')
        return new Response(null, { status: 412 })
      }
      return new Response(null, { status: 500 })
    }
    const p1 = await previewWebdavOverwrite(port, BASE_CREDS, 'push_overwrite', tokenStore, {
      fetch: etagConflictFetch
    })
    expect(seenSignal).toBeInstanceOf(AbortSignal)
    await expectErrorCode(
      executeWebdavOverwrite(
        port,
        BASE_CREDS,
        { direction: 'push_overwrite', previewToken: p1.previewToken, confirmedOverwrite: true },
        tokenStore,
        createBackup,
        { fetch: etagConflictFetch }
      ),
      'REMOTE_CONFLICT'
    )
    expect(seenIfMatch).toBe('"etag-v1"')

    // 2. P1-04: Server without strong ETag (missing or weak W/ ETag) and no LOCK support -> FAILS CLOSED (never sends unconditional PUT)
    let putCalled = false
    const noEtagNoLockFetch: FetchFn = async (_input, init) => {
      const method = init?.method ?? 'GET'
      if (method === 'GET') {
        return new Response(new Uint8Array(blobV1), { status: 200, headers: { ETag: 'W/"weak-v1"' } })
      }
      if (method === 'LOCK') {
        return new Response(null, { status: 405 })
      }
      if (method === 'PUT') {
        putCalled = true
      }
      return new Response(null, { status: 204 })
    }
    const p2 = await previewWebdavOverwrite(port, BASE_CREDS, 'push_overwrite', tokenStore, {
      fetch: noEtagNoLockFetch
    })
    await expectErrorCode(
      executeWebdavOverwrite(
        port,
        BASE_CREDS,
        { direction: 'push_overwrite', previewToken: p2.previewToken, confirmedOverwrite: true },
        tokenStore,
        createBackup,
        { fetch: noEtagNoLockFetch }
      ),
      'REMOTE_CONFLICT'
    )
    expect(putCalled).toBe(false)

    // 2b. P1-04: Server without ETag WITH RFC 4918 LOCK -> acquires LOCK, re-verifies GET, PUTs with If:(<token>), UNLOCKs
    const lockSeq: string[] = []
    let seenIfHeader: string | null = null
    let seenUnlockToken: string | null = null
    const lockedPushFetch: FetchFn = async (_input, init) => {
      const method = init?.method ?? 'GET'
      lockSeq.push(method)
      if (method === 'GET') return new Response(new Uint8Array(blobV1), { status: 200 })
      if (method === 'LOCK') {
        return new Response('<D:prop xmlns:D="DAV:"/>', {
          status: 200,
          headers: { 'Lock-Token': '<opaquelocktoken:abc-123>' }
        })
      }
      if (method === 'PUT') {
        seenIfHeader = new Headers(init?.headers).get('if')
        return new Response(null, { status: 204 })
      }
      if (method === 'UNLOCK') {
        seenUnlockToken = new Headers(init?.headers).get('lock-token')
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 500 })
    }
    const p2b = await previewWebdavOverwrite(port, BASE_CREDS, 'push_overwrite', tokenStore, {
      fetch: lockedPushFetch
    })
    const lockedRes = await executeWebdavOverwrite(
      port,
      BASE_CREDS,
      { direction: 'push_overwrite', previewToken: p2b.previewToken, confirmedOverwrite: true },
      tokenStore,
      createBackup,
      { fetch: lockedPushFetch }
    )
    expect(lockedRes.pushed).toBe(true)
    expect(lockSeq).toEqual(['GET', 'LOCK', 'GET', 'PUT', 'UNLOCK'])
    expect(seenIfHeader).toBe('(<opaquelocktoken:abc-123>)')
    expect(seenUnlockToken).toBe('<opaquelocktoken:abc-123>')

    // 3. pull_overwrite aborts with REMOTE_CONFLICT BEFORE backup/replace when remote changes after preview
    let pullBackupCalls = 0
    let pullGetCount = 0
    const pullDriftFetch: FetchFn = async () => {
      pullGetCount += 1
      return new Response(new Uint8Array(pullGetCount === 1 ? blobV1 : blobV2), {
        status: 200,
        headers: { ETag: pullGetCount === 1 ? '"e1"' : '"e2"' }
      })
    }
    const p3 = await previewWebdavOverwrite(port, BASE_CREDS, 'pull_overwrite', tokenStore, {
      fetch: pullDriftFetch
    })
    await expectErrorCode(
      executeWebdavOverwrite(
        port,
        BASE_CREDS,
        { direction: 'pull_overwrite', previewToken: p3.previewToken, confirmedOverwrite: true },
        tokenStore,
        () => {
          pullBackupCalls += 1
          return createBackup()
        },
        { fetch: pullDriftFetch }
      ),
      'REMOTE_CONFLICT'
    )
    expect(pullBackupCalls).toBe(0)
    expect(port.replaceCalls).toBe(0)
  })
})
