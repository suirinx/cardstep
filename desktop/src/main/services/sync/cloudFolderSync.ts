// Google Drive / OneDrive / iCloud Drive / custom local folder encrypted CSSYNC01 overwrite sync.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { validateEnvelope } from '../../../shared/engine/syncMergeEngine'
import {
  MIN_PASSPHRASE_LENGTH,
  type CardStepSyncEnvelopeV1,
  type CloudDriveProvider,
  type DetectedCloudFolder,
  type SyncOverwriteDirection,
  type SyncOverwritePreview,
  type SyncReport
} from '../../../shared/types'
import { decryptSyncJson, encryptSyncJson, isServiceError, ServiceError } from '../crypto/envelopeCrypto'
import type { PreOverwriteBackupFn, SyncDataPort } from '../ports'
import { countEnvelope, type SyncOverwriteTokenStore } from './overwriteGuard'

export const CLOUD_SYNC_SUBDIR = 'CardStepSync'
export const CLOUD_SYNC_FILENAME = 'cardstep-sync-v1.enc'

export interface CloudFolderCredentials {
  provider: CloudDriveProvider
  rootPath: string
  passphrase: string
}

export interface DetectCloudFoldersOptions {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDir?: string
  existsSync?: (target: string) => boolean
  isDirectory?: (target: string) => boolean
  readdirSync?: (target: string) => string[]
}

export interface CloudFolderSyncOptions {
  now?: () => Date
}

function getPathApi(platform: NodeJS.Platform): typeof path.win32 | typeof path.posix {
  return platform === 'win32' ? path.win32 : path.posix
}

function defaultIsDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory()
  } catch {
    return false
  }
}

function defaultReaddir(target: string): string[] {
  try {
    return fs.readdirSync(target)
  } catch {
    return []
  }
}

export function resolveCloudSyncPaths(
  rootPath: string,
  platform: NodeJS.Platform = process.platform
): { rootPath: string; syncDirPath: string; syncFilePath: string } {
  const trimmed = rootPath.trim()
  if (!trimmed) {
    throw new ServiceError('VALIDATION_ERROR', 'Cloud sync folder path is required')
  }
  const p = getPathApi(platform)
  const normalizedRoot = p.resolve(trimmed)
  const isAlreadySyncDir = p.basename(normalizedRoot).toLowerCase() === CLOUD_SYNC_SUBDIR.toLowerCase()
  const syncDirPath = isAlreadySyncDir ? normalizedRoot : p.join(normalizedRoot, CLOUD_SYNC_SUBDIR)
  const syncFilePath = p.join(syncDirPath, CLOUD_SYNC_FILENAME)
  return { rootPath: normalizedRoot, syncDirPath, syncFilePath }
}

function normalizeDedupKey(target: string, platform: NodeJS.Platform): string {
  const p = getPathApi(platform)
  const norm = p.normalize(target).replace(/[\\/]+$/, '')
  return platform === 'win32' ? norm.toLowerCase() : norm
}

function providerDisplayLabel(provider: CloudDriveProvider): string {
  switch (provider) {
    case 'google_drive':
      return 'Google Drive'
    case 'onedrive':
      return 'OneDrive'
    case 'icloud_drive':
      return 'iCloud Drive'
    default:
      return 'Custom Folder'
  }
}

/**
 * Probes standard Windows & macOS sync client paths for Google Drive, OneDrive, and iCloud Drive.
 * All filesystem probes are injectable for deterministic unit testing across platforms.
 */
export function detectCloudSyncFolders(opts?: DetectCloudFoldersOptions): DetectedCloudFolder[] {
  const platform = opts?.platform ?? process.platform
  const env = opts?.env ?? process.env
  const p = getPathApi(platform)
  const homeDir =
    opts?.homeDir ??
    (platform === 'win32' ? (env.USERPROFILE || os.homedir()) : (env.HOME || os.homedir()))
  const checkExists = opts?.existsSync ?? fs.existsSync
  const checkDir = opts?.isDirectory ?? defaultIsDirectory
  const listDir = opts?.readdirSync ?? defaultReaddir

  const candidates: Array<{
    provider: Exclude<CloudDriveProvider, 'custom'>
    label: string
    rootPath: string
  }> = []

  if (platform === 'win32') {
    const userProfile = env.USERPROFILE || homeDir

    // Google Drive on Windows
    candidates.push({ provider: 'google_drive', label: 'Google Drive', rootPath: 'G:\\My Drive' })
    if (userProfile) {
      candidates.push({
        provider: 'google_drive',
        label: 'Google Drive',
        rootPath: p.join(userProfile, 'Google Drive', 'My Drive')
      })
      candidates.push({
        provider: 'google_drive',
        label: 'Google Drive',
        rootPath: p.join(userProfile, 'Google Drive')
      })
    }

    // OneDrive on Windows
    if (env.OneDrive) {
      candidates.push({ provider: 'onedrive', label: 'OneDrive', rootPath: env.OneDrive })
    }
    if (env.OneDriveConsumer) {
      candidates.push({
        provider: 'onedrive',
        label: 'OneDrive (Personal)',
        rootPath: env.OneDriveConsumer
      })
    }
    if (env.OneDriveCommercial) {
      candidates.push({
        provider: 'onedrive',
        label: 'OneDrive (Work)',
        rootPath: env.OneDriveCommercial
      })
    }
    if (userProfile) {
      candidates.push({
        provider: 'onedrive',
        label: 'OneDrive',
        rootPath: p.join(userProfile, 'OneDrive')
      })
    }

    // iCloud Drive on Windows
    if (userProfile) {
      candidates.push({
        provider: 'icloud_drive',
        label: 'iCloud Drive',
        rootPath: p.join(userProfile, 'iCloudDrive', 'iCloud~com~apple~CloudDocs')
      })
      candidates.push({
        provider: 'icloud_drive',
        label: 'iCloud Drive',
        rootPath: p.join(userProfile, 'iCloudDrive')
      })
    }
  } else if (platform === 'darwin') {
    const cloudStorage = p.join(homeDir, 'Library', 'CloudStorage')
    const cloudEntries = checkDir(cloudStorage) ? listDir(cloudStorage).sort() : []

    // Google Drive on macOS: ~/Library/CloudStorage/GoogleDrive-*/My Drive and ~/Google Drive
    for (const entry of cloudEntries) {
      if (entry.startsWith('GoogleDrive-')) {
        candidates.push({
          provider: 'google_drive',
          label: 'Google Drive',
          rootPath: p.join(cloudStorage, entry, 'My Drive')
        })
      }
    }
    candidates.push({
      provider: 'google_drive',
      label: 'Google Drive',
      rootPath: p.join(homeDir, 'Google Drive')
    })

    // OneDrive on macOS: ~/Library/CloudStorage/OneDrive-*
    for (const entry of cloudEntries) {
      if (entry.startsWith('OneDrive-')) {
        const suffix = entry.slice('OneDrive-'.length).trim()
        candidates.push({
          provider: 'onedrive',
          label: suffix ? `OneDrive (${suffix})` : 'OneDrive',
          rootPath: p.join(cloudStorage, entry)
        })
      }
    }
    candidates.push({
      provider: 'onedrive',
      label: 'OneDrive',
      rootPath: p.join(homeDir, 'OneDrive')
    })

    // iCloud Drive on macOS: ~/Library/Mobile Documents/com~apple~CloudDocs
    candidates.push({
      provider: 'icloud_drive',
      label: 'iCloud Drive',
      rootPath: p.join(homeDir, 'Library', 'Mobile Documents', 'com~apple~CloudDocs')
    })
  }

  const seen = new Set<string>()
  const detected: DetectedCloudFolder[] = []

  for (const candidate of candidates) {
    if (!candidate.rootPath || !candidate.rootPath.trim()) continue
    const dedup = normalizeDedupKey(candidate.rootPath, platform)
    if (seen.has(dedup)) continue
    if (!checkDir(candidate.rootPath)) continue
    seen.add(dedup)

    const syncDirPath = p.join(candidate.rootPath, CLOUD_SYNC_SUBDIR)
    const syncFilePath = p.join(syncDirPath, CLOUD_SYNC_FILENAME)
    detected.push({
      provider: candidate.provider,
      label: candidate.label,
      rootPath: candidate.rootPath,
      syncDirPath,
      syncFilePath,
      remoteExists: checkExists(syncFilePath)
    })
  }

  return detected
}

async function readAndValidateCloudEnvelope(
  syncFilePath: string,
  passphrase: string
): Promise<CardStepSyncEnvelopeV1> {
  let bytes: Buffer
  try {
    bytes = fs.readFileSync(syncFilePath)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ENOENT') {
      throw new ServiceError('NOT_FOUND', 'Cloud sync file does not exist')
    }
    throw new ServiceError('INVALID_FILE', 'Unable to read cloud sync file', { cause: err })
  }

  const raw = await decryptSyncJson(bytes, passphrase)
  try {
    return validateEnvelope(raw)
  } catch (err) {
    if (isServiceError(err)) throw err
    throw new ServiceError(
      'INVALID_FILE',
      err instanceof Error ? err.message : 'Cloud sync envelope is invalid',
      { cause: err }
    )
  }
}

/**
 * Step 1 of two-step Cloud Drive direct overwrite sync:
 * Inspects local & remote counts and issues a one-time `previewToken`.
 */
export async function previewCloudFolderOverwrite(
  port: SyncDataPort,
  creds: CloudFolderCredentials,
  direction: SyncOverwriteDirection,
  tokenStore: SyncOverwriteTokenStore
): Promise<SyncOverwritePreview> {
  if (typeof creds.passphrase !== 'string' || creds.passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new ServiceError(
      'VALIDATION_ERROR',
      `Sync passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`
    )
  }
  const { rootPath, syncFilePath } = resolveCloudSyncPaths(creds.rootPath)
  if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) {
    throw new ServiceError('NOT_FOUND', 'Configured cloud sync folder does not exist')
  }

  const localCounts = countEnvelope(port.exportEnvelope())
  const remoteExists = fs.existsSync(syncFilePath)
  let remoteExportedAt: string | null = null
  let remoteCounts: ReturnType<typeof countEnvelope> | null = null

  if (remoteExists) {
    try {
      const remoteEnv = await readAndValidateCloudEnvelope(syncFilePath, creds.passphrase)
      remoteExportedAt = remoteEnv.exportedAt
      remoteCounts = countEnvelope(remoteEnv)
    } catch (err) {
      // On pull_overwrite we MUST fail immediately (cannot decrypt/validate remote).
      // On push_overwrite we allow overwriting an unreadable/old-passphrase remote archive after confirmation.
      if (direction === 'pull_overwrite') {
        throw err
      }
    }
  }

  const previewToken = tokenStore.issue({
    transport: 'cloud_folder',
    direction,
    targetKey: syncFilePath
  })

  return {
    direction,
    transport: 'cloud_folder',
    targetLabel: `${providerDisplayLabel(creds.provider)} (${path.basename(rootPath) || rootPath})`,
    localCounts,
    remoteExists,
    remoteExportedAt,
    remoteCounts,
    previewToken,
    requiresConfirmation: true
  }
}

/**
 * Step 2 of two-step Cloud Drive direct overwrite sync:
 * Fail-closed unless `confirmedOverwrite === true` and `previewToken` matches a live one-time preview.
 * - `push_overwrite`: encrypts local envelope as CSSYNC01, writes temp sibling in same directory, and atomically `renameSync`s.
 * - `pull_overwrite`: reads, decrypts, validates CSSYNC01, takes automatic pre-overwrite backup, and runs `replaceAllFromEnvelope`.
 */
export async function executeCloudFolderOverwrite(
  port: SyncDataPort,
  creds: CloudFolderCredentials,
  params: {
    direction: SyncOverwriteDirection
    previewToken: string
    confirmedOverwrite: boolean
  },
  tokenStore: SyncOverwriteTokenStore,
  createBackup: PreOverwriteBackupFn,
  opts?: CloudFolderSyncOptions
): Promise<SyncReport> {
  if (typeof creds.passphrase !== 'string' || creds.passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new ServiceError(
      'VALIDATION_ERROR',
      `Sync passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`
    )
  }
  const { rootPath, syncDirPath, syncFilePath } = resolveCloudSyncPaths(creds.rootPath)
  const now = opts?.now ?? (() => new Date())

  // Fail-closed confirmation & one-time preview token verification BEFORE touching disk or DB.
  tokenStore.consume({
    transport: 'cloud_folder',
    direction: params.direction,
    targetKey: syncFilePath,
    previewToken: params.previewToken,
    confirmedOverwrite: params.confirmedOverwrite
  })

  if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) {
    throw new ServiceError('NOT_FOUND', 'Configured cloud sync folder does not exist')
  }

  if (params.direction === 'push_overwrite') {
    const localEnv = port.exportEnvelope()
    const encrypted = await encryptSyncJson(localEnv, creds.passphrase)

    fs.mkdirSync(syncDirPath, { recursive: true })
    const tmpPath = path.join(syncDirPath, `.${CLOUD_SYNC_FILENAME}.${randomUUID()}.tmp`)
    try {
      fs.writeFileSync(tmpPath, encrypted, { mode: 0o600 })
      fs.renameSync(tmpPath, syncFilePath)
    } catch (err) {
      try {
        fs.rmSync(tmpPath, { force: true })
      } catch {
        // best-effort temp cleanup
      }
      throw new ServiceError('INTERNAL_ERROR', 'Failed to atomically write cloud sync file', {
        cause: err
      })
    }

    return {
      pulled: false,
      pushed: true,
      direction: 'push_overwrite',
      cards: localEnv.cards.length,
      statements: localEnv.statements.length,
      transactions: localEnv.transactions.length,
      installments: localEnv.installments.length,
      backupFileName: null,
      finishedAt: now().toISOString()
    }
  }

  // pull_overwrite
  const remoteEnv = await readAndValidateCloudEnvelope(syncFilePath, creds.passphrase)
  const backup = createBackup()
  port.replaceAllFromEnvelope(remoteEnv)

  return {
    pulled: true,
    pushed: false,
    direction: 'pull_overwrite',
    cards: remoteEnv.cards.length,
    statements: remoteEnv.statements.length,
    transactions: remoteEnv.transactions.length,
    installments: remoteEnv.installments.length,
    backupFileName: backup.fileName,
    finishedAt: now().toISOString()
  }
}
