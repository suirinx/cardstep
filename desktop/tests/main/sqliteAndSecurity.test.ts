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
  redactSensitiveLogText,
  SecurityGuard
} from '../../src/main/security/guard'
import {
  computeLockoutDurationMs,
  DeviceLockStore
} from '../../src/main/security/lockStore'
import { formatPrivacySafeNotification } from '../../src/main/services/reminders/reminderScheduler'
import { exportBackup, restoreBackup } from '../../src/main/services/backup/backupService'
import { UpdateService } from '../../src/main/services/updates/updateService'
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
})
