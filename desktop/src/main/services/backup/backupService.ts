// Encrypted .csbackup export & fail-closed restore service (docs/CARDSTEP_V1_CONTRACT.md §4).
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs'
import { copyFile, open, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { REQUIRED_TABLES, SCHEMA_USER_VERSION } from '../../../shared/schema'
import { MIN_PASSPHRASE_LENGTH } from '../../../shared/types'
import {
  decryptFile,
  encryptFile,
  MAX_BACKUP_PLAINTEXT,
  MAX_LEGACY_BACKUP_RECOVERY_PLAINTEXT,
  ServiceError
} from '../crypto/envelopeCrypto'
import type { BackupDbPort, PreOverwriteBackupResult } from '../ports'

const SQLITE_HEADER_MAGIC = 'SQLite format 3\0'

export interface ExportBackupOptions {
  /** Private temp directory for staging plaintext SQLite snapshot (defaults to `<dirname(livePath)>/.backup-staging`). */
  tempDir?: string
  /** Upper bound on plaintext SQLite snapshot bytes (defaults to `MAX_BACKUP_PLAINTEXT`, aligned with restore). */
  maxPlaintextBytes?: number
}

export interface ExportBackupResult {
  fileName: string
  bytes: number
}

export interface RestoreBackupOptions {
  /** Clock override for deterministic pre-restore backup filenames in tests. */
  now?: () => Date
  /** Optional isolated directory for temporary decrypted candidate (defaults to live DB dir for atomic rename). */
  tempDir?: string
  /** Optional override for maximum decompressed SQLite size (defaults to `MAX_BACKUP_PLAINTEXT`). */
  maxPlaintextBytes?: number
  /** Controlled recovery escape hatch for legacy oversized backups created before size caps (up to 2 GiB). */
  allowOversizedLegacyRecovery?: boolean
}

export interface RestoreBackupResult {
  fileName: string
  preRestorePath: string | null
}

function formatStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\./g, '')
}

async function safeRm(path: string): Promise<void> {
  await rm(path, { force: true }).catch(() => undefined)
}

async function fileExists(path: string): Promise<boolean> {
  try {
    const fh = await open(path, 'r')
    await fh.close()
    return true
  } catch {
    return false
  }
}

async function removeWalShm(dbPath: string): Promise<void> {
  await Promise.all([safeRm(`${dbPath}-wal`), safeRm(`${dbPath}-shm`), safeRm(`${dbPath}-journal`)])
}

async function moveFile(src: string, dest: string): Promise<void> {
  try {
    await rename(src, dest)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === 'EXDEV') {
      await copyFile(src, dest)
      await safeRm(src)
      return
    }
    throw err
  }
}

/**
 * Verifies an isolated candidate SQLite file BEFORE touching the live database:
 * - Valid SQLite 3 header magic (rejects empty/non-SQLite files)
 * - Opens read-only via `node:sqlite` DatabaseSync
 * - `PRAGMA integrity_check` === 'ok'
 * - `PRAGMA foreign_key_check` is empty
 * - `PRAGMA user_version` <= SCHEMA_USER_VERSION (1)
 * - All REQUIRED_TABLES exist
 */
export async function verifyCandidateDatabase(candidatePath: string): Promise<{ userVersion: number }> {
  let fh
  try {
    fh = await open(candidatePath, 'r')
    const { size } = await fh.stat()
    if (size < 100) {
      throw new ServiceError('INVALID_FILE', 'Candidate database is empty or truncated')
    }
    const magic = Buffer.alloc(16)
    const { bytesRead } = await fh.read(magic, 0, 16, 0)
    if (bytesRead < 16 || magic.toString('latin1') !== SQLITE_HEADER_MAGIC) {
      throw new ServiceError('INVALID_FILE', 'Decrypted payload is not a SQLite 3 database')
    }
  } catch (err) {
    if (err instanceof ServiceError) throw err
    throw new ServiceError('INVALID_FILE', 'Cannot inspect candidate database file', { cause: err })
  } finally {
    await fh?.close()
  }

  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(candidatePath, { readOnly: true })

    const versionRow = db.prepare('PRAGMA user_version').get() as { user_version?: unknown } | undefined
    const userVersion = typeof versionRow?.user_version === 'number' ? versionRow.user_version : -1
    if (!Number.isInteger(userVersion) || userVersion < 0 || userVersion > SCHEMA_USER_VERSION) {
      throw new ServiceError(
        'INVALID_FILE',
        `Unsupported database schema version ${String(versionRow?.user_version)} (max ${SCHEMA_USER_VERSION})`
      )
    }

    const integrityRows = db.prepare('PRAGMA integrity_check').all() as Array<{ integrity_check?: unknown }>
    if (integrityRows.length !== 1 || integrityRows[0]?.integrity_check !== 'ok') {
      throw new ServiceError('INVALID_FILE', 'Candidate database failed PRAGMA integrity_check')
    }

    const fkRows = db.prepare('PRAGMA foreign_key_check').all()
    if (fkRows.length > 0) {
      throw new ServiceError('INVALID_FILE', 'Candidate database failed PRAGMA foreign_key_check')
    }

    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name?: unknown }>
    const present = new Set(tableRows.map((row) => String(row.name)))
    for (const required of REQUIRED_TABLES) {
      if (!present.has(required)) {
        throw new ServiceError('INVALID_FILE', `Candidate database is missing required table: ${required}`)
      }
    }

    return { userVersion }
  } catch (err) {
    if (err instanceof ServiceError) throw err
    throw new ServiceError('INVALID_FILE', 'Candidate database failed verification', { cause: err })
  } finally {
    db?.close()
  }
}

export interface PreOverwriteBackupOptions {
  /** Override destination directory (defaults to `<dirname(livePath)>/backups`). */
  backupsDir?: string
  /** Clock override for deterministic filenames in tests. */
  now?: () => Date
  /** Maximum number of pre-overwrite backups to retain (defaults to 5). */
  maxRetained?: number
}

const PRE_OVERWRITE_BACKUP_RE = /^pre-overwrite-\d{8}-\d{6}(?:-\d{3})?\.sqlite$/

function formatPreOverwriteStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const y = date.getFullYear()
  const m = pad(date.getMonth() + 1)
  const d = pad(date.getDate())
  const hh = pad(date.getHours())
  const mm = pad(date.getMinutes())
  const ss = pad(date.getSeconds())
  return `${y}${m}${d}-${hh}${mm}${ss}`
}

/**
 * Takes an automatic standalone SQLite snapshot (`VACUUM INTO`) into
 * `<userData>/backups/pre-overwrite-YYYYMMDD-HHmmss.sqlite` right BEFORE any
 * `pull_overwrite` mutates the local database, retaining only the newest `maxRetained` (5) copies.
 */
export function createPreOverwriteBackup(
  port: Pick<BackupDbPort, 'snapshotTo' | 'livePath'>,
  opts?: PreOverwriteBackupOptions
): PreOverwriteBackupResult {
  const backupsDir = opts?.backupsDir ?? join(dirname(port.livePath()), 'backups')
  const now = (opts?.now ?? (() => new Date()))()
  const maxRetained = Math.max(1, Math.trunc(opts?.maxRetained ?? 5))

  mkdirSync(backupsDir, { recursive: true })

  const baseStamp = formatPreOverwriteStamp(now)
  let fileName = `pre-overwrite-${baseStamp}.sqlite`
  let destPath = join(backupsDir, fileName)
  let seq = 1
  while (existsSync(destPath)) {
    fileName = `pre-overwrite-${baseStamp}-${String(seq).padStart(3, '0')}.sqlite`
    destPath = join(backupsDir, fileName)
    seq += 1
  }

  port.snapshotTo(destPath)

  // Retain only the newest `maxRetained` pre-overwrite backups.
  try {
    const existing = readdirSync(backupsDir)
      .filter((name) => PRE_OVERWRITE_BACKUP_RE.test(name))
      .sort()
      .reverse()
    for (const stale of existing.slice(maxRetained)) {
      try {
        unlinkSync(join(backupsDir, stale))
      } catch {
        // Best-effort pruning
      }
    }
  } catch {
    // Never fail the backup itself on pruning error
  }

  return { filePath: destPath, fileName }
}

/**
 * Exports the live database as a `.csbackup` file:
 * `VACUUM INTO` app-private temp dir -> stream-encrypt (64 KiB chunks) -> atomic rename to `destPath`.
 * Plaintext SQLite snapshots are NEVER staged inside the user's export/sync output directory.
 */
export async function exportBackup(
  port: BackupDbPort,
  passphrase: string,
  destPath: string,
  opts?: ExportBackupOptions
): Promise<ExportBackupResult> {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new ServiceError(
      'VALIDATION_ERROR',
      `Backup passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`
    )
  }
  const maxPlaintext = opts?.maxPlaintextBytes ?? MAX_BACKUP_PLAINTEXT
  const privateStagingDir = opts?.tempDir ?? join(dirname(port.livePath()), '.backup-staging')
  mkdirSync(privateStagingDir, { recursive: true, mode: 0o700 })
  const snapshotPath = join(privateStagingDir, `.cardstep-snapshot-${randomUUID()}.sqlite`)
  try {
    port.snapshotTo(snapshotPath)
    const { size: snapSize } = await stat(snapshotPath)
    if (snapSize > maxPlaintext) {
      throw new ServiceError(
        'INVALID_FILE',
        `Database snapshot (${snapSize} bytes) exceeds maximum restorable backup size (${maxPlaintext} bytes)`
      )
    }
    const { bytes } = await encryptFile('backup', snapshotPath, destPath, passphrase, undefined, maxPlaintext)
    return { fileName: basename(destPath), bytes }
  } finally {
    await safeRm(snapshotPath)
  }
}

/**
 * Fail-closed restore from a `.csbackup` file:
 * 1. Decrypts to an isolated temp file (verifies magic, header, GCM tag, gzip).
 * 2. Verifies SQLite integrity, foreign keys, `user_version <= 1`, and required tables.
 * 3. Only after verification passes: closes live DB, preserves `<live>.pre-restore-<ts>`,
 *    moves candidate into place, removes stale `-wal`/`-shm`, and reopens.
 * 4. On any swap/reopen failure: restores the pre-restore copy and reopens the original DB.
 */
export async function restoreBackup(
  port: BackupDbPort,
  passphrase: string,
  srcPath: string,
  opts?: RestoreBackupOptions
): Promise<RestoreBackupResult> {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new ServiceError('VALIDATION_ERROR', 'Backup passphrase must not be empty')
  }
  const livePath = port.livePath()
  const stagingDir = opts?.tempDir ?? dirname(livePath)
  const candidatePath = join(stagingDir, `.cardstep-restore-${randomUUID()}.sqlite`)

  const maxPlaintext =
    opts?.maxPlaintextBytes ??
    (opts?.allowOversizedLegacyRecovery ? MAX_LEGACY_BACKUP_RECOVERY_PLAINTEXT : MAX_BACKUP_PLAINTEXT)

  try {
    await decryptFile('backup', srcPath, candidatePath, passphrase, maxPlaintext)
    await verifyCandidateDatabase(candidatePath)

    const stamp = formatStamp((opts?.now ?? (() => new Date()))())
    const hadLive = await fileExists(livePath)
    const preRestorePath = hadLive ? `${livePath}.pre-restore-${stamp}` : null

    port.closeForSwap()
    let liveModified = false
    try {
      if (preRestorePath) {
        await copyFile(livePath, preRestorePath)
      }
      liveModified = true
      await moveFile(candidatePath, livePath)
      await removeWalShm(livePath)
      const reopenedState = port.reopenAfterSwap()
      if (reopenedState && reopenedState.mode !== 'ok') {
        throw new ServiceError(
          'INVALID_FILE',
          `Restored database failed to reopen in writable mode (${reopenedState.issue})`
        )
      }
      return { fileName: basename(srcPath), preRestorePath }
    } catch (swapErr) {
      try {
        if (liveModified) {
          if (preRestorePath && (await fileExists(preRestorePath))) {
            await copyFile(preRestorePath, livePath)
          } else {
            await safeRm(livePath)
          }
          await removeWalShm(livePath)
        }
        port.reopenAfterSwap()
      } catch {
        // Best-effort rollback; surface the primary swap failure below.
      }
      throw swapErr
    }
  } finally {
    await safeRm(candidatePath)
  }
}
