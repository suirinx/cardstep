import fs from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { decryptSyncJson, isServiceError } from '../../src/main/services/crypto/envelopeCrypto'
import type { PreOverwriteBackupResult, SyncDataPort } from '../../src/main/services/ports'
import {
  CLOUD_SYNC_FILENAME,
  CLOUD_SYNC_SUBDIR,
  detectCloudSyncFolders,
  executeCloudFolderOverwrite,
  previewCloudFolderOverwrite,
  resolveCloudSyncPaths
} from '../../src/main/services/sync/cloudFolderSync'
import { SyncOverwriteTokenStore } from '../../src/main/services/sync/overwriteGuard'
import { SyncCredentialStore, type SecretCipher } from '../../src/main/services/sync/syncCredentialStore'
import { APP_ID, type CardStepSyncEnvelopeV1, type CreditCardRow } from '../../src/shared/types'

const tempDirs: string[] = []
async function makeTmpDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'cardstep-cloud-'))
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
    last4: '4321',
    currency: 'CNY',
    credit_limit_minor: 1_500_000,
    billing_day: 8,
    due_day: 26,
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

function makeEnvelope(deviceId: string, cards: CreditCardRow[], exportedAt = '2026-03-01T00:00:00.000Z'): CardStepSyncEnvelopeV1 {
  return {
    schemaVersion: 1,
    appId: APP_ID,
    deviceId,
    exportedAt,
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

describe('detectCloudSyncFolders (Windows & macOS)', () => {
  it('detects Google Drive, OneDrive, and iCloud Drive on Windows with deduplication & remoteExists', () => {
    const existingDirs = new Set([
      'g:\\my drive',
      'c:\\users\\alice\\onedrive',
      'c:\\users\\alice\\onedrive - work',
      'c:\\users\\alice\\iclouddrive\\icloud~com~apple~clouddocs'
    ])
    const existingFiles = new Set([
      'g:\\my drive\\cardstepsync\\cardstep-sync-v1.enc'
    ])

    const detected = detectCloudSyncFolders({
      platform: 'win32',
      homeDir: 'C:\\Users\\alice',
      env: {
        USERPROFILE: 'C:\\Users\\alice',
        OneDrive: 'C:\\Users\\alice\\OneDrive',
        OneDriveConsumer: 'C:\\Users\\alice\\OneDrive', // duplicate of OneDrive -> deduped!
        OneDriveCommercial: 'C:\\Users\\alice\\OneDrive - Work'
      },
      isDirectory: (p) => existingDirs.has(p.toLowerCase()),
      existsSync: (p) => existingFiles.has(p.toLowerCase())
    })

    expect(detected.map((d) => [d.provider, d.rootPath, d.remoteExists])).toEqual([
      ['google_drive', 'G:\\My Drive', true],
      ['onedrive', 'C:\\Users\\alice\\OneDrive', false],
      ['onedrive', 'C:\\Users\\alice\\OneDrive - Work', false],
      ['icloud_drive', 'C:\\Users\\alice\\iCloudDrive\\iCloud~com~apple~CloudDocs', false]
    ])
    expect(detected[0].syncFilePath).toBe('G:\\My Drive\\CardStepSync\\cardstep-sync-v1.enc')
  })

  it('detects Google Drive, OneDrive, and iCloud Drive on macOS CloudStorage & Mobile Documents', () => {
    const cloudStorage = '/Users/alice/Library/CloudStorage'
    const existingDirs = new Set([
      cloudStorage,
      '/Users/alice/Library/CloudStorage/GoogleDrive-alice@example.com/My Drive',
      '/Users/alice/Library/CloudStorage/OneDrive-Personal',
      '/Users/alice/Library/Mobile Documents/com~apple~CloudDocs'
    ])
    const existingFiles = new Set([
      '/Users/alice/Library/Mobile Documents/com~apple~CloudDocs/CardStepSync/cardstep-sync-v1.enc'
    ])

    const detected = detectCloudSyncFolders({
      platform: 'darwin',
      homeDir: '/Users/alice',
      env: { HOME: '/Users/alice' },
      isDirectory: (p) => existingDirs.has(p),
      existsSync: (p) => existingFiles.has(p),
      readdirSync: (dir) =>
        dir === cloudStorage
          ? ['GoogleDrive-alice@example.com', 'OneDrive-Personal', 'OtherService']
          : []
    })

    expect(detected.map((d) => [d.provider, d.rootPath, d.remoteExists])).toEqual([
      ['google_drive', '/Users/alice/Library/CloudStorage/GoogleDrive-alice@example.com/My Drive', false],
      ['onedrive', '/Users/alice/Library/CloudStorage/OneDrive-Personal', false],
      ['icloud_drive', '/Users/alice/Library/Mobile Documents/com~apple~CloudDocs', true]
    ])
  })
})

describe('CloudFolderSync credentials & atomic CSSYNC01 two-step direct overwrite', () => {
  it('persists cloud folder config with encrypted passphrase via safeStorage (never plaintext)', async () => {
    const dir = await makeTmpDir()
    const cfgPath = path.join(dir, 'sync-config.json')
    const store = new SyncCredentialStore(cfgPath, fakeCipher(true))

    const cloudRoot = path.join(dir, 'GoogleDrive')
    fs.mkdirSync(cloudRoot, { recursive: true })

    const saved = await store.saveCloudFolderConfig({
      provider: 'google_drive',
      rootPath: cloudRoot,
      passphrase: 'super-secret-cloud-pass'
    })
    expect(saved.configured).toBe(true)
    expect(saved.provider).toBe('google_drive')
    expect(saved.hasPassphrase).toBe(true)
    expect(saved.syncFilePath).toBe(path.join(cloudRoot, CLOUD_SYNC_SUBDIR, CLOUD_SYNC_FILENAME))

    const rawOnDisk = await readFile(cfgPath, 'utf8')
    expect(rawOnDisk).not.toContain('super-secret-cloud-pass')

    // Keep passphrase when omitted on subsequent path update
    const saved2 = await store.saveCloudFolderConfig({
      provider: 'onedrive',
      rootPath: cloudRoot
    })
    expect(saved2.provider).toBe('onedrive')
    expect(saved2.hasPassphrase).toBe(true)

    const loaded = await store.loadCloudFolderCredentials()
    expect(loaded).toEqual({
      provider: 'onedrive',
      rootPath: cloudRoot,
      passphrase: 'super-secret-cloud-pass'
    })

    // Clearing cloud folder leaves WebDAV config intact
    await store.saveConfig({
      url: 'https://dav.example.com/cardstep',
      username: 'alice',
      password: 'p',
      passphrase: 'secret-pass'
    })
    const clearedCloud = await store.clearCloudFolder()
    expect(clearedCloud.configured).toBe(false)
    expect((await store.getStatus()).configured).toBe(true)

    // Short passphrase (< 6 chars) rejected with VALIDATION_ERROR (D-2)
    await expectErrorCode(
      store.saveCloudFolderConfig({
        provider: 'custom',
        rootPath: cloudRoot,
        passphrase: '12345'
      }),
      'VALIDATION_ERROR'
    )

    // Already-nested CardStepSync folder does NOT double-nest CardStepSync/CardStepSync (D-5)
    const nestedSyncDir = path.join(dir, 'CardStepSync')
    fs.mkdirSync(nestedSyncDir, { recursive: true })
    const nestedResolved = resolveCloudSyncPaths(nestedSyncDir)
    expect(nestedResolved.syncDirPath).toBe(nestedSyncDir)
    expect(nestedResolved.syncFilePath).toBe(path.join(nestedSyncDir, CLOUD_SYNC_FILENAME))
    expect(resolveCloudSyncPaths('/Users/alice/OneDrive/CardStepSync', 'darwin').syncFilePath).toBe(
      '/Users/alice/OneDrive/CardStepSync/cardstep-sync-v1.enc'
    )
    const nestedSaved = await store.saveCloudFolderConfig({
      provider: 'custom',
      rootPath: nestedSyncDir,
      passphrase: 'secret-pass'
    })
    expect(nestedSaved.syncFilePath).toBe(path.join(nestedSyncDir, CLOUD_SYNC_FILENAME))

    // Refuses to save passphrase when safeStorage is unavailable
    const lockedStore = new SyncCredentialStore(path.join(dir, 'locked.json'), fakeCipher(false))
    await expectErrorCode(
      lockedStore.saveCloudFolderConfig({
        provider: 'custom',
        rootPath: cloudRoot,
        passphrase: 'secret-pass'
      }),
      'SECURE_STORAGE_UNAVAILABLE'
    )
  })

  it('round-trips atomic CSSYNC01 push_overwrite & pull_overwrite with pre-overwrite backup and fail-closed token checks', async () => {
    const dir = await makeTmpDir()
    const cloudRoot = path.join(dir, 'OneDriveRoot')
    fs.mkdirSync(cloudRoot, { recursive: true })

    const cardA = makeCard('11111111-1111-4111-8111-111111111111', 'PC Card A', '2026-03-01T00:00:00.000Z')
    const cardB = makeCard('22222222-2222-4222-8222-222222222222', 'Mac Card B', '2026-03-02T00:00:00.000Z')

    const portPC = new MemorySyncPort('dev-pc', makeEnvelope('dev-pc', [cardA], '2026-03-01T10:00:00.000Z'))
    const portMac = new MemorySyncPort('dev-mac', makeEnvelope('dev-mac', [cardB], '2026-03-02T10:00:00.000Z'))
    const creds = { provider: 'onedrive' as const, rootPath: cloudRoot, passphrase: 'cloud-passphrase-123' }
    let nowMs = 1_700_000_000_000
    const tokenStore = new SyncOverwriteTokenStore({ now: () => nowMs })

    let backupCount = 0
    const createBackup = (): PreOverwriteBackupResult => {
      backupCount += 1
      return {
        filePath: path.join(dir, `pre-overwrite-20260302-10000${backupCount}.sqlite`),
        fileName: `pre-overwrite-20260302-10000${backupCount}.sqlite`
      }
    }

    // 1. Preview push_overwrite on empty cloud folder
    const pushPreview = await previewCloudFolderOverwrite(portPC, creds, 'push_overwrite', tokenStore)
    expect(pushPreview.requiresConfirmation).toBe(true)
    expect(pushPreview.remoteExists).toBe(false)
    expect(pushPreview.localCounts.cards).toBe(1)
    expect(pushPreview.remoteCounts).toBeNull()

    // Fail-closed: confirmedOverwrite !== true rejected (token NOT consumed if invalid? Actually rejected immediately!)
    await expectErrorCode(
      executeCloudFolderOverwrite(
        portPC,
        creds,
        { direction: 'push_overwrite', previewToken: pushPreview.previewToken, confirmedOverwrite: false },
        tokenStore,
        createBackup
      ),
      'OVERWRITE_CONFIRMATION_REQUIRED'
    )

    // Fail-closed: wrong direction with push token rejected
    await expectErrorCode(
      executeCloudFolderOverwrite(
        portPC,
        creds,
        { direction: 'pull_overwrite', previewToken: pushPreview.previewToken, confirmedOverwrite: true },
        tokenStore,
        createBackup
      ),
      'OVERWRITE_CONFIRMATION_REQUIRED'
    )

    // Execute confirmed push_overwrite -> writes atomic CSSYNC01 file with zero leftover .tmp files
    const pushReport = await executeCloudFolderOverwrite(
      portPC,
      creds,
      { direction: 'push_overwrite', previewToken: pushPreview.previewToken, confirmedOverwrite: true },
      tokenStore,
      createBackup,
      { now: () => new Date('2026-03-02T12:00:00.000Z') }
    )
    expect(pushReport.pushed).toBe(true)
    expect(pushReport.pulled).toBe(false)
    expect(pushReport.direction).toBe('push_overwrite')
    expect(pushReport.cards).toBe(1)
    expect(backupCount).toBe(0)

    const syncDir = path.join(cloudRoot, CLOUD_SYNC_SUBDIR)
    const syncFile = path.join(syncDir, CLOUD_SYNC_FILENAME)
    expect(fs.readdirSync(syncDir)).toEqual([CLOUD_SYNC_FILENAME])
    const encryptedBytes = fs.readFileSync(syncFile)
    expect(encryptedBytes.subarray(0, 8).toString('ascii')).toBe('CSSYNC01')
    const decoded = (await decryptSyncJson(encryptedBytes, creds.passphrase)) as CardStepSyncEnvelopeV1
    expect(decoded.cards.map((c) => c.id)).toEqual([cardA.id])

    // Fail-closed: reusing the already-consumed previewToken is rejected
    await expectErrorCode(
      executeCloudFolderOverwrite(
        portPC,
        creds,
        { direction: 'push_overwrite', previewToken: pushPreview.previewToken, confirmedOverwrite: true },
        tokenStore,
        createBackup
      ),
      'OVERWRITE_CONFIRMATION_REQUIRED'
    )

    // 2. Mac previews pull_overwrite -> sees PC's 1 card; executing directly overwrites Mac (cardB gone, NOT merged!)
    const pullPreview = await previewCloudFolderOverwrite(portMac, creds, 'pull_overwrite', tokenStore)
    expect(pullPreview.remoteExists).toBe(true)
    expect(pullPreview.remoteCounts?.cards).toBe(1)
    expect(pullPreview.localCounts.cards).toBe(1)

    const pullReport = await executeCloudFolderOverwrite(
      portMac,
      creds,
      { direction: 'pull_overwrite', previewToken: pullPreview.previewToken, confirmedOverwrite: true },
      tokenStore,
      createBackup
    )
    expect(pullReport.pulled).toBe(true)
    expect(pullReport.pushed).toBe(false)
    expect(pullReport.direction).toBe('pull_overwrite')
    expect(pullReport.backupFileName).toBe('pre-overwrite-20260302-100001.sqlite')
    expect(backupCount).toBe(1)
    expect(portMac.replaceCalls).toBe(1)
    // Direct overwrite: Mac now has ONLY cardA (cardB was directly overwritten!)
    expect(portMac.state.cards.map((c) => c.id)).toEqual([cardA.id])

    // 3. Expired previewToken is rejected with OVERWRITE_CONFIRMATION_REQUIRED
    const expPreview = await previewCloudFolderOverwrite(portPC, creds, 'push_overwrite', tokenStore)
    nowMs += 6 * 60 * 1000
    await expectErrorCode(
      executeCloudFolderOverwrite(
        portPC,
        creds,
        { direction: 'push_overwrite', previewToken: expPreview.previewToken, confirmedOverwrite: true },
        tokenStore,
        createBackup
      ),
      'OVERWRITE_CONFIRMATION_REQUIRED'
    )

    // 4. Wrong passphrase on pull_overwrite preview fails with BAD_PASSPHRASE
    await expectErrorCode(
      previewCloudFolderOverwrite(portMac, { ...creds, passphrase: 'wrong-pass' }, 'pull_overwrite', tokenStore),
      'BAD_PASSPHRASE'
    )

    // 5. Short passphrase (< 6 chars) fails with VALIDATION_ERROR (D-2)
    await expectErrorCode(
      previewCloudFolderOverwrite(portMac, { ...creds, passphrase: '12345' }, 'push_overwrite', tokenStore),
      'VALIDATION_ERROR'
    )
  })
})
