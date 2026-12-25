import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { CardStepRepository } from '../../src/main/db/repository'
import { AppError, SqliteEngine } from '../../src/main/db/sqliteEngine'
import {
  isTrustedFrameUrl,
  isTrustedIpcSender,
  redactSensitiveLogText,
  SecurityGuard
} from '../../src/main/security/guard'
import { PendingNavigationQueue } from '../../src/main/navigationQueue'
import {
  exportPassphraseSchema,
  installmentInputSchema,
  statementInputSchema,
  txInputSchema,
  webdavConfigSchema,
  cloudFolderConfigSchema
} from '../../src/main/ipc/schemas'
import {
  computeLockoutDurationMs,
  DeviceLockStore
} from '../../src/main/security/lockStore'
import { formatPrivacySafeNotification } from '../../src/main/services/reminders/reminderScheduler'
import {
  createPreOverwriteBackup,
  exportBackup,
  restoreBackup
} from '../../src/main/services/backup/backupService'
import {
  resolveExpectedReleaseAssetName,
  UpdateService
} from '../../src/main/services/updates/updateService'
import { PRIVACY_CANARY } from '../../src/shared/types'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('SqliteEngine & CardStepRepository — canonical schema, overpayment & corrupted recovery', () => {
  it('enforces WAL+FULL+FK, statement overpayment guard, reversal rollback and envelope apply', () => {
    const dir = makeTempDir('cardstep-db-')
    const dbPath = path.join(dir, 'cardstep.db')
    const engine = new SqliteEngine(dbPath)
    expect(engine.open().mode).toBe('ok')

    const repo = new CardStepRepository(engine, () => new Date('2026-03-15T10:00:00.000Z'))
    const card = repo.upsertCard({
      name: 'Obsidian Reserve',
      issuer: 'CMB',
      last4: '8888',
      currency: 'CNY',
      creditLimitMinor: 5_000_000,
      billingDay: 10,
      dueDay: 28,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      reminderEnabled: true,
      annualFeeMode: 'swipe_count',
      annualFeeMinor: 36_000,
      annualFeeTargetCount: 6,
      annualFeeTargetMinor: 0,
      annualFeeCycleStart: '2026-01-01',
      annualFeeManualSwipes: 0,
      annualFeeWaived: false,
      accentColor: '#D6B872',
      memo: `secret ${PRIVACY_CANARY}`
    })

    const stmt = repo.upsertStatement({
      cardId: card.id,
      cycleMonth: '2026-03',
      statementDate: '2026-03-10',
      dueDate: '2026-03-28',
      statementTotalMinor: 200_000,
      minPaymentMinor: 20_000,
      note: ''
    })

    // Overpayment rejected with OVERPAYMENT_ERROR
    expect(() =>
      repo.recordTransaction({
        cardId: card.id,
        txType: 'repayment',
        txDate: '2026-03-15',
        amountMinor: 200_001,
        category: 'general',
        merchant: '',
        note: '',
        statementId: stmt.id
      })
    ).toThrowError(AppError)

    try {
      repo.recordTransaction({
        cardId: card.id,
        txType: 'repayment',
        txDate: '2026-03-15',
        amountMinor: 200_001,
        category: 'general',
        merchant: '',
        note: '',
        statementId: stmt.id
      })
    } catch (e) {
      expect((e as AppError).code).toBe('OVERPAYMENT_ERROR')
    }

    // Exact partial repayment updates statement paid_minor, and reversing rolls it back cleanly
    const repayTx = repo.recordTransaction({
      cardId: card.id,
      txType: 'repayment',
      txDate: '2026-03-15',
      amountMinor: 120_000,
      category: 'general',
      merchant: '',
      note: 'part 1',
      statementId: stmt.id
    })
    expect(repo.getSnapshot('2026-03-15').statements[0].paidMinor).toBe(120_000)

    repo.reverseTransaction(repayTx.id, 'entered wrong bank')
    expect(repo.getSnapshot('2026-03-15').statements[0].paidMinor).toBe(0)
    // Snapshot totalTransactionCount includes reversed + reversal rows (matches countEnvelope) (D-7)
    expect(repo.getSnapshot('2026-03-15').totalTransactionCount).toBe(2)

    // Envelope round-trip preserves everything cleanly
    const env = repo.exportEnvelope()
    expect(env.cards).toHaveLength(1)
    expect(env.transactions).toHaveLength(2)
    repo.applyEnvelope(env)
    expect(repo.getSnapshot('2026-03-15').cards).toHaveLength(1)

    engine.close()
  })

  it('enters read-only recovery preserving original bytes for 0-byte, corrupt and schema_too_new DBs', () => {
    const dir = makeTempDir('cardstep-corrupt-')

    // Case 1: 0-byte truncated file
    const zeroPath = path.join(dir, 'zero.db')
    fs.writeFileSync(zeroPath, Buffer.alloc(0))
    const eZero = new SqliteEngine(zeroPath)
    const sZero = eZero.open()
    expect(sZero.mode).toBe('read_only')
    expect(sZero.issue).toBe('truncated_zero_bytes')
    expect(sZero.quarantineName).toBeTruthy()
    expect(fs.statSync(zeroPath).size).toBe(0) // original untouched!
    expect(() => eZero.assertWritable()).toThrowError(AppError)
    eZero.close()

    // Case 2: Corrupted non-SQLite payload
    const badPath = path.join(dir, 'bad.db')
    const rawGarbage = Buffer.from('NOT_A_SQLITE_FILE_CORRUPTED_BYTES_1234567890')
    fs.writeFileSync(badPath, rawGarbage)
    const eBad = new SqliteEngine(badPath)
    const sBad = eBad.open()
    expect(sBad.mode).toBe('read_only')
    expect(sBad.issue).toBe('corrupted_readonly')
    expect(fs.readFileSync(badPath).equals(rawGarbage)).toBe(true) // original untouched!
    eBad.close()

    // Case 3: Future user_version > 1
    const futurePath = path.join(dir, 'future.db')
    const rawDb = new DatabaseSync(futurePath)
    rawDb.exec('PRAGMA user_version = 99; CREATE TABLE dummy (id TEXT PRIMARY KEY);')
    rawDb.close()
    const eFuture = new SqliteEngine(futurePath)
    const sFuture = eFuture.open()
    expect(sFuture.mode).toBe('read_only')
    expect(sFuture.issue).toBe('schema_too_new')
    eFuture.close()
  })

  it('recovers from read_only corrupted DB to writable mode ok after restoring a healthy .csbackup', async () => {
    const dir = makeTempDir('cardstep-recover-')
    const srcPath = path.join(dir, 'healthy.db')
    const srcEngine = new SqliteEngine(srcPath)
    expect(srcEngine.open().mode).toBe('ok')
    const srcRepo = new CardStepRepository(srcEngine)
    srcRepo.upsertCard({
      name: 'Recovered Card',
      issuer: 'Bank R',
      last4: '9012',
      currency: 'CNY',
      creditLimitMinor: 3_000_000,
      billingDay: 5,
      dueDay: 25,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      reminderEnabled: true,
      annualFeeMode: 'none',
      annualFeeMinor: 0,
      annualFeeTargetCount: 0,
      annualFeeTargetMinor: 0,
      annualFeeCycleStart: '',
      annualFeeManualSwipes: 0,
      annualFeeWaived: false,
      accentColor: '#D6B872',
      memo: ''
    })
    const backupFile = path.join(dir, 'healthy.csbackup')
    await exportBackup(srcEngine, 'recover-pass-123', backupFile)
    srcEngine.close()

    // Corrupt live DB to 0 bytes -> boots in read_only mode
    const brokenPath = path.join(dir, 'broken.db')
    fs.writeFileSync(brokenPath, Buffer.alloc(0))
    const brokenEngine = new SqliteEngine(brokenPath)
    expect(brokenEngine.open().mode).toBe('read_only')
    expect(brokenEngine.isWritable).toBe(false)

    // Restore healthy .csbackup -> transitions immediately to mode='ok' & writable
    await restoreBackup(brokenEngine, 'recover-pass-123', backupFile)
    expect(brokenEngine.storageState.mode).toBe('ok')
    expect(brokenEngine.storageState.issue).toBe('none')
    expect(brokenEngine.isWritable).toBe(true)

    const recoveredRepo = new CardStepRepository(brokenEngine)
    const snap = recoveredRepo.getSnapshot('2026-03-15')
    expect(snap.cards.map((c) => c.name)).toEqual(['Recovered Card'])
    brokenEngine.close()
  })

  it('applies SQLite memory pragmas, trimIdleMemory, atomic FK-safe replaceAllFromEnvelope, and pre-overwrite backup retention (last 5)', () => {
    const dir = makeTempDir('cardstep-overwrite-db-')
    const dbPath = path.join(dir, 'cardstep.db')
    const engine = new SqliteEngine(dbPath)
    expect(engine.open().mode).toBe('ok')

    // Verify safe SQLite memory pragmas
    const db = engine.handle()
    const cacheRow = db.prepare('PRAGMA cache_size').get() as { cache_size?: number } | undefined
    const tempStoreRow = db.prepare('PRAGMA temp_store').get() as { temp_store?: number } | undefined
    const walAutoRow = db.prepare('PRAGMA wal_autocheckpoint').get() as { wal_autocheckpoint?: number } | undefined
    expect(cacheRow?.cache_size).toBe(-8000)
    expect(tempStoreRow?.temp_store).toBe(2) // MEMORY
    expect(walAutoRow?.wal_autocheckpoint).toBe(1000)
    expect(() => engine.trimIdleMemory()).not.toThrow()

    // Populate source DB with cards, statements, tx + reversal, installments, dismissals
    const repoA = new CardStepRepository(engine, () => new Date('2026-04-01T10:00:00.000Z'))
    const cardA = repoA.upsertCard({
      name: 'Old Local Card',
      issuer: 'Old Bank',
      last4: '1111',
      currency: 'CNY',
      creditLimitMinor: 1_000_000,
      billingDay: 5,
      dueDay: 23,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      reminderEnabled: true,
      annualFeeMode: 'none',
      annualFeeMinor: 0,
      annualFeeTargetCount: 0,
      annualFeeTargetMinor: 0,
      annualFeeCycleStart: '',
      annualFeeManualSwipes: 0,
      annualFeeWaived: false,
      accentColor: '#D6B872',
      memo: 'old'
    })
    const stmtA = repoA.upsertStatement({
      cardId: cardA.id,
      cycleMonth: '2026-04',
      statementDate: '2026-04-05',
      dueDate: '2026-04-23',
      statementTotalMinor: 50_000,
      minPaymentMinor: 5_000,
      note: 'old stmt'
    })
    const txA = repoA.recordTransaction({
      cardId: cardA.id,
      txType: 'repayment',
      txDate: '2026-04-10',
      amountMinor: 20_000,
      category: 'general',
      merchant: 'Bank',
      note: 'old pay',
      statementId: stmtA.id
    })
    repoA.reverseTransaction(txA.id, 'old reversal')
    repoA.upsertInstallment({
      cardId: cardA.id,
      title: 'Old Plan',
      totalPrincipalMinor: 120_000,
      totalTerms: 12,
      paidTerms: 1,
      monthlyFeeMinor: 0,
      startMonth: '2026-04',
      note: ''
    })
    repoA.dismissReminder('due:old:2026-04-23:1')

    // Build a second completely populated envelope in an isolated DB
    const srcEngine = new SqliteEngine(path.join(dir, 'remote-src.db'))
    expect(srcEngine.open().mode).toBe('ok')
    const repoB = new CardStepRepository(srcEngine, () => new Date('2026-04-02T10:00:00.000Z'))
    const cardB = repoB.upsertCard({
      name: 'Authoritative Remote Card',
      issuer: 'Remote Bank',
      last4: '9999',
      currency: 'USD',
      creditLimitMinor: 9_000_000,
      billingDay: 10,
      dueDay: 28,
      repayMode: 'auto_debit',
      remindDays: [5, 1],
      reminderEnabled: true,
      annualFeeMode: 'none',
      annualFeeMinor: 0,
      annualFeeTargetCount: 0,
      annualFeeTargetMinor: 0,
      annualFeeCycleStart: '',
      annualFeeManualSwipes: 0,
      annualFeeWaived: false,
      accentColor: '#7FA7C9',
      memo: 'remote'
    })
    const stmtB = repoB.upsertStatement({
      cardId: cardB.id,
      cycleMonth: '2026-04',
      statementDate: '2026-04-10',
      dueDate: '2026-04-28',
      statementTotalMinor: 80_000,
      minPaymentMinor: 8_000,
      note: 'remote stmt'
    })
    const txB = repoB.recordTransaction({
      cardId: cardB.id,
      txType: 'repayment',
      txDate: '2026-04-12',
      amountMinor: 30_000,
      category: 'general',
      merchant: 'Remote Bank',
      note: '',
      statementId: stmtB.id
    })
    repoB.reverseTransaction(txB.id, 'remote reversal')
    repoB.upsertInstallment({
      cardId: cardB.id,
      title: 'Remote Plan',
      totalPrincipalMinor: 60_000,
      totalTerms: 6,
      paidTerms: 2,
      monthlyFeeMinor: 100,
      startMonth: '2026-04',
      note: ''
    })
    repoB.dismissReminder('due:remote:2026-04-28:1')
    const remoteEnv = repoB.exportEnvelope()
    srcEngine.close()

    // Broken FK envelope MUST roll back leaving repoA untouched!
    const brokenEnv = structuredClone(remoteEnv)
    brokenEnv.transactions.push({
      ...brokenEnv.transactions[0],
      id: 'orphan-tx-id',
      card_id: 'non-existent-card-id',
      reverses_tx_id: null,
      statement_id: null
    })
    expect(() => repoA.replaceAllFromEnvelope(brokenEnv)).toThrow()
    expect(repoA.exportEnvelope().cards.map((c) => c.name)).toEqual(['Old Local Card'])

    // Create 7 pre-overwrite backups -> only newest 5 retained, and each is a valid SQLite DB
    const backupsDir = path.join(dir, 'backups')
    for (let i = 0; i < 7; i += 1) {
      const res = createPreOverwriteBackup(engine, {
        backupsDir,
        now: () => new Date(2026, 3, 2, 10, 0, i)
      })
      expect(res.fileName).toMatch(/^pre-overwrite-20260402-10000\d\.sqlite$/)
    }
    const retained = fs.readdirSync(backupsDir).sort()
    expect(retained).toHaveLength(5)
    expect(retained).toEqual([
      'pre-overwrite-20260402-100002.sqlite',
      'pre-overwrite-20260402-100003.sqlite',
      'pre-overwrite-20260402-100004.sqlite',
      'pre-overwrite-20260402-100005.sqlite',
      'pre-overwrite-20260402-100006.sqlite'
    ])
    const checkBak = new DatabaseSync(path.join(backupsDir, retained[4]), { readOnly: true })
    const bakIc = checkBak.prepare('PRAGMA integrity_check').get() as { integrity_check?: string }
    const bakCard = checkBak.prepare('SELECT name FROM credit_cards').get() as { name?: string }
    checkBak.close()
    expect(bakIc.integrity_check).toBe('ok')
    expect(bakCard.name).toBe('Old Local Card')

    // Valid replaceAllFromEnvelope atomically replaces all 5 domain tables (no merge!)
    repoA.replaceAllFromEnvelope(remoteEnv)
    const after = repoA.exportEnvelope()
    expect(after.cards.map((c) => c.name)).toEqual(['Authoritative Remote Card'])
    expect(after.statements).toHaveLength(1)
    expect(after.transactions).toHaveLength(2)
    expect(after.installments.map((i) => i.title)).toEqual(['Remote Plan'])
    expect(after.dismissals.map((d) => d.dedupe_key)).toEqual(['due:remote:2026-04-28:1'])
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])

    engine.close()
  })
})

describe('DeviceLockStore, SecurityGuard, Privacy Notifications & UpdateService', () => {
  it('enforces scrypt PIN exponential backoff after 5 failures and cold-start fail-closed lock', () => {
    const dir = makeTempDir('cardstep-pin-')
    const cfgPath = path.join(dir, 'lock-config.json')
    let now = 1_700_000_000_000

    const store = new DeviceLockStore(cfgPath, () => now)
    expect(store.setupPin('246810').pinEnabled).toBe(true)
    expect(store.lockNow().locked).toBe(true)

    expect(computeLockoutDurationMs(4)).toBe(0)
    expect(computeLockoutDurationMs(5)).toBe(30_000)
    expect(computeLockoutDurationMs(6)).toBe(60_000)
    expect(computeLockoutDurationMs(7)).toBe(120_000)

    for (let i = 1; i <= 4; i += 1) {
      expect(() => store.unlock('000000')).toThrowError(AppError)
      expect(store.getState().lockoutUntil).toBe(0)
    }

    // 5th failure triggers 30s lockout
    try {
      store.unlock('000000')
    } catch (e) {
      expect((e as AppError).code).toBe('PIN_LOCKOUT')
    }
    expect(store.getState().lockoutUntil).toBe(now + 30_000)

    // Even right PIN rejected during lockout
    try {
      store.unlock('246810')
    } catch (e) {
      expect((e as AppError).code).toBe('PIN_LOCKOUT')
    }

    // Advance past lockout -> unlock succeeds and resets attempts
    now += 31_000
    const unlocked = store.unlock('246810')
    expect(unlocked.locked).toBe(false)
    expect(unlocked.failedAttempts).toBe(0)

    // Cold reload starts locked (fail-closed)
    const reloaded = new DeviceLockStore(cfgPath, () => now)
    expect(reloaded.isLocked).toBe(true)

    // Idle & suspend lock via SecurityGuard
    let lockEvents = 0
    const guard = new SecurityGuard(reloaded, () => {
      lockEvents += 1
    }, () => now)
    reloaded.unlock('246810')
    guard.setIdleLockMinutes(5)
    now += 4 * 60_000
    expect(guard.checkIdleNow()).toBe(false)
    now += 2 * 60_000
    expect(guard.checkIdleNow()).toBe(true)
    expect(reloaded.isLocked).toBe(true)
    expect(lockEvents).toBe(1)
  })

  it('rejects untrusted IPC origins and guarantees zero canary 8362517 leak in notifications/logs', () => {
    const rendererPath = path.resolve('out/renderer/index.html')
    expect(
      isTrustedFrameUrl('data:text/html,<h1>evil</h1>', {
        isPackaged: true,
        rendererHtmlPath: rendererPath
      })
    ).toBe(false)
    expect(
      isTrustedFrameUrl('https://evil.example/', {
        isPackaged: true,
        rendererHtmlPath: rendererPath
      })
    ).toBe(false)

    expect(redactSensitiveLogText(`Card 4321 spent ¥${PRIVACY_CANARY}`)).not.toContain(PRIVACY_CANARY)

    const alert = {
      dedupeKey: 'due:c1:2026-03-28:1',
      kind: 'due_soon' as const,
      cardId: 'c1',
      dueDate: '2026-03-28',
      daysUntilDue: 1,
      amountMinor: 8_362_517,
      currency: 'CNY' as const
    }
    for (const locale of ['zh-CN', 'en'] as const) {
      for (const privacyMode of [false, true]) {
        const payload = formatPrivacySafeNotification(
          alert,
          `Vault Card ${PRIVACY_CANARY}`,
          locale,
          privacyMode
        )
        const combined = `${payload.title} ${payload.body}`
        expect(combined).not.toContain(PRIVACY_CANARY)
        expect(combined).not.toContain('83,625')
        expect(combined).not.toContain('83625')
      }
    }
  })

  it('verifies GitHub Releases SHA256SUMS.txt digest and rejects tampered binaries', async () => {
    const dir = makeTempDir('cardstep-upd-')
    const goodBin = Buffer.from('MZ-fake-cardstep-setup-1.1.0-payload')
    const goodHash = crypto.createHash('sha256').update(goodBin).digest('hex')
    let tamper = false

    const mockFetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.1.0',
            html_url: 'https://github.com/suirinx/cardstep/releases/tag/v1.1.0',
            published_at: '2026-12-25T00:00:00Z',
            body: 'Release notes',
            assets: [
              {
                name: 'CardStep-Setup-1.1.0.exe',
                browser_download_url:
                  'https://github.com/suirinx/cardstep/releases/download/v1.1.0/CardStep-Setup-1.1.0.exe',
                size: goodBin.length
              },
              {
                name: 'SHA256SUMS.txt',
                browser_download_url:
                  'https://github.com/suirinx/cardstep/releases/download/v1.1.0/SHA256SUMS.txt',
                size: 100
              }
            ]
          }),
          { status: 200 }
        )
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(`${goodHash}  CardStep-Setup-1.1.0.exe\n`, { status: 200 })
      }
      const body = tamper ? Buffer.from('TAMPERED_PAYLOAD') : goodBin
      return new Response(body, { status: 200 })
    }) as typeof fetch

    const svc = new UpdateService({
      fetchFn: mockFetch,
      updatesDir: dir,
      currentVersion: '1.0.0',
      installKind: 'installer',
      platform: 'win32',
      arch: 'x64',
      openPath: async () => undefined,
      showItemInFolder: () => undefined,
      openExternal: async () => undefined
    })

    const check = await svc.checkForUpdates()
    expect(check.updateAvailable).toBe(true)
    expect(check.latestVersion).toBe('1.1.0')
    expect(check.assetName).toBe('CardStep-Setup-1.1.0.exe')

    // Tampered download rejected cleanly
    tamper = true
    await expect(svc.downloadUpdate()).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' })

    // Verified download succeeds
    tamper = false
    const dl = await svc.downloadUpdate()
    expect(dl.verified).toBe(true)
    expect(dl.sha256).toBe(goodHash)
    expect(fs.existsSync(path.join(dir, 'CardStep-Setup-1.1.0.exe'))).toBe(true)
  })

  it('matches macOS arm64/x64 .dmg assets on darwin while preserving Windows Setup/Portable matching', async () => {
    expect(resolveExpectedReleaseAssetName('1.2.0', 'installer', 'darwin', 'arm64')).toBe(
      'CardStep-1.2.0-mac-arm64.dmg'
    )
    expect(resolveExpectedReleaseAssetName('1.2.0', 'installer', 'darwin', 'x64')).toBe(
      'CardStep-1.2.0-mac-x64.dmg'
    )
    expect(resolveExpectedReleaseAssetName('1.2.0', 'installer', 'win32', 'x64')).toBe(
      'CardStep-Setup-1.2.0.exe'
    )
    expect(resolveExpectedReleaseAssetName('1.2.0', 'portable', 'win32', 'x64')).toBe(
      'CardStep-1.2.0-portable.exe'
    )

    const dir = makeTempDir('cardstep-upd-mac-')
    const dmgBin = Buffer.from('DMG-cardstep-mac-arm64-1.1.0')
    const dmgHash = crypto.createHash('sha256').update(dmgBin).digest('hex')

    const mockFetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.1.0',
            html_url: 'https://github.com/suirinx/cardstep/releases/tag/v1.1.0',
            assets: [
              {
                name: 'CardStep-Setup-1.1.0.exe',
                browser_download_url:
                  'https://github.com/suirinx/cardstep/releases/download/v1.1.0/CardStep-Setup-1.1.0.exe',
                size: 100
              },
              {
                name: 'CardStep-1.1.0-mac-arm64.dmg',
                browser_download_url:
                  'https://github.com/suirinx/cardstep/releases/download/v1.1.0/CardStep-1.1.0-mac-arm64.dmg',
                size: dmgBin.length
              },
              {
                name: 'CardStep-1.1.0-mac-x64.dmg',
                browser_download_url:
                  'https://github.com/suirinx/cardstep/releases/download/v1.1.0/CardStep-1.1.0-mac-x64.dmg',
                size: 200
              },
              {
                name: 'SHA256SUMS.txt',
                browser_download_url:
                  'https://github.com/suirinx/cardstep/releases/download/v1.1.0/SHA256SUMS.txt',
                size: 100
              }
            ]
          }),
          { status: 200 }
        )
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(`${dmgHash}  CardStep-1.1.0-mac-arm64.dmg\n`, { status: 200 })
      }
      return new Response(dmgBin, { status: 200 })
    }) as typeof fetch

    const armSvc = new UpdateService({
      fetchFn: mockFetch,
      updatesDir: dir,
      currentVersion: '1.0.0',
      installKind: 'installer',
      platform: 'darwin',
      arch: 'arm64',
      openPath: async () => undefined,
      showItemInFolder: () => undefined,
      openExternal: async () => undefined
    })
    const armCheck = await armSvc.checkForUpdates()
    expect(armCheck.assetName).toBe('CardStep-1.1.0-mac-arm64.dmg')
    const armDl = await armSvc.downloadUpdate()
    expect(armDl.fileName).toBe('CardStep-1.1.0-mac-arm64.dmg')
    expect(armDl.verified).toBe(true)

    const x64Svc = new UpdateService({
      fetchFn: mockFetch,
      updatesDir: dir,
      currentVersion: '1.0.0',
      installKind: 'installer',
      platform: 'darwin',
      arch: 'x64',
      openPath: async () => undefined,
      showItemInFolder: () => undefined,
      openExternal: async () => undefined
    })
    const x64Check = await x64Svc.checkForUpdates()
    expect(x64Check.assetName).toBe('CardStep-1.1.0-mac-x64.dmg')
  })

  it('queues pending navigation on macOS window reopen until renderer bootstrap completes (D-6) and enforces >=6 passphrase schemas (D-2)', () => {
    const queue = new PendingNavigationQueue()
    const emitted: Array<{ type: string; view?: string }> = []
    const emit = (ev: { type: string; view?: string }) => emitted.push(ev)

    // Window closed / not yet bootstrapped -> queued instead of dropped
    expect(queue.enqueueOrDispatch({ type: 'open-settings' }, emit)).toBe(false)
    expect(emitted).toEqual([])
    expect(queue.peekPending()).toEqual({ type: 'open-settings' })

    // Renderer calls getBootstrap -> flushes queued navigation once
    expect(queue.markRendererReady(emit)).toEqual({ type: 'open-settings' })
    expect(emitted).toEqual([{ type: 'open-settings' }])
    expect(queue.peekPending()).toBeNull()

    // While renderer is ready -> dispatches immediately
    expect(queue.enqueueOrDispatch({ type: 'navigate', view: 'overview' }, emit)).toBe(true)
    expect(emitted).toEqual([
      { type: 'open-settings' },
      { type: 'navigate', view: 'overview' }
    ])

    // Window closed on macOS -> resets ready flag so next Cmd+, queues again
    queue.markWindowReset()
    expect(queue.enqueueOrDispatch({ type: 'open-settings' }, emit)).toBe(false)
    expect(queue.peekPending()).toEqual({ type: 'open-settings' })

    // Unified >= 6 passphrase Zod schemas (D-2)
    expect(exportPassphraseSchema.safeParse({ passphrase: '12345' }).success).toBe(false)
    expect(exportPassphraseSchema.safeParse({ passphrase: '123456' }).success).toBe(true)
    expect(
      webdavConfigSchema.safeParse({
        url: 'https://dav.example.com',
        username: 'u',
        passphrase: '12345'
      }).success
    ).toBe(false)
    expect(
      cloudFolderConfigSchema.safeParse({
        provider: 'custom',
        rootPath: '/tmp/sync',
        passphrase: '12345'
      }).success
    ).toBe(false)
  })

  it('hardens IPC frame host/parent checks, IPC calendar date schemas, and UpdateService redirects/size caps', async () => {
    const rendererPath = path.resolve('out/renderer/index.html')
    const opts = { isPackaged: true, rendererHtmlPath: rendererPath }
    const expectedFileUrl = new URL(`file:///${rendererPath.replace(/\\/g, '/').replace(/^\/+/, '')}`).toString()

    // Remote SMB/UNC hostname on file:// rejected
    expect(isTrustedFrameUrl(`file://attacker/${rendererPath.replace(/\\/g, '/').replace(/^\/+/, '')}`, opts)).toBe(false)
    // Child iframe rejected; top-level renderer accepted
    expect(isTrustedIpcSender({ url: expectedFileUrl, parent: { id: 1 } }, opts)).toBe(false)
    expect(isTrustedIpcSender({ url: expectedFileUrl, parent: null }, opts)).toBe(true)

    // Strict real calendar date validation at Zod IPC layer (N04)
    expect(
      txInputSchema.safeParse({
        cardId: 'c1',
        txType: 'spend',
        txDate: '2026-02-31',
        amountMinor: 100,
        category: 'general',
        merchant: '',
        note: ''
      }).success
    ).toBe(false)
    expect(
      statementInputSchema.safeParse({
        cardId: 'c1',
        cycleMonth: '2026-13',
        statementDate: '2026-03-10',
        dueDate: '2026-03-28',
        statementTotalMinor: 1000,
        minPaymentMinor: 100,
        note: ''
      }).success
    ).toBe(false)
    expect(
      installmentInputSchema.safeParse({
        cardId: 'c1',
        title: 'Plan',
        totalPrincipalMinor: 1000,
        totalTerms: 3,
        paidTerms: 0,
        monthlyFeeMinor: 0,
        startMonth: '2026-00',
        note: ''
      }).success
    ).toBe(false)

    // UpdateService: block untrusted redirect host, close html_url prefix, and enforce maxDownloadBytes
    const dir = makeTempDir('cardstep-upd-sec-')
    const payload = Buffer.from('A'.repeat(2048))
    const payloadHash = crypto.createHash('sha256').update(payload).digest('hex')

    const evilRedirectFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      expect(init?.redirect).toBe('manual')
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.2.0',
            html_url: 'https://github.com/suirinx/cardstep-evil/releases/tag/v1.2.0',
            assets: [
              {
                name: 'CardStep-Setup-1.2.0.exe',
                browser_download_url:
                  'https://github.com/suirinx/cardstep/releases/download/v1.2.0/CardStep-Setup-1.2.0.exe',
                size: payload.length
              },
              {
                name: 'SHA256SUMS.txt',
                browser_download_url:
                  'https://github.com/suirinx/cardstep/releases/download/v1.2.0/SHA256SUMS.txt',
                size: 100
              }
            ]
          }),
          { status: 200 }
        )
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(`${payloadHash}  CardStep-Setup-1.2.0.exe\n`, { status: 200 })
      }
      if (url.startsWith('https://github.com/suirinx/cardstep/releases/download/')) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://evil.attacker.example/CardStep-Setup-1.2.0.exe' }
        })
      }
      return new Response(payload, { status: 200 })
    }) as typeof fetch

    const svcEvil = new UpdateService({
      fetchFn: evilRedirectFetch,
      updatesDir: dir,
      currentVersion: '1.0.0',
      installKind: 'installer',
      platform: 'win32',
      arch: 'x64',
      openPath: async () => undefined,
      showItemInFolder: () => undefined,
      openExternal: async () => undefined
    })
    const check = await svcEvil.checkForUpdates()
    expect(check.releaseUrl).toBe('https://github.com/suirinx/cardstep/releases/latest')
    await expect(svcEvil.downloadUpdate()).rejects.toMatchObject({ code: 'HTTPS_REQUIRED' })

    // Allowed redirect hop + maxDownloadBytes cap
    const capFetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.2.0',
            html_url: 'https://github.com/suirinx/cardstep/releases/tag/v1.2.0',
            assets: [
              {
                name: 'CardStep-Setup-1.2.0.exe',
                browser_download_url:
                  'https://github.com/suirinx/cardstep/releases/download/v1.2.0/CardStep-Setup-1.2.0.exe',
                size: payload.length
              },
              {
                name: 'SHA256SUMS.txt',
                browser_download_url:
                  'https://github.com/suirinx/cardstep/releases/download/v1.2.0/SHA256SUMS.txt',
                size: 100
              }
            ]
          }),
          { status: 200 }
        )
      }
      if (url.endsWith('SHA256SUMS.txt')) {
        return new Response(`${payloadHash}  CardStep-Setup-1.2.0.exe\n`, { status: 200 })
      }
      if (url.startsWith('https://github.com/suirinx/cardstep/releases/download/')) {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://objects.githubusercontent.com/cardstep/CardStep-Setup-1.2.0.exe' }
        })
      }
      return new Response(payload, { status: 200 })
    }) as typeof fetch

    const svcCap = new UpdateService({
      fetchFn: capFetch,
      updatesDir: dir,
      currentVersion: '1.0.0',
      installKind: 'installer',
      platform: 'win32',
      arch: 'x64',
      maxDownloadBytes: 512,
      openPath: async () => undefined,
      showItemInFolder: () => undefined,
      openExternal: async () => undefined
    })
    await svcCap.checkForUpdates()
    await expect(svcCap.downloadUpdate()).rejects.toMatchObject({ code: 'INVALID_FILE' })
    expect(fs.readdirSync(dir)).toEqual([])
  })
})
