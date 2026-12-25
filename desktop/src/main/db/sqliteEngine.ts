// SQLite persistence engine (`node:sqlite`, WAL + FULL + FK + WriteGate + read-only quarantine).
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { REQUIRED_TABLES, SCHEMA_USER_VERSION, SCHEMA_V1_SQL } from '../../shared/schema'
import type { StorageIssue, StorageState } from '../../shared/types'
import type { BackupDbPort } from '../services/ports'
import type { ErrorCode } from '../../shared/ipc'

export class AppError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = 'AppError'
    this.code = code
  }
}

function classifyError(err: unknown): StorageIssue {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase()
  const code = (err as { code?: string } | null)?.code?.toUpperCase() ?? ''
  if (code === 'ENOSPC' || msg.includes('disk full') || msg.includes('database or disk is full')) {
    return 'disk_full'
  }
  if (code === 'EACCES' || code === 'EPERM' || msg.includes('permission') || msg.includes('readonly')) {
    return 'permission_denied'
  }
  if (code === 'EBUSY' || msg.includes('database is locked') || msg.includes('busy')) {
    return 'file_locked'
  }
  if (msg.includes('not a database') || msg.includes('malformed') || msg.includes('corrupt')) {
    return 'corrupted_readonly'
  }
  return 'open_failed'
}

function quarantineDatabaseFiles(dbPath: string): string | null {
  try {
    const dir = path.dirname(dbPath)
    const quarantineDir = path.join(dir, 'quarantine')
    fs.mkdirSync(quarantineDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const baseName = `cardstep-${stamp}.corrupt.db`
    const dest = path.join(quarantineDir, baseName)
    if (fs.existsSync(dbPath)) {
      fs.copyFileSync(dbPath, dest)
    }
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const sidecar = `${dbPath}${suffix}`
      if (fs.existsSync(sidecar)) {
        try {
          fs.copyFileSync(sidecar, `${dest}${suffix}`)
        } catch {
          // best effort sidecar quarantine
        }
      }
    }
    return baseName
  } catch {
    return null
  }
}

export class SqliteEngine implements BackupDbPort {
  private readonly dbPath: string
  private db: DatabaseSync | null = null
  private state: StorageState = { mode: 'ok', issue: 'none', quarantineName: null }

  constructor(dbPath: string) {
    this.dbPath = path.resolve(dbPath)
  }

  get storageState(): StorageState {
    return { ...this.state }
  }

  get isWritable(): boolean {
    return this.state.mode === 'ok' && this.db !== null
  }

  livePath(): string {
    return this.dbPath
  }

  open(): StorageState {
    if (this.db) {
      this.close()
    }
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true })

    // 1. Detect 0-byte truncated file BEFORE SQLite silently initializes over it
    if (fs.existsSync(this.dbPath)) {
      let stat: fs.Stats
      try {
        stat = fs.statSync(this.dbPath)
      } catch (err) {
        return this.enterReadOnlyFallback(classifyError(err), null)
      }
      if (stat.isFile() && stat.size === 0) {
        const qName = quarantineDatabaseFiles(this.dbPath)
        return this.enterReadOnlyFallback('truncated_zero_bytes', qName)
      }
    }

    const existed = fs.existsSync(this.dbPath)
    let opened: DatabaseSync
    try {
      opened = new DatabaseSync(this.dbPath, { timeout: 5000 })
    } catch (err) {
      const issue = classifyError(err)
      const qName = issue === 'corrupted_readonly' ? quarantineDatabaseFiles(this.dbPath) : null
      return this.enterReadOnlyFallback(issue, qName)
    }

    try {
      opened.exec('PRAGMA busy_timeout = 5000;')

      if (existed) {
        const verRow = opened.prepare('PRAGMA user_version').get() as
          | { user_version?: number }
          | undefined
        const userVersion = typeof verRow?.user_version === 'number' ? verRow.user_version : 0
        if (userVersion > SCHEMA_USER_VERSION) {
          opened.close()
          return this.enterReadOnlyFallback('schema_too_new', null)
        }

        const icRow = opened.prepare('PRAGMA integrity_check').get() as
          | { integrity_check?: string }
          | undefined
        if (icRow?.integrity_check !== 'ok') {
          opened.close()
          const qName = quarantineDatabaseFiles(this.dbPath)
          return this.enterReadOnlyFallback('corrupted_readonly', qName)
        }
      }

      opened.exec('PRAGMA journal_mode = WAL;')
      opened.exec('PRAGMA synchronous = FULL;')
      opened.exec('PRAGMA foreign_keys = ON;')
      opened.exec('PRAGMA cache_size = -8000;')
      opened.exec('PRAGMA temp_store = MEMORY;')
      opened.exec('PRAGMA wal_autocheckpoint = 1000;')
      opened.exec(SCHEMA_V1_SQL)
      opened.exec(`PRAGMA user_version = ${SCHEMA_USER_VERSION};`)

      // Verify all required tables exist
      const rows = opened
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>
      const present = new Set(rows.map((r) => r.name))
      for (const req of REQUIRED_TABLES) {
        if (!present.has(req)) {
          throw new Error(`Missing required schema table: ${req}`)
        }
      }

      this.db = opened
      this.state = { mode: 'ok', issue: 'none', quarantineName: null }
      return this.storageState
    } catch (err) {
      try {
        opened.close()
      } catch {
        // ignore close errors
      }
      const issue = classifyError(err)
      const qName =
        issue === 'corrupted_readonly' || issue === 'open_failed'
          ? quarantineDatabaseFiles(this.dbPath)
          : null
      return this.enterReadOnlyFallback(issue, qName)
    }
  }

  /**
   * Opens an isolated in-memory schema database in read-only mode so the UI can boot cleanly
   * and present recovery options without ever touching the original file on disk.
   */
  private enterReadOnlyFallback(issue: StorageIssue, quarantineName: string | null): StorageState {
    const mem = new DatabaseSync(':memory:')
    mem.exec('PRAGMA foreign_keys = ON;')
    mem.exec(SCHEMA_V1_SQL)
    this.db = mem
    this.state = { mode: 'read_only', issue, quarantineName }
    return this.storageState
  }

  handle(): DatabaseSync {
    if (!this.db) {
      throw new AppError('INTERNAL_ERROR', 'Database is not open')
    }
    return this.db
  }

  assertWritable(): void {
    if (this.state.mode !== 'ok') {
      throw new AppError('READ_ONLY', `Storage is in read-only recovery mode (${this.state.issue})`)
    }
    if (!this.db) {
      throw new AppError('INTERNAL_ERROR', 'Database is not open')
    }
  }

  withWriteTransaction<T>(fn: (db: DatabaseSync) => T): T {
    this.assertWritable()
    const db = this.handle()
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn(db)
      db.exec('COMMIT')
      return result
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // already rolled back
      }
      throw err
    }
  }

  snapshotTo(targetPath: string): void {
    this.assertWritable()
    const db = this.handle()
    const resolved = path.resolve(targetPath)
    if (fs.existsSync(resolved)) {
      fs.unlinkSync(resolved)
    }
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    const escaped = resolved.replace(/'/g, "''")
    db.exec(`VACUUM INTO '${escaped}'`)
  }

  closeForSwap(): void {
    this.close()
  }

  reopenAfterSwap(): StorageState {
    return this.open()
  }

  /**
   * Releases SQLite page cache and refreshes query planner statistics when the window
   * is minimized or hidden to keep background RAM usage low.
   */
  trimIdleMemory(): void {
    if (!this.db || this.state.mode !== 'ok') return
    try {
      this.db.exec('PRAGMA optimize;')
      this.db.exec('PRAGMA shrink_memory;')
    } catch {
      // Best-effort idle memory release; never disrupt runtime.
    }
  }

  close(): void {
    if (!this.db) return
    const db = this.db
    this.db = null
    try {
      if (this.state.mode === 'ok') {
        try {
          db.exec('PRAGMA optimize;')
        } catch {
          // ignore optimize errors on shutdown
        }
        try {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE);')
        } catch {
          // ignore checkpoint errors on shutdown
        }
      }
    } finally {
      try {
        db.close()
      } catch {
        // ignore double-close
      }
    }
  }
}
