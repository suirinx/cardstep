// Exact integer minor-unit money helpers (no floating point on the parse path).
import type { CurrencyCode } from './types'

export function currencyDecimals(currency: string): number {
  return currency === 'JPY' ? 0 : 2
}

const SYMBOLS: Record<CurrencyCode, string> = {
  CNY: '¥',
  USD: '$',
  HKD: 'HK$',
  EUR: '€',
  GBP: '£',
  JPY: 'JP¥'
}

export function currencySymbol(currency: string): string {
  return SYMBOLS[currency as CurrencyCode] ?? `${currency} `
}

function groupThousands(intDigits: string): string {
  return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/** Formats minor units as a grouped major-unit string without symbol, e.g. 123456 CNY -> "1,234.56". */
export function formatMinorPlain(minor: number, currency: string): string {
  if (!Number.isFinite(minor)) return '0'
  const decimals = currencyDecimals(currency)
  const negative = minor < 0
  const abs = BigInt(Math.abs(Math.trunc(minor)))
  const base = 10n ** BigInt(decimals)
  const intPart = (abs / base).toString()
  const fracPart = decimals > 0 ? (abs % base).toString().padStart(decimals, '0') : ''
  const body = decimals > 0 ? `${groupThousands(intPart)}.${fracPart}` : groupThousands(intPart)
  return negative ? `-${body}` : body
}

/** Formats minor units with currency symbol, e.g. 123456 CNY -> "¥1,234.56". */
export function formatMinor(minor: number, currency: string): string {
  const plain = formatMinorPlain(minor, currency)
  const symbol = currencySymbol(currency)
  return plain.startsWith('-') ? `-${symbol}${plain.slice(1)}` : `${symbol}${plain}`
}

/**
 * Parses a user-entered major-unit amount into exact minor units.
 * Accepts digits, optional thousands commas and at most `decimals` fraction digits.
 * Returns null for invalid input. Never uses floating point.
 */
export function parseMajorToMinor(text: string, currency: string): number | null {
  const decimals = currencyDecimals(currency)
  const cleaned = text.trim().replace(/[,\s，]/g, '').replace(/^[¥$€£]|^HK\$|^JP¥/, '')
  if (cleaned.length === 0) return null
  const re = decimals > 0 ? new RegExp(`^(\\d+)(?:\\.(\\d{0,${decimals}}))?$`) : /^(\d+)$/
  const m = re.exec(cleaned)
  if (!m) return null
  const intPart = BigInt(m[1])
  const fracRaw = decimals > 0 ? (m[2] ?? '') : ''
  const frac = decimals > 0 ? BigInt(fracRaw.padEnd(decimals, '0') || '0') : 0n
  const value = intPart * 10n ** BigInt(decimals) + frac
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return Number(value)
}

/** Converts minor units back to an editable major-unit string (no grouping), e.g. 123456 -> "1234.56". */
export function minorToInput(minor: number, currency: string): string {
  return formatMinorPlain(minor, currency).replace(/,/g, '')
}

export const PRIVACY_MASK = '••••••'

export function bpsToPercentText(bps: number, fractionDigits = 1): string {
  const value = bps / 100
  return `${value.toFixed(fractionDigits)}%`
}
