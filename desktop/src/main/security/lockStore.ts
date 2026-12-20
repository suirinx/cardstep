// Salted scrypt (N=16384) PIN lock store with exponential backoff after 5 failures.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { LockState } from '../../shared/types'
import { AppError } from '../db/sqliteEngine'

const SCRYPT_N = 16384
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEYLEN = 32
const SCRYPT_MAXMEM = 64 * 1024 * 1024
const BACKOFF_THRESHOLD = 5
const BASE_LOCKOUT_MS = 30_000
const MAX_LOCKOUT_MS = 15 * 60 * 1000
const PIN_RE = /^\d{4,8}$/

interface PersistedLockConfig {
  v: 1
  pinEnabled: boolean
  saltB64: string
  hashB64: string
  failedAttempts: number
  lockoutUntil: number
}

function hashPin(pin: string, salt: Buffer): Buffer {
  return crypto.scryptSync(Buffer.from(pin, 'utf8'), salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM
  })
}

export function computeLockoutDurationMs(failedAttempts: number): number {
  if (failedAttempts < BACKOFF_THRESHOLD) return 0
  const exp = Math.min(10, failedAttempts - BACKOFF_THRESHOLD)
  return Math.min(MAX_LOCKOUT_MS, BASE_LOCKOUT_MS * 2 ** exp)
}

export function resolveLockConfigPath(userDataDir: string): string {
  return path.join(userDataDir, 'lock-config.json')
}

export class DeviceLockStore {
  private readonly filePath: string
  private readonly nowFn: () => number
  private config: PersistedLockConfig | null = null
  private locked = false

  constructor(filePath: string, nowFn: () => number = () => Date.now()) {
    this.filePath = path.resolve(filePath)
    this.nowFn = nowFn
    this.load()
  }

  private load(): void {
    if (!fs.existsSync(this.filePath)) {
      this.config = null
      this.locked = false
      return
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<PersistedLockConfig>
      if (
        raw.v === 1 &&
        raw.pinEnabled === true &&
        typeof raw.saltB64 === 'string' &&
        typeof raw.hashB64 === 'string'
      ) {
        this.config = {
          v: 1,
          pinEnabled: true,
          saltB64: raw.saltB64,
          hashB64: raw.hashB64,
          failedAttempts:
            typeof raw.failedAttempts === 'number' && raw.failedAttempts >= 0
              ? Math.trunc(raw.failedAttempts)
              : 0,
          lockoutUntil:
            typeof raw.lockoutUntil === 'number' && raw.lockoutUntil >= 0
              ? Math.trunc(raw.lockoutUntil)
              : 0
        }
        // Fail closed on cold start when a PIN is configured
        this.locked = true
      } else {
        this.config = null
        this.locked = false
      }
    } catch {
      // Corrupt lock config: fail safe to unlocked only if unreadable? No — keep locked if file exists with bytes!
      const stat = fs.statSync(this.filePath)
      if (stat.size > 0) {
        this.config = {
          v: 1,
          pinEnabled: true,
          saltB64: '',
          hashB64: '',
          failedAttempts: 0,
          lockoutUntil: 0
        }
        this.locked = true
      }
    }
  }

  private persist(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true })
    if (!this.config) {
      if (fs.existsSync(this.filePath)) {
        fs.unlinkSync(this.filePath)
      }
      return
    }
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.config, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600
    })
    fs.renameSync(tmp, this.filePath)
  }

  getState(): LockState {
    if (!this.config || !this.config.pinEnabled) {
      return { pinEnabled: false, locked: false, failedAttempts: 0, lockoutUntil: 0 }
    }
    const now = this.nowFn()
    return {
      pinEnabled: true,
      locked: this.locked,
      failedAttempts: this.config.failedAttempts,
      lockoutUntil: this.config.lockoutUntil > now ? this.config.lockoutUntil : 0
    }
  }

  get isLocked(): boolean {
    return Boolean(this.config?.pinEnabled && this.locked)
  }

  private assertValidPinFormat(pin: string): void {
    if (!PIN_RE.test(pin)) {
      throw new AppError('VALIDATION_ERROR', 'PIN must be 4 to 8 digits')
    }
  }

  private verifyPinInternal(pin: string): boolean {
    if (!this.config || !this.config.saltB64 || !this.config.hashB64) return false
    const salt = Buffer.from(this.config.saltB64, 'base64')
    const expected = Buffer.from(this.config.hashB64, 'base64')
    if (salt.length !== 16 || expected.length !== SCRYPT_KEYLEN) return false
    const actual = hashPin(pin, salt)
    return crypto.timingSafeEqual(actual, expected)
  }

  setupPin(pin: string): LockState {
    if (this.config?.pinEnabled) {
      throw new AppError('VALIDATION_ERROR', 'PIN is already configured; use changePin')
    }
    this.assertValidPinFormat(pin)
    const salt = crypto.randomBytes(16)
    const hash = hashPin(pin, salt)
    this.config = {
      v: 1,
      pinEnabled: true,
      saltB64: salt.toString('base64'),
      hashB64: hash.toString('base64'),
      failedAttempts: 0,
      lockoutUntil: 0
    }
    this.locked = false
    this.persist()
    return this.getState()
  }

  unlock(pin: string): LockState {
    if (!this.config?.pinEnabled) {
      return this.getState()
    }
    const now = this.nowFn()
    if (this.config.lockoutUntil > now) {
      throw new AppError('PIN_LOCKOUT', 'Too many failed attempts; please wait before retrying')
    }

    if (this.verifyPinInternal(pin)) {
      this.config.failedAttempts = 0
      this.config.lockoutUntil = 0
      this.locked = false
      this.persist()
      return this.getState()
    }

    this.config.failedAttempts += 1
    const lockoutMs = computeLockoutDurationMs(this.config.failedAttempts)
    this.config.lockoutUntil = lockoutMs > 0 ? now + lockoutMs : 0
    this.persist()

    if (lockoutMs > 0) {
      throw new AppError('PIN_LOCKOUT', 'Too many failed attempts; temporary lockout active')
    }
    throw new AppError('PIN_INVALID', 'Incorrect PIN')
  }

  changePin(currentPin: string, nextPin: string): LockState {
    if (!this.config?.pinEnabled) {
      throw new AppError('VALIDATION_ERROR', 'PIN is not enabled')
    }
    if (this.isLocked) {
      throw new AppError('LOCKED', 'Unlock the application before changing PIN')
    }
    this.assertValidPinFormat(nextPin)
    const now = this.nowFn()
    if (this.config.lockoutUntil > now) {
      throw new AppError('PIN_LOCKOUT', 'Too many failed attempts; please wait before retrying')
    }
    if (!this.verifyPinInternal(currentPin)) {
      this.config.failedAttempts += 1
      const lockoutMs = computeLockoutDurationMs(this.config.failedAttempts)
      this.config.lockoutUntil = lockoutMs > 0 ? now + lockoutMs : 0
      this.persist()
      throw new AppError(lockoutMs > 0 ? 'PIN_LOCKOUT' : 'PIN_INVALID', 'Incorrect current PIN')
    }
    const salt = crypto.randomBytes(16)
    const hash = hashPin(nextPin, salt)
    this.config = {
      v: 1,
      pinEnabled: true,
      saltB64: salt.toString('base64'),
      hashB64: hash.toString('base64'),
      failedAttempts: 0,
      lockoutUntil: 0
    }
    this.persist()
    return this.getState()
  }

  disablePin(pin: string): LockState {
    if (!this.config?.pinEnabled) {
      return this.getState()
    }
    if (this.isLocked) {
      throw new AppError('LOCKED', 'Unlock the application before disabling PIN')
    }
    const now = this.nowFn()
    if (this.config.lockoutUntil > now) {
      throw new AppError('PIN_LOCKOUT', 'Too many failed attempts; please wait before retrying')
    }
    if (!this.verifyPinInternal(pin)) {
      this.config.failedAttempts += 1
      const lockoutMs = computeLockoutDurationMs(this.config.failedAttempts)
      this.config.lockoutUntil = lockoutMs > 0 ? now + lockoutMs : 0
      this.persist()
      throw new AppError(lockoutMs > 0 ? 'PIN_LOCKOUT' : 'PIN_INVALID', 'Incorrect PIN')
    }
    this.config = null
    this.locked = false
    this.persist()
    return this.getState()
  }

  lockNow(): LockState {
    if (this.config?.pinEnabled) {
      this.locked = true
    }
    return this.getState()
  }
}
