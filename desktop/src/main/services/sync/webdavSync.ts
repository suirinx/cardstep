// Encrypted WebDAV direct overwrite sync client (docs/CARDSTEP_V1_CONTRACT.md §5).
// Uses two-step Preview + Confirmed Overwrite with version/ETag binding and automatic pre-overwrite backup on pull.
import { createHash } from 'node:crypto'
import { validateEnvelope } from '../../../shared/engine/syncMergeEngine'
import {
  MIN_PASSPHRASE_LENGTH,
  type CardStepSyncEnvelopeV1,
  type SyncOverwriteDirection,
  type SyncOverwritePreview,
  type SyncReport
} from '../../../shared/types'
import { decryptSyncJson, encryptSyncJson, isServiceError, ServiceError } from '../crypto/envelopeCrypto'
import type { PreOverwriteBackupFn, SyncDataPort } from '../ports'
import {
  countEnvelope,
  type RemoteVersionBinding,
  type SyncOverwriteTokenStore
} from './overwriteGuard'
import { validateWebdavUrl, type WebdavCredentials } from './syncCredentialStore'

export const WEBDAV_SYNC_OBJECT = 'cardstep-sync-v1.enc'
const DEFAULT_MAX_RETRIES = 3
const DEFAULT_BACKOFF_MS = 400
const DEFAULT_TIMEOUT_MS = 30_000

export type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface WebdavSyncOptions {
  fetch?: FetchFn
  sleep?: (ms: number) => Promise<void>
  now?: () => Date
  maxRetries?: number
  baseBackoffMs?: number
  timeoutMs?: number
}

export interface WebdavTestResult {
  reachable: boolean
  remoteExists: boolean
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function resolveOptions(opts?: WebdavSyncOptions) {
  return {
    fetch: opts?.fetch ?? globalThis.fetch,
    sleep: opts?.sleep ?? defaultSleep,
    now: opts?.now ?? (() => new Date()),
    maxRetries: opts?.maxRetries ?? DEFAULT_MAX_RETRIES,
    baseBackoffMs: opts?.baseBackoffMs ?? DEFAULT_BACKOFF_MS,
    timeoutMs: opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function buildAuthHeaders(creds: Pick<WebdavCredentials, 'username' | 'password'>): Record<string, string> {
  if (!creds.username && !creds.password) return {}
  const token = Buffer.from(`${creds.username}:${creds.password}`, 'utf8').toString('base64')
  return { Authorization: `Basic ${token}` }
}

export function buildWebdavObjectUrl(baseUrl: string): string {
  const normalized = validateWebdavUrl(baseUrl)
  return `${normalized}/${WEBDAV_SYNC_OBJECT}`
}

async function requestWithRetry(
  url: string,
  init: RequestInit,
  opts: ReturnType<typeof resolveOptions>
): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    const safeInit: RequestInit = {
      ...init,
      redirect: 'manual',
      signal: init.signal ?? AbortSignal.timeout(opts.timeoutMs)
    }
    let res: Response
    try {
      res = await opts.fetch(url, safeInit)
    } catch (err) {
      throw new ServiceError('NETWORK_ERROR', 'WebDAV network request failed', { cause: err })
    }

    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      const location = res.headers.get('location')?.trim() ?? ''
      if (location.length > 0) {
        try {
          const resolvedLoc = new URL(location, url)
          if (resolvedLoc.protocol !== 'https:') {
            throw new ServiceError(
              'HTTPS_REQUIRED',
              `WebDAV redirect downgraded to insecure protocol (${resolvedLoc.protocol})`
            )
          }
        } catch (err) {
          if (isServiceError(err)) throw err
        }
      }
      throw new ServiceError(
        'HTTPS_REQUIRED',
        `WebDAV redirects are disallowed for security (HTTP ${res.status})`
      )
    }

    if (res.status === 401 || res.status === 403) {
      throw new ServiceError('AUTH_FAILED', `WebDAV authentication failed (HTTP ${res.status})`)
    }

    if (res.status === 423 || res.status === 503) {
      if (attempt < opts.maxRetries) {
        await opts.sleep(opts.baseBackoffMs * 2 ** attempt)
        continue
      }
      throw new ServiceError(
        'REMOTE_BUSY',
        `WebDAV endpoint busy after ${opts.maxRetries} retries (HTTP ${res.status})`
      )
    }

    return res
  }
}

async function decodeRemoteBytes(
  body: Buffer,
  passphrase: string
): Promise<CardStepSyncEnvelopeV1> {
  const raw = await decryptSyncJson(body, passphrase)
  try {
    return validateEnvelope(raw)
  } catch (err) {
    if (isServiceError(err)) throw err
    throw new ServiceError(
      'INVALID_FILE',
      err instanceof Error ? err.message : 'Remote sync envelope is invalid',
      { cause: err }
    )
  }
}

function normalizeHeader(res: Response, name: string): string | null {
  const val = res.headers.get(name)?.trim()
  return val && val.length > 0 ? val : null
}

/** RFC 9110 §8.8.3: Only strong ETags (not starting with `W/`) are valid for conditional `If-Match` PUTs. */
export function isStrongEtag(etag: string | null | undefined): etag is string {
  if (!etag) return false
  const trimmed = etag.trim()
  return trimmed.length > 0 && !trimmed.startsWith('W/') && !trimmed.startsWith('w/')
}

const WEBDAV_LOCK_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<D:lockinfo xmlns:D="DAV:">
  <D:lockscope><D:exclusive/></D:lockscope>
  <D:locktype><D:write/></D:locktype>
</D:lockinfo>`

function extractLockToken(res: Response, xmlBody: string): string | null {
  const hdr = normalizeHeader(res, 'lock-token')
  if (hdr) {
    const cleaned = hdr.replace(/^<|>$/g, '').trim()
    if (cleaned.length > 0) return cleaned
  }
  const m = /<(?:[A-Za-z0-9_-]+:)?href>\s*([^<\s]+)\s*<\/(?:[A-Za-z0-9_-]+:)?href>/i.exec(xmlBody)
  return m && m[1] ? m[1].trim() : null
}

function assertVersionMatches(
  expected: RemoteVersionBinding | undefined,
  actual: { exists: boolean; etag: string | null; contentSha256: string | null }
): void {
  if (!expected) return
  if (expected.remoteExists !== actual.exists) {
    throw new ServiceError(
      'REMOTE_CONFLICT',
      'Remote WebDAV file existence changed since preview; preview again before overwriting'
    )
  }
  if (!expected.remoteExists) return
  if (expected.etag && actual.etag && expected.etag !== actual.etag) {
    throw new ServiceError(
      'REMOTE_CONFLICT',
      'Remote WebDAV ETag changed since preview; preview again before overwriting'
    )
  }
  if (expected.contentSha256 && actual.contentSha256 && expected.contentSha256 !== actual.contentSha256) {
    throw new ServiceError(
      'REMOTE_CONFLICT',
      'Remote WebDAV content changed since preview; preview again before overwriting'
    )
  }
}

/**
 * Tests reachability of the WebDAV collection (PROPFIND Depth: 0 with HEAD fallback)
 * and checks whether `cardstep-sync-v1.enc` already exists.
 */
export async function testWebdav(
  creds: Pick<WebdavCredentials, 'url' | 'username' | 'password'>,
  opts?: WebdavSyncOptions
): Promise<WebdavTestResult> {
  const base = validateWebdavUrl(creds.url)
  const resolved = resolveOptions(opts)
  const authHeaders = buildAuthHeaders(creds)

  let collectionRes = await requestWithRetry(
    `${base}/`,
    { method: 'PROPFIND', headers: { ...authHeaders, Depth: '0' } },
    resolved
  )
  if (collectionRes.status === 405 || collectionRes.status === 501) {
    collectionRes = await requestWithRetry(`${base}/`, { method: 'HEAD', headers: authHeaders }, resolved)
  }

  if (collectionRes.status !== 200 && collectionRes.status !== 204 && collectionRes.status !== 207) {
    return { reachable: false, remoteExists: false }
  }

  const objUrl = `${base}/${WEBDAV_SYNC_OBJECT}`
  let objRes = await requestWithRetry(objUrl, { method: 'HEAD', headers: authHeaders }, resolved)
  if (objRes.status === 405 || objRes.status === 501) {
    objRes = await requestWithRetry(
      objUrl,
      { method: 'PROPFIND', headers: { ...authHeaders, Depth: '0' } },
      resolved
    )
  }

  if (objRes.status === 200 || objRes.status === 207) {
    return { reachable: true, remoteExists: true }
  }
  if (objRes.status === 404) {
    return { reachable: true, remoteExists: false }
  }
  return { reachable: false, remoteExists: false }
}

/**
 * Step 1 of two-step WebDAV direct overwrite sync:
 * Fetches live remote status/counts and returns a preview with a one-time `previewToken`.
 */
export async function previewWebdavOverwrite(
  port: SyncDataPort,
  creds: WebdavCredentials,
  direction: SyncOverwriteDirection,
  tokenStore: SyncOverwriteTokenStore,
  opts?: WebdavSyncOptions
): Promise<SyncOverwritePreview> {
  const objUrl = buildWebdavObjectUrl(creds.url)
  if (typeof creds.passphrase !== 'string' || creds.passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new ServiceError(
      'VALIDATION_ERROR',
      `Sync passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`
    )
  }
  const resolved = resolveOptions(opts)
  const authHeaders = buildAuthHeaders(creds)

  const localCounts = countEnvelope(port.exportEnvelope())
  const getRes = await requestWithRetry(objUrl, { method: 'GET', headers: authHeaders }, resolved)

  let remoteExists = false
  let remoteExportedAt: string | null = null
  let remoteCounts: ReturnType<typeof countEnvelope> | null = null
  let remoteVersion: RemoteVersionBinding = {
    remoteExists: false,
    etag: null,
    lastModified: null,
    contentSha256: null
  }

  if (getRes.status === 404) {
    remoteExists = false
  } else if (getRes.status === 200) {
    remoteExists = true
    const rawBody = Buffer.from(await getRes.arrayBuffer())
    remoteVersion = {
      remoteExists: true,
      etag: normalizeHeader(getRes, 'etag'),
      lastModified: normalizeHeader(getRes, 'last-modified'),
      contentSha256: sha256Hex(rawBody)
    }
    try {
      const remoteEnv = await decodeRemoteBytes(rawBody, creds.passphrase)
      remoteExportedAt = remoteEnv.exportedAt
      remoteCounts = countEnvelope(remoteEnv)
    } catch (err) {
      if (direction === 'pull_overwrite') {
        throw err
      }
    }
  } else {
    throw new ServiceError('NETWORK_ERROR', `WebDAV GET failed with HTTP ${getRes.status}`)
  }

  const parsed = new URL(objUrl)
  const previewToken = tokenStore.issue({
    transport: 'webdav',
    direction,
    targetKey: objUrl,
    remoteVersion
  })

  return {
    direction,
    transport: 'webdav',
    targetLabel: `WebDAV (${parsed.host})`,
    localCounts,
    remoteExists,
    remoteExportedAt,
    remoteCounts,
    previewToken,
    requiresConfirmation: true
  }
}

/**
 * Step 2 of two-step WebDAV direct overwrite sync:
 * Fail-closed unless `confirmedOverwrite === true` and `previewToken` matches a valid one-time preview.
 * - `push_overwrite`: encrypts local envelope as CSSYNC01 and overwrites `cardstep-sync-v1.enc` via PUT.
 * - `pull_overwrite`: downloads, decrypts, validates, saves an automatic pre-overwrite local backup,
 *   and runs atomic `replaceAllFromEnvelope`.
 */
export async function executeWebdavOverwrite(
  port: SyncDataPort,
  creds: WebdavCredentials,
  params: {
    direction: SyncOverwriteDirection
    previewToken: string
    confirmedOverwrite: boolean
  },
  tokenStore: SyncOverwriteTokenStore,
  createBackup: PreOverwriteBackupFn,
  opts?: WebdavSyncOptions
): Promise<SyncReport> {
  const objUrl = buildWebdavObjectUrl(creds.url)
  if (typeof creds.passphrase !== 'string' || creds.passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw new ServiceError(
      'VALIDATION_ERROR',
      `Sync passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters`
    )
  }

  const consumedToken = tokenStore.consume({
    transport: 'webdav',
    direction: params.direction,
    targetKey: objUrl,
    previewToken: params.previewToken,
    confirmedOverwrite: params.confirmedOverwrite
  })

  const resolved = resolveOptions(opts)
  const authHeaders = buildAuthHeaders(creds)
  const boundVersion = consumedToken.remoteVersion

  if (params.direction === 'push_overwrite') {
    const putHeaders: Record<string, string> = {
      ...authHeaders,
      'Content-Type': 'application/octet-stream'
    }
    let acquiredLockToken: string | null = null

    try {
      if (boundVersion) {
        if (!boundVersion.remoteExists) {
          // Guard creation against concurrent upload by another device.
          putHeaders['If-None-Match'] = '*'
          const verifyRes = await requestWithRetry(objUrl, { method: 'GET', headers: authHeaders }, resolved)
          if (verifyRes.status === 200) {
            throw new ServiceError(
              'REMOTE_CONFLICT',
              'Remote WebDAV file was created after preview; preview again before overwriting'
            )
          }
          if (verifyRes.status !== 404) {
            throw new ServiceError('NETWORK_ERROR', `WebDAV pre-overwrite check failed with HTTP ${verifyRes.status}`)
          }
        } else if (isStrongEtag(boundVersion.etag)) {
          // Atomic conditional overwrite via strong ETag.
          putHeaders['If-Match'] = boundVersion.etag
        } else {
          // P1-04: Remote exists without a strong ETag (missing or weak W/ ETag).
          // NEVER fall back to an unsafe unconditional PUT! Acquire an exclusive RFC 4918 LOCK
          // and re-verify the remote hash under lock, or fail closed if LOCK is unavailable.
          const lockRes = await requestWithRetry(
            objUrl,
            {
              method: 'LOCK',
              headers: {
                ...authHeaders,
                Depth: '0',
                Timeout: 'Second-60',
                'Content-Type': 'application/xml; charset=utf-8'
              },
              body: WEBDAV_LOCK_BODY
            },
            resolved
          )
          if (lockRes.status < 200 || lockRes.status >= 300) {
            throw new ServiceError(
              'REMOTE_CONFLICT',
              'Remote WebDAV server did not provide a strong ETag or exclusive LOCK; refusing unsafe unconditional overwrite'
            )
          }
          const lockXml = await lockRes.text()
          const lockToken = extractLockToken(lockRes, lockXml)
          if (!lockToken) {
            throw new ServiceError(
              'REMOTE_CONFLICT',
              'Remote WebDAV LOCK response omitted Lock-Token; refusing unsafe unconditional overwrite'
            )
          }
          acquiredLockToken = lockToken
          putHeaders['If'] = `(<${lockToken}>)`

          const verifyRes = await requestWithRetry(objUrl, { method: 'GET', headers: authHeaders }, resolved)
          if (verifyRes.status === 404) {
            assertVersionMatches(boundVersion, { exists: false, etag: null, contentSha256: null })
          } else if (verifyRes.status === 200) {
            const currentBuf = Buffer.from(await verifyRes.arrayBuffer())
            assertVersionMatches(boundVersion, {
              exists: true,
              etag: normalizeHeader(verifyRes, 'etag'),
              contentSha256: sha256Hex(currentBuf)
            })
          } else {
            throw new ServiceError('NETWORK_ERROR', `WebDAV locked re-verification failed with HTTP ${verifyRes.status}`)
          }
        }
      }

      const local = port.exportEnvelope()
      const encrypted = await encryptSyncJson(local, creds.passphrase)
      const putRes = await requestWithRetry(
        objUrl,
        {
          method: 'PUT',
          headers: putHeaders,
          body: new Uint8Array(encrypted)
        },
        resolved
      )

      if (putRes.status === 412) {
        throw new ServiceError(
          'REMOTE_CONFLICT',
          'Remote WebDAV file changed since preview (HTTP 412); preview again before overwriting'
        )
      }

      if (putRes.status === 200 || putRes.status === 201 || putRes.status === 204) {
        return {
          pulled: false,
          pushed: true,
          direction: 'push_overwrite',
          cards: local.cards.length,
          transactions: local.transactions.length,
          statements: local.statements.length,
          installments: local.installments.length,
          backupFileName: null,
          finishedAt: resolved.now().toISOString()
        }
      }

      throw new ServiceError('NETWORK_ERROR', `WebDAV PUT failed with HTTP ${putRes.status}`)
    } finally {
      if (acquiredLockToken) {
        await requestWithRetry(
          objUrl,
          {
            method: 'UNLOCK',
            headers: {
              ...authHeaders,
              'Lock-Token': `<${acquiredLockToken}>`
            }
          },
          resolved
        ).catch(() => undefined)
      }
    }
  }

  // pull_overwrite
  const getRes = await requestWithRetry(objUrl, { method: 'GET', headers: authHeaders }, resolved)
  if (getRes.status === 404) {
    throw new ServiceError('NOT_FOUND', 'Remote WebDAV sync file does not exist')
  }
  if (getRes.status !== 200) {
    throw new ServiceError('NETWORK_ERROR', `WebDAV GET failed with HTTP ${getRes.status}`)
  }

  const rawBody = Buffer.from(await getRes.arrayBuffer())
  assertVersionMatches(boundVersion, {
    exists: true,
    etag: normalizeHeader(getRes, 'etag'),
    contentSha256: sha256Hex(rawBody)
  })
  const remoteEnv = await decodeRemoteBytes(rawBody, creds.passphrase)
  const backup = createBackup()
  port.replaceAllFromEnvelope(remoteEnv)

  return {
    pulled: true,
    pushed: false,
    direction: 'pull_overwrite',
    cards: remoteEnv.cards.length,
    transactions: remoteEnv.transactions.length,
    statements: remoteEnv.statements.length,
    installments: remoteEnv.installments.length,
    backupFileName: backup.fileName,
    finishedAt: resolved.now().toISOString()
  }
}

export { testWebdav as test }
