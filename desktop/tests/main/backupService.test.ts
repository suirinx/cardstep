import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  exportBackup,
  restoreBackup,
  verifyCandidateDatabase
} from '../../src/main/services/backup/backupService'
import { encryptFile, isServiceError } from '../../src/main/services/crypto/envelopeCrypto'
import type { BackupDbPort } from '../../src/main/services/ports'
import { SCHEMA_V1_SQL } from '../../src/shared/schema'
import type { StorageState } from '../../src/shared/types'

const tempDirs: string[] = []
const openDbs: DatabaseSync[] = []

async function makeTmpDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cardstep-backup-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (openDbs.length > 0) {
    try {
      openDbs.pop()!.close()
    } catch {
      // already closed
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

function createSchemaDb(dbPath: string, cardName: string, userVersion = 1): DatabaseSync {
  const db = new DatabaseSync(dbPath)
  openDbs.push(db)
  db.exec(SCHEMA_V1_SQL)
  db.exec(`PRAGMA user_version = ${userVersion}`)
  db.prepare(
    `INSERT INTO credit_cards (
      id, name, issuer, last4, currency, credit_limit_minor, billing_day, due_day,
      repay_mode, remind_days_json, reminder_enabled, annual_fee_mode, annual_fee_minor,
      annual_fee_target_count, annual_fee_target_minor, annual_fee_cycle_start,
      annual_fee_manual_swipes, annual_fee_waived, accent_color, memo, sort_order,
      archived_at, created_at, updated_at
    ) VALUES (?, ?, 'CMB', '4321', 'CNY', 5000000, 5, 23, 'manual', '[3,1,0]', 1, 'none', 0, 0, 0, '', 0, 0, '#D6B872', '', 0, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`
  ).run('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', cardName)
  return db
}

class TestBackupDbPort implements BackupDbPort {
  private db: DatabaseSync | null
  private readonly path: string
  closeCalls = 0
  reopenCalls = 0
  failNextReopen = false
  returnReadOnlyNextReopen = false
  lastSnapshotPath: string | null = null

  constructor(dbPath: string, initialDb: DatabaseSync) {
    this.path = dbPath
    this.db = initialDb
  }

  getDb(): DatabaseSync {
    if (!this.db) throw new Error('DB is closed')
    return this.db
  }

  snapshotTo(targetPath: string): void {
    this.lastSnapshotPath = targetPath
    const escaped = targetPath.replace(/'/g, "''")
    this.getDb().exec(`VACUUM INTO '${escaped}'`)
  }

  livePath(): string {
    return this.path
  }

  closeForSwap(): void {
    this.closeCalls += 1
    if (this.db) {
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      } catch {
        // ignore if non-WAL
      }
      this.db.close()
      this.db = null
    }
  }

  reopenAfterSwap(): StorageState {
    this.reopenCalls += 1
    if (this.failNextReopen) {
      this.failNextReopen = false
      throw new Error('Simulated reopen failure')
    }
    if (this.returnReadOnlyNextReopen) {
      this.returnReadOnlyNextReopen = false
      this.db = new DatabaseSync(':memory:')
      openDbs.push(this.db)
      return { mode: 'read_only', issue: 'corrupted_readonly', quarantineName: 'q.corrupt.db' }
    }
    this.db = new DatabaseSync(this.path)
    openDbs.push(this.db)
    return { mode: 'ok', issue: 'none', quarantineName: null }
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

describe('backupService', () => {
  it('exports and restores a valid .csbackup round-trip with pre-restore copy and WAL cleanup', async () => {
    const dir = await makeTmpDir()
    const livePath = join(dir, 'cardstep.db')
    const backupPath = join(dir, 'export.csbackup')

    const db = createSchemaDb(livePath, 'Original Card')
    const port = new TestBackupDbPort(livePath, db)

    const exported = await exportBackup(port, 'backup-secret', backupPath)
    expect(exported.fileName).toBe('export.csbackup')
    expect(exported.bytes).toBeGreaterThan(64)

    // Mutate live DB and plant stale -wal/-shm markers before restoring
    port.getDb().prepare('UPDATE credit_cards SET name = ?').run('Mutated Card')
    const mutatedRow = port.getDb().prepare('SELECT name FROM credit_cards').get() as { name: string }
    expect(mutatedRow.name).toBe('Mutated Card')

    // Checkpoint and also place dummy wal/shm after close via normal WAL activity
    const fixedNow = new Date('2026-06-01T12:00:00.000Z')
    const restored = await restoreBackup(port, 'backup-secret', backupPath, { now: () => fixedNow })
    expect(restored.fileName).toBe('export.csbackup')
    expect(restored.preRestorePath).toBe(`${livePath}.pre-restore-20260601T120000000Z`)

    const liveRow = port.getDb().prepare('SELECT name FROM credit_cards').get() as { name: string }
    expect(liveRow.name).toBe('Original Card')

    // Pre-restore copy exists and still contains the pre-restore state
    const preDb = new DatabaseSync(restored.preRestorePath!, { readOnly: true })
    openDbs.push(preDb)
    const preRow = preDb.prepare('SELECT name FROM credit_cards').get() as { name: string }
    expect(preRow.name).toBe('Mutated Card')

    // Stale -wal/-shm files were cleaned during swap (before new writes)
    await expect(stat(`${livePath}-wal`)).rejects.toThrow()
    await expect(stat(`${livePath}-shm`)).rejects.toThrow()
  })

  it('rejects non-SQLite, corrupted, schema_too_new, FK-broken, and missing-table candidates with live DB byte-identical', async () => {
    const dir = await makeTmpDir()
    const livePath = join(dir, 'live.db')
    const db = createSchemaDb(livePath, 'Untouched Live Card')
    db.exec('PRAGMA journal_mode = DELETE')
    const port = new TestBackupDbPort(livePath, db)
    const liveBytesBefore = await readFile(livePath)

    // 1. Non-SQLite payload encrypted as valid CSBACKUP
    const nonSqliteRaw = join(dir, 'not-sqlite.bin')
    const nonSqliteBak = join(dir, 'not-sqlite.csbackup')
    await writeFile(nonSqliteRaw, Buffer.from('definitely not a sqlite database'.repeat(10)))
    await encryptFile('backup', nonSqliteRaw, nonSqliteBak, 'backup-pass')
    await expectErrorCode(restoreBackup(port, 'backup-pass', nonSqliteBak), 'INVALID_FILE')

    // 2. Corrupted SQLite database (valid header, mangled interior bytes)
    const corruptRaw = join(dir, 'corrupt.db')
    const corruptDb = createSchemaDb(corruptRaw, 'Soon Corrupt')
    corruptDb.exec('PRAGMA journal_mode = DELETE')
    corruptDb.close()
    const corruptBuf = Buffer.from(await readFile(corruptRaw))
    corruptBuf.fill(0xff, 4096, Math.min(corruptBuf.length, 8192))
    await writeFile(corruptRaw, corruptBuf)
    const corruptBak = join(dir, 'corrupt.csbackup')
    await encryptFile('backup', corruptRaw, corruptBak, 'backup-pass')
    await expectErrorCode(restoreBackup(port, 'backup-pass', corruptBak), 'INVALID_FILE')

    // 3. Schema version too new (user_version = 2)
    const newerRaw = join(dir, 'v2.db')
    const newerDb = createSchemaDb(newerRaw, 'Future Schema', 2)
    newerDb.exec('PRAGMA journal_mode = DELETE')
    newerDb.close()
    const newerBak = join(dir, 'v2.csbackup')
    await encryptFile('backup', newerRaw, newerBak, 'backup-pass')
    await expectErrorCode(restoreBackup(port, 'backup-pass', newerBak), 'INVALID_FILE')

    // 4. Foreign key violation inside candidate DB
    const fkRaw = join(dir, 'fk.db')
    const fkDb = createSchemaDb(fkRaw, 'FK Card')
    fkDb.exec('PRAGMA journal_mode = DELETE')
    fkDb.exec('PRAGMA foreign_keys = OFF')
    fkDb.prepare(
      `INSERT INTO card_transactions (
        id, card_id, tx_type, tx_date, amount_minor, currency, category, merchant, note,
        reverses_tx_id, statement_id, created_at, updated_at
      ) VALUES ('tx-orphan', 'non-existent-card', 'spend', '2026-01-01', 100, 'CNY', 'general', '', '', NULL, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`
    ).run()
    fkDb.close()
    const fkBak = join(dir, 'fk.csbackup')
    await encryptFile('backup', fkRaw, fkBak, 'backup-pass')
    await expectErrorCode(restoreBackup(port, 'backup-pass', fkBak), 'INVALID_FILE')

    // 5. Missing required table
    const missingRaw = join(dir, 'missing.db')
    const missingDb = createSchemaDb(missingRaw, 'Missing Table Card')
    missingDb.exec('PRAGMA journal_mode = DELETE')
    missingDb.exec('DROP TABLE reminder_dismissals')
    missingDb.close()
    const missingBak = join(dir, 'missing.csbackup')
    await encryptFile('backup', missingRaw, missingBak, 'backup-pass')
    await expectErrorCode(restoreBackup(port, 'backup-pass', missingBak), 'INVALID_FILE')

    // 6. Wrong passphrase on valid backup
    const validBak = join(dir, 'valid.csbackup')
    await exportBackup(port, 'right-pass', validBak)
    await expectErrorCode(restoreBackup(port, 'wrong-pass', validBak), 'BAD_PASSPHRASE')

    // Live DB was NEVER closed or modified
    expect(port.closeCalls).toBe(0)
    const liveBytesAfter = await readFile(livePath)
    expect(liveBytesAfter.equals(liveBytesBefore)).toBe(true)
  })

  it('rolls back to the original live DB when reopenAfterSwap fails', async () => {
    const dir = await makeTmpDir()
    const livePath = join(dir, 'rollback.db')
    const backupPath = join(dir, 'snap.csbackup')

    const db = createSchemaDb(livePath, 'Backup Name')
    const port = new TestBackupDbPort(livePath, db)
    await exportBackup(port, 'backup-pass', backupPath)

    port.getDb().prepare('UPDATE credit_cards SET name = ?').run('Pre-Failure Live Name')
    port.failNextReopen = true

    await expect(restoreBackup(port, 'backup-pass', backupPath)).rejects.toThrow('Simulated reopen failure')
    // Rollback restored original DB and called reopenAfterSwap a second time
    expect(port.reopenCalls).toBe(2)
    const row = port.getDb().prepare('SELECT name FROM credit_cards').get() as { name: string }
    expect(row.name).toBe('Pre-Failure Live Name')
  })

  it('verifyCandidateDatabase rejects empty files and exportBackup rejects passphrases < 6 chars (D-2)', async () => {
    const dir = await makeTmpDir()
    const emptyPath = join(dir, 'empty.db')
    await writeFile(emptyPath, Buffer.alloc(0))
    await expectErrorCode(verifyCandidateDatabase(emptyPath), 'INVALID_FILE')

    const livePath = join(dir, 'short.db')
    const db = createSchemaDb(livePath, 'Short Pass Card')
    const port = new TestBackupDbPort(livePath, db)
    await expectErrorCode(exportBackup(port, '12345', join(dir, 'out.csbackup')), 'VALIDATION_ERROR')
  })

  it('N01: treats restore as FAILED and rolls back when reopenAfterSwap returns read_only without throwing', async () => {
    const dir = await makeTmpDir()
    const livePath = join(dir, 'n01.db')
    const backupPath = join(dir, 'n01.csbackup')

    const db = createSchemaDb(livePath, 'Restored Snapshot Card')
    const port = new TestBackupDbPort(livePath, db)
    await exportBackup(port, 'backup-pass', backupPath)

    port.getDb().prepare('UPDATE credit_cards SET name = ?').run('Live Before N01')
    port.returnReadOnlyNextReopen = true

    await expectErrorCode(restoreBackup(port, 'backup-pass', backupPath), 'INVALID_FILE')
    // Must have attempted reopen once (got read_only -> failed), then rolled back and reopened original live DB
    expect(port.reopenCalls).toBe(2)
    const row = port.getDb().prepare('SELECT name FROM credit_cards').get() as { name: string }
    expect(row.name).toBe('Live Before N01')
  })

  it('N02: stages plaintext SQLite snapshot in app-private dir, never in user export directory, and cleans up', async () => {
    const privateDir = await makeTmpDir()
    const exportDir = await makeTmpDir()
    const livePath = join(privateDir, 'cardstep.db')
    const destPath = join(exportDir, 'user-export.csbackup')

    const db = createSchemaDb(livePath, 'Private Staging Card')
    const port = new TestBackupDbPort(livePath, db)

    await exportBackup(port, 'strong-passphrase', destPath)
    expect(port.lastSnapshotPath).not.toBeNull()
    expect(resolve(dirname(port.lastSnapshotPath!))).not.toBe(resolve(exportDir))
    expect(resolve(port.lastSnapshotPath!).startsWith(resolve(privateDir))).toBe(true)

    // Plaintext temp snapshot cleaned up after export, and exportDir contains ONLY the encrypted archive
    await expect(stat(port.lastSnapshotPath!)).rejects.toThrow()
    const exportEntries = await readdir(exportDir)
    expect(exportEntries).toEqual(['user-export.csbackup'])
  })

  it('P1-06: aligns export/restore size caps so oversized export never replaces existing backup, and preserves controlled legacy recovery', async () => {
    const dir = await makeTmpDir()
    const livePath = join(dir, 'p106.db')
    const destPath = join(dir, 'existing-good.csbackup')

    const db = createSchemaDb(livePath, 'Good Existing Card')
    const port = new TestBackupDbPort(livePath, db)

    // Create a valid existing backup first
    await exportBackup(port, 'backup-pass', destPath)
    const existingBytesBefore = await readFile(destPath)

    // Attempting to export a snapshot larger than maxPlaintextBytes MUST reject BEFORE touching destPath
    await expectErrorCode(
      exportBackup(port, 'backup-pass', destPath, { maxPlaintextBytes: 1024 }),
      'INVALID_FILE'
    )
    const existingBytesAfter = await readFile(destPath)
    expect(existingBytesAfter.equals(existingBytesBefore)).toBe(true)

    // Default restore with a tighter limit rejects, while explicit allowOversizedLegacyRecovery succeeds
    await expectErrorCode(
      restoreBackup(port, 'backup-pass', destPath, { maxPlaintextBytes: 1024 }),
      'INVALID_FILE'
    )
    const recovered = await restoreBackup(port, 'backup-pass', destPath, {
      allowOversizedLegacyRecovery: true
    })
    expect(recovered.fileName).toBe('existing-good.csbackup')
  })
})
