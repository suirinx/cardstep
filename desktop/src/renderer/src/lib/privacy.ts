import { bpsToPercentText, formatMinor, PRIVACY_MASK } from '@shared/money'

export { PRIVACY_MASK }

export const LAST4_MASK = '••••'
export const PERCENT_MASK = '•••%'
export const COUNT_MASK = '••'

export interface MoneyDisplayOptions {
  signed?: boolean
}

/**
 * Formats minor units for display while enforcing strict privacy-mode masking.
 * Never returns any digit of the real amount when privacyMode is true.
 */
export function formatMoneyDisplay(
  minor: number,
  currency: string,
  privacyMode: boolean,
  opts?: MoneyDisplayOptions
): string {
  if (privacyMode) return PRIVACY_MASK
  const formatted = formatMinor(minor, currency)
  if (opts?.signed && minor > 0) {
    return `+${formatted}`
  }
  return formatted
}

/**
 * Masks sensitive free-text fields (memos, merchants, notes) in privacy mode.
 */
export function maskText(
  text: string | null | undefined,
  privacyMode: boolean,
  emptyFallback = ''
): string {
  const trimmed = (text ?? '').trim()
  if (trimmed.length === 0) return emptyFallback
  if (privacyMode) return PRIVACY_MASK
  return trimmed
}

/**
 * Formats a card's last 4 digits, masking them when privacy mode is active.
 */
export function maskLast4(last4: string | null | undefined, privacyMode: boolean): string {
  const trimmed = (last4 ?? '').trim()
  if (trimmed.length === 0) return ''
  if (privacyMode) return LAST4_MASK
  return `••${trimmed}`
}

/**
 * Formats basis-point percentage text, masking the percentage in privacy mode.
 */
export function maskPercent(bps: number, privacyMode: boolean, fractionDigits = 1): string {
  if (privacyMode) return PERCENT_MASK
  return bpsToPercentText(bps, fractionDigits)
}

/**
 * Returns a visual progress bar width (0..100). Always 0 in privacy mode so bar geometry
 * cannot leak credit utilization or spend totals.
 */
export function maskProgressWidth(bps: number, privacyMode: boolean): number {
  if (privacyMode) return 0
  if (!Number.isFinite(bps) || bps <= 0) return 0
  return Math.min(100, Math.round((bps / 100) * 10) / 10)
}

export function maskCount(count: number, privacyMode: boolean): string {
  if (privacyMode) return COUNT_MASK
  return String(count)
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000))
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}
