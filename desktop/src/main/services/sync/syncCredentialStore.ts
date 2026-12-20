// Encrypted WebDAV credential & status persistence (uses injected Electron safeStorage cipher).
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { ErrorCode, WebdavConfigInput } from '../../../shared/ipc'
import type { WebdavStatus } from '../../../shared/types'
import { ServiceError } from '../crypto/envelopeCrypto'

export interface SecretCipher {
  isAvailable(): boolean
  encrypt(plaintext: string): Buffer
  decrypt(ciphertext: Buffer): string
}

export interface WebdavCredentials {
  url: string
  username: string
  password: string
  passphrase: string
}

export type SyncOutcome =
  | { ok: true; syncedAt: string }
  | { ok: false; errorCode: ErrorCode; syncedAt?: string }

interface StoredWebdavFile {
  v: 1
  url: string
  username: string
  passwordEncB64: string | null
  passphraseEncB64: string | null
  lastSyncAt: string | null
  lastResult: 'never' | 'ok' | 'error'
  lastErrorCode: string | null
}

function emptyRecord(): StoredWebdavFile {
  return {
    v: 1,
    url: '',
    username: '',
    passwordEncB64: null,
    passphraseEncB64: null,
    lastSyncAt: null,
    lastResult: 'never',
    lastErrorCode: null
  }
}

export function validateWebdavUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) {
    throw new ServiceError('VALIDATION_ERROR', 'WebDAV URL is required')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new ServiceError('VALIDATION_ERROR', 'WebDAV URL is not valid')
  }
  if (parsed.protocol !== 'https:') {
    throw new ServiceError('HTTPS_REQUIRED', 'WebDAV sync requires an HTTPS URL')
  }
  if (parsed.username || parsed.password) {
    throw new ServiceError('VALIDATION_ERROR', 'Do not embed credentials in the WebDAV URL')
  }
  return trimmed.replace(/\/+$/, '')
}

function isStoredRecord(value: unknown): value is StoredWebdavFile {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return (
    rec.v === 1 &&
    typeof rec.url === 'string' &&
    typeof rec.username === 'string' &&
    (rec.passwordEncB64 === null || typeof rec.passwordEncB64 === 'string') &&
    (rec.passphraseEncB64 === null || typeof rec.passphraseEncB64 === 'string') &&
    (rec.lastSyncAt === null || typeof rec.lastSyncAt === 'string') &&
    (rec.lastResult === 'never' || rec.lastResult === 'ok' || rec.lastResult === 'error') &&
    (rec.lastErrorCode === null || typeof rec.lastErrorCode === 'string')
  )
}

export class SyncCredentialStore {
  private readonly filePath: string
  private readonly cipher: SecretCipher

  constructor(filePath: string, cipher: SecretCipher) {
    this.filePath = filePath
    this.cipher = cipher
  }

  private async readRecord(): Promise<StoredWebdavFile> {
    let text: string
    try {
      text = await readFile(this.filePath, 'utf8')
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code === 'ENOENT') return emptyRecord()
      throw err
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (err) {
      throw new ServiceError('INVALID_FILE', 'Stored WebDAV config file is corrupted', { cause: err })
    }
    if (!isStoredRecord(parsed)) {
      throw new ServiceError('INVALID_FILE', 'Stored WebDAV config file has an invalid format')
    }
    return parsed
  }

  private async writeRecord(record: StoredWebdavFile): Promise<void> {
    const dir = dirname(this.filePath)
    await mkdir(dir, { recursive: true })
    const tmp = join(dir, `.${basename(this.filePath)}.${randomUUID()}.tmp`)
    try {
      await writeFile(tmp, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 })
      await rename(tmp, this.filePath)
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined)
      throw err
    }
  }

  private toStatus(record: StoredWebdavFile): WebdavStatus {
    const hasPassword = record.passwordEncB64 !== null && record.passwordEncB64.length > 0
    const hasPassphrase = record.passphraseEncB64 !== null && record.passphraseEncB64.length > 0
    const configured = Boolean(
      record.url.length > 0 && hasPassphrase && (record.username.length === 0 || hasPassword)
    )
    return {
      configured,
      url: record.url,
      username: record.username,
      hasPassword,
      hasPassphrase,
      lastSyncAt: record.lastSyncAt,
      lastResult: record.lastResult,
      lastErrorCode: record.lastErrorCode,
      secureStorageAvailable: this.cipher.isAvailable()
    }
  }

  async getStatus(): Promise<WebdavStatus> {
    const record = await this.readRecord()
    return this.toStatus(record)
  }

  async saveConfig(input: WebdavConfigInput): Promise<WebdavStatus> {
    const url = validateWebdavUrl(input.url)
    const username = input.username.trim()
    const existing = await this.readRecord()

    const settingPassword = input.password !== undefined && input.password.length > 0
    const settingPassphrase = input.passphrase !== undefined && input.passphrase.length > 0
    if ((settingPassword || settingPassphrase) && !this.cipher.isAvailable()) {
      throw new ServiceError(
        'SECURE_STORAGE_UNAVAILABLE',
        'OS secure storage is unavailable; refusing to persist WebDAV secrets'
      )
    }

    let passwordEncB64 = existing.passwordEncB64
    if (input.password !== undefined) {
      passwordEncB64 =
        input.password.length > 0 ? this.cipher.encrypt(input.password).toString('base64') : null
    }

    let passphraseEncB64 = existing.passphraseEncB64
    if (input.passphrase !== undefined) {
      passphraseEncB64 =
        input.passphrase.length > 0 ? this.cipher.encrypt(input.passphrase).toString('base64') : null
    }

    const next: StoredWebdavFile = {
      v: 1,
      url,
      username,
      passwordEncB64,
      passphraseEncB64,
      lastSyncAt: existing.lastSyncAt,
      lastResult: existing.lastResult,
      lastErrorCode: existing.lastErrorCode
    }
    await this.writeRecord(next)
    return this.toStatus(next)
  }

  async loadCredentials(): Promise<WebdavCredentials | null> {
    const record = await this.readRecord()
    if (!record.url || !record.passphraseEncB64) return null
    if (record.username && !record.passwordEncB64) return null

    if (!this.cipher.isAvailable()) {
      throw new ServiceError(
        'SECURE_STORAGE_UNAVAILABLE',
        'OS secure storage is unavailable; cannot decrypt stored WebDAV secrets'
      )
    }
    try {
      const password = record.passwordEncB64
        ? this.cipher.decrypt(Buffer.from(record.passwordEncB64, 'base64'))
        : ''
      const passphrase = this.cipher.decrypt(Buffer.from(record.passphraseEncB64, 'base64'))
      return { url: record.url, username: record.username, password, passphrase }
    } catch (err) {
      throw new ServiceError('SECURE_STORAGE_UNAVAILABLE', 'Failed to decrypt stored WebDAV secrets', {
        cause: err
      })
    }
  }

  async recordSyncOutcome(outcome: SyncOutcome): Promise<WebdavStatus> {
    const record = await this.readRecord()
    const next: StoredWebdavFile = {
      ...record,
      lastSyncAt: outcome.ok ? outcome.syncedAt : (outcome.syncedAt ?? record.lastSyncAt),
      lastResult: outcome.ok ? 'ok' : 'error',
      lastErrorCode: outcome.ok ? null : outcome.errorCode
    }
    await this.writeRecord(next)
    return this.toStatus(next)
  }

  async clear(): Promise<WebdavStatus> {
    await rm(this.filePath, { force: true }).catch(() => undefined)
    return this.toStatus(emptyRecord())
  }
}
