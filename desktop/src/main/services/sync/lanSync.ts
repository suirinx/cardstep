// Ephemeral LAN Wi-Fi Direct sync server & peer exchange client (docs/CARDSTEP_V1_CONTRACT.md §5).
import { randomInt, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { generateQrMatrix } from '../../../shared/engine/qrMatrix'
import { mergeEnvelopes, validateEnvelope } from '../../../shared/engine/syncMergeEngine'
import type {
  CardStepSyncEnvelopeV1,
  LanSessionInfo,
  LanSessionStatus,
  SyncReport
} from '../../../shared/types'
import { decryptSyncJson, encryptSyncJson, isServiceError, ServiceError } from '../crypto/envelopeCrypto'
import type { SyncDataPort } from '../ports'
import type { FetchFn } from './webdavSync'

export const LAN_SYNC_PATH = '/api/sync/v1/exchange'
export const LAN_PAIRING_HEADER = 'X-CardStep-Pairing'
export const LAN_MAX_BODY_BYTES = 32 * 1024 * 1024
export const LAN_DEFAULT_TTL_MS = 5 * 60 * 1000
export const LAN_MAX_FAILED_ATTEMPTS = 5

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

export function buildPairingQrText(host: string, port: number, code: string): string {
  return `cardstep://pair?host=${host}&port=${port}&code=${code}`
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

export class LanSyncServer {
  private readonly port: SyncDataPort
  private readonly bindHost: string
  private readonly ttlMs: number
  private readonly maxFailedAttempts: number
  private readonly maxBodyBytes: number
  private readonly pickHost: () => string
  private readonly generateCode: () => string
  private readonly now: () => number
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

  async start(): Promise<LanSessionInfo> {
    if (this.server) {
      await this.closeServerOnly()
    }

    const srv = createServer((req, res) => {
      void this.handleRequest(req, res)
    })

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
    const qrText = buildPairingQrText(host, boundPort, code)
    const qrModules = generateQrMatrix(qrText, 'M').modules
    const expiresAt = this.now() + this.ttlMs

    const info: LanSessionInfo = {
      host,
      port: boundPort,
      code,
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

    const pairingHeader = req.headers[LAN_PAIRING_HEADER.toLowerCase()]
    if (typeof pairingHeader !== 'string' || !constantTimeEquals(pairingHeader, session.code)) {
      this.recordAuthFailure(res)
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

      const local = this.port.exportEnvelope()
      const nowIso = new Date(this.now()).toISOString()
      const merged = mergeEnvelopes(local, remote, { deviceId: this.port.deviceId(), exportedAt: nowIso })
      this.port.applyEnvelope(merged)
      const responseBlob = await encryptSyncJson(merged, session.code)

      this.consumed = true
      const report: SyncReport = {
        pulled: true,
        pushed: true,
        cards: merged.cards.length,
        transactions: merged.transactions.length,
        statements: merged.statements.length,
        installments: merged.installments.length,
        finishedAt: new Date(this.now()).toISOString()
      }
      this.emitStatus({ state: 'completed', report })
      void this.closeServerOnly()

      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(responseBlob.length),
        Connection: 'close'
      })
      res.end(responseBlob)
    } catch {
      sendPlain(res, 500, 'Internal Server Error')
    } finally {
      this.inFlight = false
    }
  }
}

/**
 * LAN peer client (mirrors Android) used by integration tests.
 * Accepts either a base URL (`http://127.0.0.1:port`) or the full exchange URL.
 */
export async function exchangeWithLanPeer(
  url: string,
  code: string,
  envelope: CardStepSyncEnvelopeV1,
  opts?: { fetch?: FetchFn }
): Promise<CardStepSyncEnvelopeV1> {
  const fetchFn = opts?.fetch ?? globalThis.fetch
  const parsed = new URL(url)
  if (parsed.pathname === '' || parsed.pathname === '/') {
    parsed.pathname = LAN_SYNC_PATH
  }
  const encrypted = await encryptSyncJson(envelope, code)

  let res: Response
  try {
    res = await fetchFn(parsed.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        [LAN_PAIRING_HEADER]: code
      },
      body: new Uint8Array(encrypted)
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
