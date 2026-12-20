import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { decryptSyncJson, encryptSyncJson, isServiceError } from '../../src/main/services/crypto/envelopeCrypto'
import type { SyncDataPort } from '../../src/main/services/ports'
import {
  SyncCredentialStore,
  type SecretCipher,
  type WebdavCredentials
} from '../../src/main/services/sync/syncCredentialStore'
import {
  syncNow,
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
  applyCalls = 0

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

  applyEnvelope(envelope: CardStepSyncEnvelopeV1): void {
    this.applyCalls += 1
    this.state = structuredClone(envelope)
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
      store.saveConfig({ url: 'http://insecure.example.com/dav', username: 'u', password: 'p', passphrase: 's' }),
      'HTTPS_REQUIRED'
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
        passphrase: 's'
      }),
      'SECURE_STORAGE_UNAVAILABLE'
    )
  })
})

describe('webdavSync', () => {
  it('rejects non-HTTPS URLs with HTTPS_REQUIRED without calling fetch', async () => {
    let called = false
    const mockFetch: FetchFn = async () => {
      called = true
      return new Response(null, { status: 200 })
    }
    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', []))

    await expectErrorCode(
      syncNow(port, { ...BASE_CREDS, url: 'http://dav.example.com/cardstep' }, { fetch: mockFetch }),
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

  it('pushes encrypted CSSYNC01 blob when remote returns 404 (empty remote)', async () => {
    const cardA = makeCard('11111111-1111-4111-8111-111111111111', 'Local Card', '2026-01-10T00:00:00.000Z')
    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', [cardA]))

    let uploaded: Buffer | null = null
    let sawIfMatch = false

    const mockFetch: FetchFn = async (input, init) => {
      expect(String(input)).toBe(`https://dav.example.com/cardstep/${WEBDAV_SYNC_OBJECT}`)
      const method = init?.method ?? 'GET'
      if (method === 'GET') return new Response(null, { status: 404 })
      if (method === 'PUT') {
        const headers = new Headers(init?.headers)
        sawIfMatch = headers.has('if-match')
        uploaded = Buffer.from(init?.body as Uint8Array)
        return new Response(null, { status: 201 })
      }
      return new Response(null, { status: 500 })
    }

    const report = await syncNow(port, BASE_CREDS, {
      fetch: mockFetch,
      now: () => new Date('2026-01-15T10:00:00.000Z')
    })

    expect(report).toEqual({
      pulled: false,
      pushed: true,
      cards: 1,
      transactions: 0,
      statements: 0,
      installments: 0,
      finishedAt: '2026-01-15T10:00:00.000Z'
    })
    expect(sawIfMatch).toBe(false)
    expect(uploaded).not.toBeNull()
    const decoded = (await decryptSyncJson(uploaded!, BASE_CREDS.passphrase)) as CardStepSyncEnvelopeV1
    expect(decoded.cards.map((c) => c.id)).toEqual([cardA.id])
  })

  it('pulls remote, merges deterministically, applies locally, and pushes with If-Match etag', async () => {
    const cardA = makeCard('11111111-1111-4111-8111-111111111111', 'Local Card', '2026-01-10T00:00:00.000Z')
    const cardB = makeCard('22222222-2222-4222-8222-222222222222', 'Remote Card', '2026-01-11T00:00:00.000Z')
    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', [cardA]))
    const remoteBlob = await encryptSyncJson(makeEnvelope('dev-b', [cardB]), BASE_CREDS.passphrase)

    let putIfMatch: string | null = null
    let pushedBlob: Buffer | null = null

    const mockFetch: FetchFn = async (_input, init) => {
      const method = init?.method ?? 'GET'
      if (method === 'GET') {
        return new Response(new Uint8Array(remoteBlob), { status: 200, headers: { ETag: '"etag-v1"' } })
      }
      if (method === 'PUT') {
        putIfMatch = new Headers(init?.headers).get('if-match')
        pushedBlob = Buffer.from(init?.body as Uint8Array)
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 500 })
    }

    const report = await syncNow(port, BASE_CREDS, { fetch: mockFetch })
    expect(report.pulled).toBe(true)
    expect(report.pushed).toBe(true)
    expect(report.cards).toBe(2)
    expect(port.applyCalls).toBe(1)
    expect(port.state.cards.map((c) => c.id)).toEqual([cardA.id, cardB.id])
    expect(putIfMatch).toBe('"etag-v1"')

    const pushed = (await decryptSyncJson(pushedBlob!, BASE_CREDS.passphrase)) as CardStepSyncEnvelopeV1
    expect(pushed.cards.map((c) => c.id)).toEqual([cardA.id, cardB.id])
  })

  it('retries HTTP 423 / 503 up to 3 times with exponential backoff, and throws REMOTE_BUSY if still locked', async () => {
    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', []))
    const sleeps: number[] = []
    let getAttempts = 0

    const flakyFetch: FetchFn = async (_input, init) => {
      if ((init?.method ?? 'GET') === 'GET') {
        getAttempts += 1
        if (getAttempts <= 3) return new Response(null, { status: getAttempts === 2 ? 503 : 423 })
        return new Response(null, { status: 404 })
      }
      return new Response(null, { status: 201 })
    }

    const report = await syncNow(port, BASE_CREDS, {
      fetch: flakyFetch,
      sleep: async (ms) => {
        sleeps.push(ms)
      },
      baseBackoffMs: 100
    })
    expect(report.pushed).toBe(true)
    expect(getAttempts).toBe(4) // 1 initial + 3 retries
    expect(sleeps).toEqual([100, 200, 400])

    // Persistent 423 exceeds 3 retries -> REMOTE_BUSY
    const sleeps2: number[] = []
    const alwaysBusy: FetchFn = async () => new Response(null, { status: 423 })
    await expectErrorCode(
      syncNow(port, BASE_CREDS, {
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

  it('handles HTTP 412 conflict by re-pulling and merging once', async () => {
    const cardA = makeCard('11111111-1111-4111-8111-111111111111', 'Local Card', '2026-01-10T00:00:00.000Z')
    const cardB = makeCard('22222222-2222-4222-8222-222222222222', 'Remote v1', '2026-01-11T00:00:00.000Z')
    const cardC = makeCard('33333333-3333-4333-8333-333333333333', 'Remote v2', '2026-01-12T00:00:00.000Z')

    const blobV1 = await encryptSyncJson(makeEnvelope('dev-b', [cardB]), BASE_CREDS.passphrase)
    const blobV2 = await encryptSyncJson(makeEnvelope('dev-c', [cardB, cardC]), BASE_CREDS.passphrase)

    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', [cardA]))
    let getCount = 0
    let putCount = 0
    const seenIfMatch: Array<string | null> = []

    const mockFetch: FetchFn = async (_input, init) => {
      const method = init?.method ?? 'GET'
      if (method === 'GET') {
        getCount += 1
        if (getCount === 1) {
          return new Response(new Uint8Array(blobV1), { status: 200, headers: { ETag: '"v1"' } })
        }
        return new Response(new Uint8Array(blobV2), { status: 200, headers: { ETag: '"v2"' } })
      }
      if (method === 'PUT') {
        putCount += 1
        seenIfMatch.push(new Headers(init?.headers).get('if-match'))
        if (putCount === 1) return new Response(null, { status: 412 })
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 500 })
    }

    const report = await syncNow(port, BASE_CREDS, { fetch: mockFetch })
    expect(getCount).toBe(2)
    expect(putCount).toBe(2)
    expect(seenIfMatch).toEqual(['"v1"', '"v2"'])
    expect(report.cards).toBe(3)
    expect(port.state.cards.map((c) => c.id)).toEqual([cardA.id, cardB.id, cardC.id])
  })

  it('maps 401/403 to AUTH_FAILED and fetch rejection to NETWORK_ERROR', async () => {
    const port = new MemorySyncPort('dev-a', makeEnvelope('dev-a', []))
    await expectErrorCode(
      syncNow(port, BASE_CREDS, { fetch: async () => new Response(null, { status: 401 }) }),
      'AUTH_FAILED'
    )
    await expectErrorCode(
      syncNow(port, BASE_CREDS, { fetch: async () => new Response(null, { status: 403 }) }),
      'AUTH_FAILED'
    )
    await expectErrorCode(
      syncNow(port, BASE_CREDS, {
        fetch: async () => {
          throw new TypeError('ECONNREFUSED')
        }
      }),
      'NETWORK_ERROR'
    )
  })
})
