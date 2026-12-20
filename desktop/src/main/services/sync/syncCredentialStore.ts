// Encrypted WebDAV & Cloud Drive folder credential/status persistence (via Electron safeStorage cipher).
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { CloudFolderConfigInput, ErrorCode, WebdavConfigInput } from '../../../shared/ipc'
import {
  MIN_PASSPHRASE_LENGTH,
  type CloudDriveProvider,
  type CloudFolderStatus,
  type WebdavStatus
} from '../../../shared/types'
import { ServiceError } from '../crypto/envelopeCrypto'
import type { CloudFolderCredentials } from './cloudFolderSync'

const CLOUD_SYNC_SUBDIR = 'CardStepSync'
const CLOUD_SYNC_FILENAME = 'cardstep-sync-v1.enc'
const WEBDAV_OBJECT_SUFFIX = `/${CLOUD_SYNC_FILENAME}`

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

interface StoredCloudFolderSection {
  provider: CloudDriveProvider
  rootPath: string
  passphraseEncB64: string | null
  lastSyncAt: string | null
  lastResult: 'never' | 'ok' | 'error'
  lastErrorCode: string | null
}

interface StoredSyncConfigFile {
  v: 1
  url: string
  username: string
  passwordEncB64: string | null
  passphraseEncB64: string | null
  lastSyncAt: string | null
  lastResult: 'never' | 'ok' | 'error'
  lastErrorCode: string | null
  cloudFolder?: StoredCloudFolderSection | null
}

const VALID_CLOUD_PROVIDERS = new Set<CloudDriveProvider>([
  'google_drive',
  'onedrive',
  'icloud_drive',
  'custom'
])

function emptyRecord(): StoredSyncConfigFile {
  return {
    v: 1,
    url: '',
    username: '',
    passwordEncB64: null,
    passphraseEncB64: null,
    lastSyncAt: null,
    lastResult: 'never',
    lastErrorCode: null,
    cloudFolder: null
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
  const withoutTrailingSlashes = trimmed.replace(/\/+$/, '')
  if (withoutTrailingSlashes.toLowerCase().endsWith(WEBDAV_OBJECT_SUFFIX)) {
    return withoutTrailingSlashes.slice(0, -WEBDAV_OBJECT_SUFFIX.length).replace(/\/+$/, '')
  }
  return withoutTrailingSlashes
}

function isStoredCloudSection(value: unknown): value is StoredCloudFolderSection {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.provider === 'string' &&
    VALID_CLOUD_PROVIDERS.has(rec.provider as CloudDriveProvider) &&
    typeof rec.rootPath === 'string' &&
    (rec.passphraseEncB64 === null || typeof rec.passphraseEncB64 === 'string') &&
    (rec.lastSyncAt === null || typeof rec.lastSyncAt === 'string') &&
    (rec.lastResult === 'never' || rec.lastResult === 'ok' || rec.lastResult === 'error') &&
    (rec.lastErrorCode === null || typeof rec.lastErrorCode === 'string')
  )
}

function isStoredRecord(value: unknown): value is StoredSyncConfigFile {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  const baseValid =
    rec.v === 1 &&
    typeof rec.url === 'string' &&
    typeof rec.username === 'string' &&
    (rec.passwordEncB64 === null || typeof rec.passwordEncB64 === 'string') &&
    (rec.passphraseEncB64 === null || typeof rec.passphraseEncB64 === 'string') &&
    (rec.lastSyncAt === null || typeof rec.lastSyncAt === 'string') &&
    (rec.lastResult === 'never' || rec.lastResult === 'ok' || rec.lastResult === 'error') &&
    (rec.lastErrorCode === null || typeof rec.lastErrorCode === 'string')
  if (!baseValid) return false
  if (rec.cloudFolder !== undefined && rec.cloudFolder !== null) {
    return isStoredCloudSection(rec.cloudFolder)
  }
  return true
}

export class SyncCredentialStore {
  private readonly filePath: string
  private readonly cipher: SecretCipher

  constructor(filePath: string, cipher: SecretCipher) {
    this.filePath = filePath
    this.cipher = cipher
  }

  private async readRecord(): Promise<StoredSyncConfigFile> {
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
      throw new ServiceError('INVALID_FILE', 'Stored sync config file is corrupted', { cause: err })
    }
    if (!isStoredRecord(parsed)) {
      throw new ServiceError('INVALID_FILE', 'Stored sync config file has an invalid format')
    }
    return parsed
  }

  private async writeRecord(record: StoredSyncConfigFile): Promise<void> {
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

  private toStatus(record: StoredSyncConfigFile): WebdavStatus {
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

  private toCloudStatus(section: StoredCloudFolderSection | null | undefined): CloudFolderStatus {
    if (!section || section.rootPath.trim().length === 0) {
      return {
        configured: false,
        provider: null,
        rootPath: '',
        syncFilePath: '',
        hasPassphrase: false,
        remoteExists: false,
        lastSyncAt: null,
        lastResult: 'never',
        lastErrorCode: null,
        secureStorageAvailable: this.cipher.isAvailable()
      }
    }

    const normalizedRoot = resolve(section.rootPath)
    const isAlreadySyncDir =
      basename(normalizedRoot).toLowerCase() === CLOUD_SYNC_SUBDIR.toLowerCase()
    const syncDirPath = isAlreadySyncDir ? normalizedRoot : join(normalizedRoot, CLOUD_SYNC_SUBDIR)
    const syncFilePath = join(syncDirPath, CLOUD_SYNC_FILENAME)
    const hasPassphrase = section.passphraseEncB64 !== null && section.passphraseEncB64.length > 0
    return {
      configured: Boolean(section.rootPath.length > 0 && hasPassphrase),
      provider: section.provider,
      rootPath: normalizedRoot,
      syncFilePath,
      hasPassphrase,
      remoteExists: existsSync(syncFilePath),
      lastSyncAt: section.lastSyncAt,
      lastResult: section.lastResult,
      lastErrorCode: section.lastErrorCode,
      secureStorageAvailable: this.cipher.isAvailable()
    }
  }

  // -------------------------------------------------------------------------
  // WebDAV credentials
  // -------------------------------------------------------------------------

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
    if (settingPassphrase && input.passphrase!.length < MIN_PASSPHRASE_LENGTH) {
      throw new ServiceError(
        'VALIDATION_ERROR',
        `Sync passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`
      )
    }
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

    const next: StoredSyncConfigFile = {
      ...existing,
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
    const next: StoredSyncConfigFile = {
      ...record,
      lastSyncAt: outcome.ok ? outcome.syncedAt : (outcome.syncedAt ?? record.lastSyncAt),
      lastResult: outcome.ok ? 'ok' : 'error',
      lastErrorCode: outcome.ok ? null : outcome.errorCode
    }
    await this.writeRecord(next)
    return this.toStatus(next)
  }

  async clear(): Promise<WebdavStatus> {
    const existing = await this.readRecord()
    if (existing.cloudFolder) {
      const next: StoredSyncConfigFile = {
        ...emptyRecord(),
        cloudFolder: existing.cloudFolder
      }
      await this.writeRecord(next)
      return this.toStatus(next)
    }
    await rm(this.filePath, { force: true }).catch(() => undefined)
    return this.toStatus(emptyRecord())
  }

  // -------------------------------------------------------------------------
  // Cloud Drive Folder credentials
  // -------------------------------------------------------------------------

  async getCloudFolderStatus(): Promise<CloudFolderStatus> {
    const record = await this.readRecord()
    return this.toCloudStatus(record.cloudFolder)
  }

  async saveCloudFolderConfig(input: CloudFolderConfigInput): Promise<CloudFolderStatus> {
    if (!VALID_CLOUD_PROVIDERS.has(input.provider)) {
      throw new ServiceError('VALIDATION_ERROR', 'Invalid cloud folder provider')
    }
    const rawRoot = input.rootPath.trim()
    if (!rawRoot) {
      throw new ServiceError('VALIDATION_ERROR', 'Cloud sync folder path is required')
    }
    const rootPath = resolve(rawRoot)

    const existing = await this.readRecord()
    const prevCloud = existing.cloudFolder ?? null

    const settingPassphrase = input.passphrase !== undefined && input.passphrase.length > 0
    if (settingPassphrase && input.passphrase!.length < MIN_PASSPHRASE_LENGTH) {
      throw new ServiceError(
        'VALIDATION_ERROR',
        `Sync passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`
      )
    }
    if (settingPassphrase && !this.cipher.isAvailable()) {
      throw new ServiceError(
        'SECURE_STORAGE_UNAVAILABLE',
        'OS secure storage is unavailable; refusing to persist cloud sync passphrase'
      )
    }

    let passphraseEncB64 = prevCloud?.passphraseEncB64 ?? null
    if (input.passphrase !== undefined) {
      passphraseEncB64 =
        input.passphrase.length > 0 ? this.cipher.encrypt(input.passphrase).toString('base64') : null
    }

    const nextCloud: StoredCloudFolderSection = {
      provider: input.provider,
      rootPath,
      passphraseEncB64,
      lastSyncAt: prevCloud?.lastSyncAt ?? null,
      lastResult: prevCloud?.lastResult ?? 'never',
      lastErrorCode: prevCloud?.lastErrorCode ?? null
    }

    const next: StoredSyncConfigFile = {
      ...existing,
      v: 1,
      cloudFolder: nextCloud
    }
    await this.writeRecord(next)
    return this.toCloudStatus(nextCloud)
  }

  async loadCloudFolderCredentials(): Promise<CloudFolderCredentials | null> {
    const record = await this.readRecord()
    const section = record.cloudFolder
    if (!section || !section.rootPath || !section.passphraseEncB64) return null

    if (!this.cipher.isAvailable()) {
      throw new ServiceError(
        'SECURE_STORAGE_UNAVAILABLE',
        'OS secure storage is unavailable; cannot decrypt stored cloud sync passphrase'
      )
    }
    try {
      const passphrase = this.cipher.decrypt(Buffer.from(section.passphraseEncB64, 'base64'))
      return {
        provider: section.provider,
        rootPath: section.rootPath,
        passphrase
      }
    } catch (err) {
      throw new ServiceError(
        'SECURE_STORAGE_UNAVAILABLE',
        'Failed to decrypt stored cloud sync passphrase',
        { cause: err }
      )
    }
  }

  async recordCloudFolderOutcome(outcome: SyncOutcome): Promise<CloudFolderStatus> {
    const record = await this.readRecord()
    if (!record.cloudFolder) {
      return this.toCloudStatus(null)
    }
    const nextCloud: StoredCloudFolderSection = {
      ...record.cloudFolder,
      lastSyncAt: outcome.ok ? outcome.syncedAt : (outcome.syncedAt ?? record.cloudFolder.lastSyncAt),
      lastResult: outcome.ok ? 'ok' : 'error',
      lastErrorCode: outcome.ok ? null : outcome.errorCode
    }
    await this.writeRecord({ ...record, cloudFolder: nextCloud })
    return this.toCloudStatus(nextCloud)
  }

  async clearCloudFolder(): Promise<CloudFolderStatus> {
    const existing = await this.readRecord()
    const hasWebdav = Boolean(existing.url || existing.passphraseEncB64 || existing.passwordEncB64)
    if (hasWebdav) {
      await this.writeRecord({ ...existing, cloudFolder: null })
    } else {
      await rm(this.filePath, { force: true }).catch(() => undefined)
    }
    return this.toCloudStatus(null)
  }
}
