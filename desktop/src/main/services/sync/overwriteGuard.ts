// Fail-closed one-time preview token guard for direct overwrite sync across transports.
import { randomBytes } from 'node:crypto'
import type {
  CardStepSyncEnvelopeV1,
  SyncEntityCounts,
  SyncOverwriteDirection,
  SyncTransportKind
} from '../../../shared/types'
import { ServiceError } from '../crypto/envelopeCrypto'

export const OVERWRITE_TOKEN_TTL_MS = 5 * 60 * 1000
const MAX_ACTIVE_TOKENS = 24

export interface RemoteVersionBinding {
  remoteExists: boolean
  etag: string | null
  lastModified: string | null
  contentSha256: string | null
}

export interface PendingOverwriteToken {
  transport: SyncTransportKind
  direction: SyncOverwriteDirection
  targetKey: string
  remoteVersion?: RemoteVersionBinding
  expiresAt: number
}

export function countEnvelope(envelope: CardStepSyncEnvelopeV1): SyncEntityCounts {
  return {
    cards: envelope.cards.length,
    statements: envelope.statements.length,
    transactions: envelope.transactions.length,
    installments: envelope.installments.length
  }
}

export function assertExplicitConfirmation(confirmedOverwrite: unknown): void {
  if (confirmedOverwrite !== true) {
    throw new ServiceError(
      'OVERWRITE_CONFIRMATION_REQUIRED',
      'Direct overwrite sync requires explicit user confirmation (confirmedOverwrite: true)'
    )
  }
}

export class SyncOverwriteTokenStore {
  private readonly tokens = new Map<string, PendingOverwriteToken>()
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(opts?: { ttlMs?: number; now?: () => number }) {
    this.ttlMs = opts?.ttlMs ?? OVERWRITE_TOKEN_TTL_MS
    this.now = opts?.now ?? (() => Date.now())
  }

  private pruneExpired(nowMs: number): void {
    for (const [token, entry] of this.tokens) {
      if (nowMs > entry.expiresAt) {
        this.tokens.delete(token)
      }
    }
  }

  issue(params: {
    transport: SyncTransportKind
    direction: SyncOverwriteDirection
    targetKey: string
    remoteVersion?: RemoteVersionBinding
  }): string {
    const nowMs = this.now()
    this.pruneExpired(nowMs)

    while (this.tokens.size >= MAX_ACTIVE_TOKENS) {
      const oldest = this.tokens.keys().next().value
      if (!oldest) break
      this.tokens.delete(oldest)
    }

    const token = randomBytes(24).toString('base64url')
    this.tokens.set(token, {
      transport: params.transport,
      direction: params.direction,
      targetKey: params.targetKey,
      remoteVersion: params.remoteVersion,
      expiresAt: nowMs + this.ttlMs
    })
    return token
  }

  consume(params: {
    transport: SyncTransportKind
    direction: SyncOverwriteDirection
    targetKey: string
    previewToken: unknown
    confirmedOverwrite: unknown
  }): PendingOverwriteToken {
    assertExplicitConfirmation(params.confirmedOverwrite)

    if (typeof params.previewToken !== 'string' || params.previewToken.trim().length === 0) {
      throw new ServiceError(
        'OVERWRITE_CONFIRMATION_REQUIRED',
        'A valid one-time previewToken is required before executing overwrite sync'
      )
    }

    const nowMs = this.now()
    this.pruneExpired(nowMs)

    const entry = this.tokens.get(params.previewToken)
    if (!entry) {
      throw new ServiceError(
        'OVERWRITE_CONFIRMATION_REQUIRED',
        'Preview token is missing, expired, or already used; preview again before overwriting'
      )
    }

    if (
      entry.transport !== params.transport ||
      entry.direction !== params.direction ||
      entry.targetKey !== params.targetKey
    ) {
      throw new ServiceError(
        'OVERWRITE_CONFIRMATION_REQUIRED',
        'Preview token does not match the requested sync transport, direction, or target'
      )
    }

    // Consume immediately (one-time use)
    this.tokens.delete(params.previewToken)
    return entry
  }

  clear(): void {
    this.tokens.clear()
  }
}
