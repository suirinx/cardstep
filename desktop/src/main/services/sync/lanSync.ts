// Ephemeral LAN Wi-Fi Direct overwrite sync server & peer exchange client (docs/CARDSTEP_V1_CONTRACT.md §5).
import { createHash, createHmac, hkdf, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { promisify } from 'node:util'
import { generateQrMatrix } from '../../../shared/engine/qrMatrix'
import { validateEnvelope } from '../../../shared/engine/syncMergeEngine'
import type {
  CardStepSyncEnvelopeV1,
  LanSessionInfo,
  LanSessionStatus,
  LanSyncMode,
  SyncOverwriteDirection,
  SyncReport
} from '../../../shared/types'
import {
  decryptSyncJson,
  deriveMasterKey,
  encryptSyncJson,
  isServiceError,
  ServiceError
} from '../crypto/envelopeCrypto'
import type { PreOverwriteBackupFn, SyncDataPort } from '../ports'
import type { FetchFn } from './webdavSync'

const hkdfAsync = promisify(hkdf)

export const LAN_SYNC_PATH = '/api/sync/v1/exchange'
export const LAN_PAIRING_HEADER = 'X-CardStep-Pairing'
export const LAN_MODE_HEADER = 'X-CardStep-Mode'
export const LAN_AUTH_HKDF_INFO = 'cardstep-v1-lan-auth-key'
export const LAN_PAIRING_AUTH_RE = /^v2\.([0-9a-f]{32})\.([0-9a-f]{64})$/
export const LAN_MAX_BODY_BYTES = 32 * 1024 * 1024
export const LAN_DEFAULT_TTL_MS = 5 * 60 * 1000
export const LAN_MAX_FAILED_ATTEMPTS = 5
export const LAN_DEFAULT_TIMEOUT_MS = 30_000
const LAN_SERVER_HEADERS_TIMEOUT_MS = 15_000
const LAN_SERVER_REQUEST_TIMEOUT_MS = 60_000

/**
 * Derives a per-request scrypt+HKDF+HMAC-SHA256 authentication token (`v2.<nonceHex>.<macHex>`)
 * bound to the exact mode header and encrypted body SHA-256 so the raw pairing code NEVER crosses
 * the plaintext HTTP wire and passive observers cannot cheaply offline-brute-force the header.
 */
export async function buildLanPairingAuthHeader(
  code: string,
  mode: string,
  encryptedBody: Uint8Array,
  nonceOverride?: Buffer
): Promise<string> {
  const nonce = nonceOverride ?? randomBytes(16)
  if (nonce.length !== 16) {
    throw new ServiceError('VALIDATION_ERROR', 'LAN auth nonce must be 16 bytes')
  }
  const masterKey = await deriveMasterKey(code, nonce)
  const authKey = Buffer.from(
    await hkdfAsync('sha256', masterKey, nonce, Buffer.from(LAN_AUTH_HKDF_INFO, 'utf8'), 32)
  )
  const bodySha256 = createHash('sha256').update(encryptedBody).digest('hex')
  const macHex = createHmac('sha256', authKey)
    .update(`cardstep-lan-v2|${mode}|${bodySha256}`, 'utf8')
    .digest('hex')
  return `v2.${nonce.toString('hex')}.${macHex}`
}

export async function verifyLanPairingAuthHeader(
  headerValue: string,
  expectedCode: string,
  mode: string,
  encryptedBody: Uint8Array
): Promise<boolean> {
  const match = LAN_PAIRING_AUTH_RE.exec(headerValue.trim())
  if (!match) return false
  const nonce = Buffer.from(match[1], 'hex')
  const expectedHeader = await buildLanPairingAuthHeader(expectedCode, mode, encryptedBody, nonce)
  return constantTimeEquals(headerValue.trim(), expectedHeader)
}

export interface LanSyncServerOptions {
  /** Interface address to bind the HTTP server to (defaults to '0.0.0.0'). */
  bindHost?: string
  /** Session lifetime in milliseconds (defaults to 5 minutes). */
  ttlMs?: number
  /** Consecutive authentication failures before closing the session (defaults to 5). */
  maxFailedAttempts?: number
  /** Maximum accepted request payload size in bytes (defaults to 32 MiB). */
  maxBodyBytes?: number
  /** Injectable LAN IPv4 picker (advertised in QR and session info). */
  pickHost?: () => string
  /** Injectable 6-digit pairing code generator. */
  generateCode?: () => string
  /** Injectable epoch-ms clock. */
  now?: () => number
  /** Optional status listener registered immediately. */
  onStatus?: (status: LanSessionStatus) => void
  /** Pre-overwrite automatic recovery backup callback invoked BEFORE `receive_overwrite` mutates local DB. */
  createPreOverwriteBackup?: PreOverwriteBackupFn
}

function ipv4Priority(address: string): number {
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return 99
  if (parts[0] === 169 && parts[1] === 254) return 99 // link-local
  if (parts[0] === 192 && parts[1] === 168) return 0
  if (parts[0] === 10) return 1
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return 2
  return 3
}

/** Picks the preferred non-internal LAN IPv4 address (private ranges prioritized). */
export function pickLanIpv4(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()
): string {
  const candidates: Array<{ address: string; priority: number }> = []
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue
    for (const entry of entries) {
      const family = String(entry.family)
      if (entry.internal || (family !== 'IPv4' && family !== '4')) continue
      const priority = ipv4Priority(entry.address)
      if (priority < 99) {
        candidates.push({ address: entry.address, priority })
      }
    }
  }
  candidates.sort((a, b) => a.priority - b.priority)
  return candidates[0]?.address ?? '127.0.0.1'
}

export function generatePairingCode(): string {
  return String(randomInt(100_000, 1_000_000))
}

export function buildPairingQrText(
  host: string,
  port: number,
  code: string,
  mode: LanSyncMode = 'send_overwrite'
): string {
  return `cardstep://pair?host=${host}&port=${port}&code=${code}&mode=${mode}`
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufB, bufB)
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body exceeds 32 MiB limit')
  }
}

function readLimitedBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false

    const onData = (chunk: Buffer | string) => {
      if (done) return
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      total += buf.length
      if (total > maxBytes) {
        done = true
        req.off('data', onData)
        req.off('end', onEnd)
        req.off('error', onError)
        // Drain silently so the client can read our 413 response cleanly.
        req.resume()
        reject(new PayloadTooLargeError())
        return
      }
      chunks.push(buf)
    }

    const onEnd = () => {
      if (done) return
      done = true
      resolve(Buffer.concat(chunks, total))
    }

    const onError = (err: Error) => {
      if (done) return
      done = true
      reject(err)
    }

    req.on('data', onData)
    req.once('end', onEnd)
    req.once('error', onError)
  })
}

function sendPlain(res: ServerResponse, statusCode: number, body: string): void {
  if (res.writableEnded) return
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    Connection: 'close'
  })
  res.end(body)
}

function isPeerModeCompatible(
  sessionMode: LanSyncMode,
  peerModeHeader: string | undefined
): { ok: true } | { ok: false; status: number; reason: string } {
  if (peerModeHeader === undefined || peerModeHeader.trim() === '') {
    return { ok: true }
  }
  const normalized = peerModeHeader.trim()
  if (normalized !== 'push_overwrite' && normalized !== 'pull_overwrite') {
    return { ok: false, status: 400, reason: 'Invalid X-CardStep-Mode header' }
  }
  // Client sending pull_overwrite pulls Desktop data -> requires Desktop send_overwrite
  // Client sending push_overwrite pushes Phone data -> requires Desktop receive_overwrite
  if (sessionMode === 'send_overwrite' && normalized !== 'pull_overwrite') {
    return { ok: false, status: 409, reason: 'Session is in send_overwrite mode (peer must pull_overwrite)' }
  }
  if (sessionMode === 'receive_overwrite' && normalized !== 'push_overwrite') {
    return { ok: false, status: 409, reason: 'Session is in receive_overwrite mode (peer must push_overwrite)' }
  }
  return { ok: true }
}

export class LanSyncServer {
  private readonly port: SyncDataPort
  private readonly bindHost: string
  private readonly ttlMs: number
  private readonly maxFailedAttempts: number
  private readonly maxBodyBytes: number
  private readonly pickHost: () => string
  private readonly generateCode: () => string
  private readonly now: () => number
  private readonly createPreOverwriteBackup?: PreOverwriteBackupFn
  private readonly listeners = new Set<(status: LanSessionStatus) => void>()

  private server: Server | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private status: LanSessionStatus = { state: 'idle' }
  private session: LanSessionInfo | null = null
  private failedAttempts = 0
  private inFlight = false
  private consumed = false

  constructor(port: SyncDataPort, options?: LanSyncServerOptions) {
    this.port = port
    this.bindHost = options?.bindHost ?? '0.0.0.0'
    this.ttlMs = options?.ttlMs ?? LAN_DEFAULT_TTL_MS
    this.maxFailedAttempts = options?.maxFailedAttempts ?? LAN_MAX_FAILED_ATTEMPTS
    this.maxBodyBytes = options?.maxBodyBytes ?? LAN_MAX_BODY_BYTES
    this.pickHost = options?.pickHost ?? (() => pickLanIpv4())
    this.generateCode = options?.generateCode ?? generatePairingCode
    this.now = options?.now ?? (() => Date.now())
    this.createPreOverwriteBackup = options?.createPreOverwriteBackup
    if (options?.onStatus) {
      this.listeners.add(options.onStatus)
    }
  }

  getStatus(): LanSessionStatus {
    return this.status
  }

  onStatus(listener: (status: LanSessionStatus) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emitStatus(next: LanSessionStatus): void {
    this.status = next
    for (const listener of this.listeners) {
      try {
        listener(next)
      } catch {
        // Never allow a status observer to break the HTTP session lifecycle.
      }
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** Stops accepting new connections immediately while letting active responses flush. */
  private closeServerOnly(): Promise<void> {
    this.clearTimer()
    const srv = this.server
    this.server = null
    if (!srv) return Promise.resolve()
    return new Promise((resolve) => {
      srv.close(() => resolve())
      srv.closeIdleConnections?.()
    })
  }

  async start(mode: LanSyncMode = 'send_overwrite'): Promise<LanSessionInfo> {
    if (this.server) {
      await this.closeServerOnly()
    }

    const srv = createServer((req, res) => {
      void this.handleRequest(req, res)
    })
    srv.headersTimeout = LAN_SERVER_HEADERS_TIMEOUT_MS
    srv.requestTimeout = LAN_SERVER_REQUEST_TIMEOUT_MS

    const boundPort = await new Promise<number>((resolve, reject) => {
      srv.once('error', reject)
      srv.listen(0, this.bindHost, () => {
        srv.off('error', reject)
        const addr = srv.address() as AddressInfo | null
        if (!addr || typeof addr.port !== 'number') {
          reject(new ServiceError('INTERNAL_ERROR', 'Failed to bind LAN sync port'))
          return
        }
        resolve(addr.port)
      })
    })

    const host = this.pickHost()
    const code = this.generateCode()
    const qrText = buildPairingQrText(host, boundPort, code, mode)
    const qrModules = generateQrMatrix(qrText, 'M').modules
    const expiresAt = this.now() + this.ttlMs

    const info: LanSessionInfo = {
      host,
      port: boundPort,
      code,
      mode,
      qrText,
      qrModules,
      expiresAt
    }

    this.server = srv
    this.session = info
    this.failedAttempts = 0
    this.inFlight = false
    this.consumed = false

    this.timer = setTimeout(() => {
      if (this.status.state === 'waiting') {
        this.emitStatus({ state: 'expired' })
        void this.closeServerOnly()
      }
    }, this.ttlMs)
    this.timer.unref?.()

    this.emitStatus({ state: 'waiting', session: info })
    return info
  }

  async stop(): Promise<boolean> {
    const wasActive = this.server !== null || this.status.state === 'waiting'
    await this.closeServerOnly()
    this.session = null
    if (this.status.state !== 'idle') {
      this.emitStatus({ state: 'idle' })
    }
    return wasActive
  }

  private recordAuthFailure(res: ServerResponse): void {
    this.failedAttempts += 1
    const exhausted = this.failedAttempts >= this.maxFailedAttempts
    if (exhausted) {
      this.emitStatus({ state: 'failed', errorCode: 'AUTH_FAILED' })
      void this.closeServerOnly()
    }
    sendPlain(res, 401, 'Unauthorized')
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let pathname: string
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    } catch {
      sendPlain(res, 404, 'Not Found')
      return
    }

    if (req.method !== 'POST' || pathname !== LAN_SYNC_PATH) {
      sendPlain(res, 404, 'Not Found')
      return
    }

    const session = this.session
    if (!session || this.status.state !== 'waiting') {
      sendPlain(res, this.status.state === 'expired' ? 401 : 410, 'Session closed')
      return
    }

    if (this.now() >= session.expiresAt) {
      this.emitStatus({ state: 'expired' })
      void this.closeServerOnly()
      sendPlain(res, 401, 'Session expired')
      return
    }

    // P1-07: Reject missing or legacy raw-code X-CardStep-Pairing headers immediately before reading body.
    const pairingHeader = req.headers[LAN_PAIRING_HEADER.toLowerCase()]
    if (typeof pairingHeader !== 'string' || !LAN_PAIRING_AUTH_RE.test(pairingHeader.trim())) {
      this.recordAuthFailure(res)
      return
    }

    const rawModeHeader = req.headers[LAN_MODE_HEADER.toLowerCase()]
    const modeHeaderStr = typeof rawModeHeader === 'string' ? rawModeHeader.trim() : ''
    const modeCheck = isPeerModeCompatible(session.mode, modeHeaderStr || undefined)
    if (!modeCheck.ok) {
      sendPlain(res, modeCheck.status, modeCheck.reason)
      return
    }

    const declaredLen = req.headers['content-length']
    if (typeof declaredLen === 'string') {
      const parsedLen = Number.parseInt(declaredLen, 10)
      if (Number.isFinite(parsedLen) && parsedLen > this.maxBodyBytes) {
        req.resume()
        sendPlain(res, 413, 'Payload Too Large')
        return
      }
    }

    if (this.consumed) {
      sendPlain(res, 410, 'Session already used')
      return
    }
    if (this.inFlight) {
      sendPlain(res, 409, 'Exchange already in progress')
      return
    }

    this.inFlight = true
    try {
      let body: Buffer
      try {
        body = await readLimitedBody(req, this.maxBodyBytes)
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendPlain(res, 413, 'Payload Too Large')
          return
        }
        sendPlain(res, 400, 'Failed to read request body')
        return
      }

      if (this.now() >= session.expiresAt) {
        this.emitStatus({ state: 'expired' })
        void this.closeServerOnly()
        sendPlain(res, 401, 'Session expired')
        return
      }

      const authValid = await verifyLanPairingAuthHeader(pairingHeader, session.code, modeHeaderStr, body)
      if (!authValid) {
        this.recordAuthFailure(res)
        return
      }

      let raw: unknown
      try {
        raw = await decryptSyncJson(body, session.code)
      } catch (err) {
        if (isServiceError(err) && err.code === 'BAD_PASSPHRASE') {
          this.recordAuthFailure(res)
          return
        }
        sendPlain(res, 400, 'Invalid encrypted sync payload')
        return
      }

      let remote: CardStepSyncEnvelopeV1
      try {
        remote = validateEnvelope(raw)
      } catch {
        sendPlain(res, 400, 'Invalid sync envelope')
        return
      }

      let responseEnvelope: CardStepSyncEnvelopeV1
      let report: SyncReport

      if (session.mode === 'send_overwrite') {
        // Desktop sends its authoritative snapshot to overwrite Phone; Desktop DB is NOT mutated.
        const local = this.port.exportEnvelope()
        responseEnvelope = local
        report = {
          pulled: false,
          pushed: true,
          direction: 'push_overwrite',
          cards: local.cards.length,
          transactions: local.transactions.length,
          statements: local.statements.length,
          installments: local.installments.length,
          backupFileName: null,
          finishedAt: new Date(this.now()).toISOString()
        }
      } else {
        // receive_overwrite: Phone overwrites Desktop after taking an automatic pre-overwrite backup.
        const backup = this.createPreOverwriteBackup?.() ?? null
        this.port.replaceAllFromEnvelope(remote)
        responseEnvelope = remote
        report = {
          pulled: true,
          pushed: false,
          direction: 'pull_overwrite',
          cards: remote.cards.length,
          transactions: remote.transactions.length,
          statements: remote.statements.length,
          installments: remote.installments.length,
          backupFileName: backup?.fileName ?? null,
          finishedAt: new Date(this.now()).toISOString()
        }
      }

      const responseBlob = await encryptSyncJson(responseEnvelope, session.code)

      this.consumed = true
      this.emitStatus({ state: 'completed', report })
      void this.closeServerOnly()

      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(responseBlob.length),
        [LAN_MODE_HEADER]: session.mode === 'send_overwrite' ? 'pull_overwrite' : 'push_overwrite',
        Connection: 'close'
      })
      res.end(responseBlob)
    } catch {
      this.emitStatus({ state: 'failed', errorCode: 'INTERNAL_ERROR' })
      void this.closeServerOnly()
      sendPlain(res, 500, 'Internal Server Error')
    } finally {
      this.inFlight = false
    }
  }
}

/**
 * LAN peer client (mirrors Android) supporting explicit `X-CardStep-Mode: push_overwrite | pull_overwrite`.
 * Accepts either a base URL (`http://127.0.0.1:port`) or the full exchange URL.
 */
export async function exchangeWithLanPeer(
  url: string,
  code: string,
  envelope: CardStepSyncEnvelopeV1,
  opts?: { fetch?: FetchFn; mode?: SyncOverwriteDirection; timeoutMs?: number }
): Promise<CardStepSyncEnvelopeV1> {
  const fetchFn = opts?.fetch ?? globalThis.fetch
  const mode: SyncOverwriteDirection = opts?.mode ?? 'pull_overwrite'
  const timeoutMs = opts?.timeoutMs ?? LAN_DEFAULT_TIMEOUT_MS
  const parsed = new URL(url)
  if (parsed.pathname === '' || parsed.pathname === '/') {
    parsed.pathname = LAN_SYNC_PATH
  }
  const encrypted = await encryptSyncJson(envelope, code)
  const pairingAuthHeader = await buildLanPairingAuthHeader(code, mode, encrypted)

  let res: Response
  try {
    res = await fetchFn(parsed.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        [LAN_PAIRING_HEADER]: pairingAuthHeader,
        [LAN_MODE_HEADER]: mode
      },
      body: new Uint8Array(encrypted),
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (err) {
    throw new ServiceError('NETWORK_ERROR', 'Failed to reach LAN sync peer', { cause: err })
  }

  if (res.status === 401) {
    throw new ServiceError('AUTH_FAILED', 'LAN pairing code rejected or session expired (HTTP 401)')
  }
  if (res.status === 400) {
    throw new ServiceError('INVALID_FILE', 'LAN peer rejected sync envelope (HTTP 400)')
  }
  if (res.status === 409) {
    throw new ServiceError('OVERWRITE_CONFIRMATION_REQUIRED', 'LAN sync mode mismatch (HTTP 409)')
  }
  if (res.status === 413) {
    throw new ServiceError('VALIDATION_ERROR', 'LAN sync payload exceeded 32 MiB limit (HTTP 413)')
  }
  if (res.status !== 200) {
    throw new ServiceError('NETWORK_ERROR', `LAN peer returned HTTP ${res.status}`)
  }

  const responseBytes = Buffer.from(await res.arrayBuffer())
  const raw = await decryptSyncJson(responseBytes, code)
  try {
    return validateEnvelope(raw)
  } catch (err) {
    throw new ServiceError(
      'INVALID_FILE',
      err instanceof Error ? err.message : 'LAN peer returned invalid envelope',
      { cause: err }
    )
  }
}
