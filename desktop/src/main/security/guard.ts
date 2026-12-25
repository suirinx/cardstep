// SecurityGuard: IPC origin check, WriteGate, idle/suspend auto-lock, and privacy-safe log redaction.
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PRIVACY_CANARY } from '../../shared/types'
import { AppError } from '../db/sqliteEngine'
import type { DeviceLockStore } from './lockStore'

export interface TrustedOriginOptions {
  isPackaged: boolean
  rendererHtmlPath: string
  devServerUrl?: string
}

/**
 * Strictly validates that an IPC event originates from the trusted bundled renderer `index.html`
 * (or the explicit dev server origin when unpackaged). NEVER trusts `data:text/html` or arbitrary files.
 */
export function isTrustedFrameUrl(
  frameUrl: string | undefined | null,
  opts: TrustedOriginOptions
): boolean {
  if (!frameUrl || typeof frameUrl !== 'string') return false
  let parsed: URL
  try {
    parsed = new URL(frameUrl)
  } catch {
    return false
  }
  if (parsed.protocol === 'data:' || parsed.protocol === 'javascript:' || parsed.protocol === 'about:') {
    return false
  }
  if (parsed.protocol === 'file:') {
    if (parsed.hostname !== '') {
      return false
    }
    const expectedUrl = pathToFileURL(path.resolve(opts.rendererHtmlPath))
    const actualNorm = parsed.pathname.toLowerCase()
    const expectedNorm = expectedUrl.pathname.toLowerCase()
    return actualNorm === expectedNorm
  }
  if (!opts.isPackaged && opts.devServerUrl) {
    try {
      const devOrigin = new URL(opts.devServerUrl).origin
      return parsed.origin === devOrigin
    } catch {
      return false
    }
  }
  return false
}

export interface IpcSenderFrameLike {
  url?: string | null
  parent?: unknown | null
}

/**
 * Validates that an IPC sender frame is the top-level trusted renderer frame
 * (`parent === null` and `isTrustedFrameUrl(url, opts) === true`).
 */
export function isTrustedIpcSender(
  senderFrame: IpcSenderFrameLike | undefined | null,
  opts: TrustedOriginOptions
): boolean {
  if (!senderFrame || senderFrame.parent !== null) {
    return false
  }
  return isTrustedFrameUrl(senderFrame.url, opts)
}

/** Strips sensitive digit sequences (last4, amounts, canary 8362517) from diagnostic log strings. */
export function redactSensitiveLogText(text: string): string {
  return text
    .replaceAll(PRIVACY_CANARY, '[REDACTED]')
    .replace(/(?:(?:HK\$|US\$|CN¥|JP¥|[¥￥$€£])\s*)\d[\d,]*(?:\.\d+)?/g, '[AMOUNT]')
    .replace(/\b\d{4,}\b/g, '[NUM]')
}

export class SecurityGuard {
  private readonly lockStore: DeviceLockStore
  private readonly onLockChanged: (locked: boolean) => void
  private idleMinutes = 5
  private lastActivityAt: number
  private idleTimer: ReturnType<typeof setInterval> | null = null
  private readonly nowFn: () => number

  constructor(
    lockStore: DeviceLockStore,
    onLockChanged: (locked: boolean) => void,
    nowFn: () => number = () => Date.now()
  ) {
    this.lockStore = lockStore
    this.onLockChanged = onLockChanged
    this.nowFn = nowFn
    this.lastActivityAt = nowFn()
  }

  get lock(): DeviceLockStore {
    return this.lockStore
  }

  assertUnlocked(): void {
    if (this.lockStore.isLocked) {
      throw new AppError('LOCKED', 'Application is locked')
    }
  }

  setIdleLockMinutes(minutes: number): void {
    this.idleMinutes = Math.max(0, Math.min(120, Math.trunc(minutes)))
    this.lastActivityAt = this.nowFn()
  }

  recordActivity(): void {
    this.lastActivityAt = this.nowFn()
  }

  startIdleWatch(checkIntervalMs = 15_000): void {
    this.stopIdleWatch()
    this.idleTimer = setInterval(() => {
      this.checkIdleNow()
    }, checkIntervalMs)
    if (typeof this.idleTimer.unref === 'function') {
      this.idleTimer.unref()
    }
  }

  stopIdleWatch(): void {
    if (this.idleTimer) {
      clearInterval(this.idleTimer)
      this.idleTimer = null
    }
  }

  checkIdleNow(): boolean {
    if (this.idleMinutes <= 0) return false
    const state = this.lockStore.getState()
    if (!state.pinEnabled || state.locked) return false
    const elapsedMs = this.nowFn() - this.lastActivityAt
    if (elapsedMs >= this.idleMinutes * 60_000) {
      this.lockStore.lockNow()
      this.onLockChanged(true)
      return true
    }
    return false
  }

  handleSystemSuspendOrLock(): void {
    const state = this.lockStore.getState()
    if (state.pinEnabled && !state.locked) {
      this.lockStore.lockNow()
      this.onLockChanged(true)
    }
  }
}
