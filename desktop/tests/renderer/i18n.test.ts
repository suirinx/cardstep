import { describe, expect, it } from 'vitest'
import { en, t, translateError, zhCN, type I18nKey } from '@shared/i18n'
import type { ErrorCode } from '@shared/ipc'

const CJK_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf\u3000-\u303f\uff00-\uffef]/
const ALLOWED_ASCII_ONLY_ZH_VALUES = new Set([
  'EN',
  'ZH',
  'CardStep',
  'WebDAV',
  'PIN',
  'QR',
  'LAN',
  'HTTPS',
  'CNY',
  'USD',
  'HKD',
  'EUR',
  'GBP',
  'JPY',
  'https://dav.example.com/cardstep/'
])

function extractPlaceholders(template: string): string[] {
  const matches = template.match(/\{[a-zA-Z0-9_]+\}/g) ?? []
  return [...new Set(matches)].sort()
}

describe('i18n dictionaries (zh-CN & en)', () => {
  const zhKeys = Object.keys(zhCN).sort()
  const enKeys = Object.keys(en).sort()

  it('keeps identical key trees across zh-CN and en', () => {
    expect(enKeys).toEqual(zhKeys)
    expect(zhKeys.length).toBeGreaterThan(150)
  })

  it('keeps identical interpolation placeholders for every key', () => {
    for (const key of zhKeys as I18nKey[]) {
      expect(extractPlaceholders(en[key]), `placeholder mismatch for ${key}`).toEqual(
        extractPlaceholders(zhCN[key])
      )
    }
  })

  it('contains zero CJK characters in en values', () => {
    const offending: Array<[string, string]> = []
    for (const key of enKeys as I18nKey[]) {
      if (CJK_REGEX.test(en[key])) {
        offending.push([key, en[key]])
      }
    }
    expect(offending).toEqual([])
  })

  it('contains zero untranslated ASCII-only sentences in zh-CN values', () => {
    const offending: Array<[string, string]> = []
    for (const key of zhKeys as I18nKey[]) {
      const value = zhCN[key].trim()
      if (CJK_REGEX.test(value)) continue
      if (ALLOWED_ASCII_ONLY_ZH_VALUES.has(value)) continue
      offending.push([key, value])
    }
    expect(offending).toEqual([])
  })

  it('interpolates variables in t()', () => {
    expect(t('zh-CN', 'overview.graceDays', { n: 50 })).toBe('50 天免息')
    expect(t('en', 'overview.graceDays', { n: 50 })).toBe('50-day grace')
  })

  it('translates every IPC ErrorCode in both locales', () => {
    const codes: ErrorCode[] = [
      'VALIDATION_ERROR',
      'NOT_FOUND',
      'OVERPAYMENT_ERROR',
      'ALREADY_REVERSED',
      'LOCKED',
      'READ_ONLY',
      'PIN_INVALID',
      'PIN_LOCKOUT',
      'BAD_PASSPHRASE',
      'INVALID_FILE',
      'CANCELLED',
      'HTTPS_REQUIRED',
      'NETWORK_ERROR',
      'AUTH_FAILED',
      'REMOTE_BUSY',
      'NOT_CONFIGURED',
      'OVERWRITE_CONFIRMATION_REQUIRED',
      'SECURE_STORAGE_UNAVAILABLE',
      'CHECKSUM_MISMATCH',
      'NO_UPDATE',
      'INTERNAL_ERROR'
    ]
    for (const code of codes) {
      const zhMsg = translateError('zh-CN', code)
      const enMsg = translateError('en', code)
      expect(CJK_REGEX.test(zhMsg), `zh error missing CJK for ${code}`).toBe(true)
      expect(CJK_REGEX.test(enMsg), `en error contains CJK for ${code}`).toBe(false)
      expect(enMsg.length).toBeGreaterThan(5)
    }
  })
})
