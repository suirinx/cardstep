import type { ErrorCode } from '../ipc'
import type { AppLocale } from '../types'
import { en } from './en'
import { zhCN, type Dictionary, type I18nKey } from './zh-CN'

export { zhCN, en }
export type { Dictionary, I18nKey }

export const DICTIONARIES: Record<AppLocale, Dictionary> = {
  'zh-CN': zhCN,
  en
}

export function t(
  locale: AppLocale,
  key: I18nKey,
  vars?: Record<string, string | number>
): string {
  const dict = DICTIONARIES[locale] ?? zhCN
  let template = dict[key] ?? zhCN[key] ?? key
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      template = template.replaceAll(`{${k}}`, String(v))
    }
  }
  return template
}

const ERROR_KEY_MAP: Record<ErrorCode, I18nKey> = {
  VALIDATION_ERROR: 'error.VALIDATION_ERROR',
  NOT_FOUND: 'error.NOT_FOUND',
  OVERPAYMENT_ERROR: 'error.OVERPAYMENT_ERROR',
  ALREADY_REVERSED: 'error.ALREADY_REVERSED',
  LOCKED: 'error.LOCKED',
  READ_ONLY: 'error.READ_ONLY',
  PIN_INVALID: 'error.PIN_INVALID',
  PIN_LOCKOUT: 'error.PIN_LOCKOUT',
  BAD_PASSPHRASE: 'error.BAD_PASSPHRASE',
  INVALID_FILE: 'error.INVALID_FILE',
  CANCELLED: 'error.CANCELLED',
  HTTPS_REQUIRED: 'error.HTTPS_REQUIRED',
  NETWORK_ERROR: 'error.NETWORK_ERROR',
  AUTH_FAILED: 'error.AUTH_FAILED',
  REMOTE_BUSY: 'error.REMOTE_BUSY',
  REMOTE_CONFLICT: 'error.REMOTE_CONFLICT',
  NOT_CONFIGURED: 'error.NOT_CONFIGURED',
  OVERWRITE_CONFIRMATION_REQUIRED: 'error.OVERWRITE_CONFIRMATION_REQUIRED',
  SECURE_STORAGE_UNAVAILABLE: 'error.SECURE_STORAGE_UNAVAILABLE',
  CHECKSUM_MISMATCH: 'error.CHECKSUM_MISMATCH',
  NO_UPDATE: 'error.NO_UPDATE',
  INTERNAL_ERROR: 'error.INTERNAL_ERROR'
}

export function translateError(locale: AppLocale, code: ErrorCode): string {
  return t(locale, ERROR_KEY_MAP[code] ?? 'error.INTERNAL_ERROR')
}
