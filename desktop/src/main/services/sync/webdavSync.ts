// Encrypted WebDAV sync client (docs/CARDSTEP_V1_CONTRACT.md §5).
import { mergeEnvelopes, validateEnvelope } from '../../../shared/engine/syncMergeEngine'
import type { CardStepSyncEnvelopeV1, SyncReport } from '../../../shared/types'
import { decryptSyncJson, encryptSyncJson, isServiceError, ServiceError } from '../crypto/envelopeCrypto'
import type { SyncDataPort } from '../ports'
import { validateWebdavUrl, type WebdavCredentials } from './syncCredentialStore'

export const WEBDAV_SYNC_OBJECT = 'cardstep-sync-v1.enc'
const DEFAULT_MAX_RETRIES = 3
const DEFAULT_BACKOFF_MS = 400

export type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface WebdavSyncOptions {
  fetch?: FetchFn
  sleep?: (ms: number) => Promise<void>
  now?: () => Date
  maxRetries?: number
  baseBackoffMs?: number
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
    baseBackoffMs: opts?.baseBackoffMs ?? DEFAULT_BACKOFF_MS
  }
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
    let res: Response
    try {
      res = await opts.fetch(url, init)
    } catch (err) {
      throw new ServiceError('NETWORK_ERROR', 'WebDAV network request failed', { cause: err })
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
 * Pull-merge-push encrypted WebDAV sync:
 * GET (404 = empty remote) → decrypt CSSYNC01 → validateEnvelope → mergeEnvelopes →
 * port.applyEnvelope → encrypt CSSYNC01 → PUT with If-Match (re-pull+merge once on 412).
 */
export async function syncWebdavNow(
  port: SyncDataPort,
  creds: WebdavCredentials,
  opts?: WebdavSyncOptions
): Promise<SyncReport> {
  const objUrl = buildWebdavObjectUrl(creds.url)
  if (typeof creds.passphrase !== 'string' || creds.passphrase.length === 0) {
    throw new ServiceError('VALIDATION_ERROR', 'Sync passphrase must not be empty')
  }
  const resolved = resolveOptions(opts)
  const authHeaders = buildAuthHeaders(creds)

  for (let conflictAttempt = 0; conflictAttempt < 2; conflictAttempt += 1) {
    const getRes = await requestWithRetry(objUrl, { method: 'GET', headers: authHeaders }, resolved)

    let pulled = false
    let etag: string | null = null
    let remoteEnv: CardStepSyncEnvelopeV1 | null = null

    if (getRes.status === 404) {
      pulled = false
    } else if (getRes.status === 200) {
      const rawEtag = getRes.headers.get('etag')?.trim()
      etag = rawEtag && rawEtag.length > 0 ? rawEtag : null
      const body = Buffer.from(await getRes.arrayBuffer())
      const raw = await decryptSyncJson(body, creds.passphrase)
      try {
        remoteEnv = validateEnvelope(raw)
      } catch (err) {
        if (isServiceError(err)) throw err
        throw new ServiceError(
          'INVALID_FILE',
          err instanceof Error ? err.message : 'Remote sync envelope is invalid',
          { cause: err }
        )
      }
      pulled = true
    } else {
      throw new ServiceError('NETWORK_ERROR', `WebDAV GET failed with HTTP ${getRes.status}`)
    }

    const local = port.exportEnvelope()
    const exportedAt = resolved.now().toISOString()
    let merged: CardStepSyncEnvelopeV1
    if (remoteEnv) {
      merged = mergeEnvelopes(local, remoteEnv, { deviceId: port.deviceId(), exportedAt })
      port.applyEnvelope(merged)
    } else {
      merged = mergeEnvelopes(local, local, { deviceId: port.deviceId(), exportedAt })
    }

    const encrypted = await encryptSyncJson(merged, creds.passphrase)
    const putHeaders: Record<string, string> = {
      ...authHeaders,
      'Content-Type': 'application/octet-stream'
    }
    if (etag) {
      putHeaders['If-Match'] = etag
    }

    const putRes = await requestWithRetry(
      objUrl,
      { method: 'PUT', headers: putHeaders, body: new Uint8Array(encrypted) },
      resolved
    )

    if (putRes.status === 412) {
      if (conflictAttempt === 0) continue
      throw new ServiceError('REMOTE_BUSY', 'WebDAV remote changed concurrently (HTTP 412)')
    }

    if (putRes.status === 200 || putRes.status === 201 || putRes.status === 204) {
      return {
        pulled,
        pushed: true,
        cards: merged.cards.length,
        transactions: merged.transactions.length,
        statements: merged.statements.length,
        installments: merged.installments.length,
        finishedAt: resolved.now().toISOString()
      }
    }

    throw new ServiceError('NETWORK_ERROR', `WebDAV PUT failed with HTTP ${putRes.status}`)
  }

  throw new ServiceError('REMOTE_BUSY', 'WebDAV sync exceeded conflict retries')
}

export { testWebdav as test, syncWebdavNow as syncNow }
