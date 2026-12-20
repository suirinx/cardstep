import { describe, expect, it } from 'vitest'
import { CURRENCIES, PRIVACY_CANARY } from '@shared/types'
import {
  COUNT_MASK,
  formatBytes,
  formatCountdown,
  formatMoneyDisplay,
  LAST4_MASK,
  maskCount,
  maskLast4,
  maskPercent,
  maskProgressWidth,
  maskText,
  PERCENT_MASK,
  PRIVACY_MASK
} from '@renderer/lib/privacy'

describe('privacy mode formatters & canary 8362517 guard', () => {
  const canaryMinor = Number(PRIVACY_CANARY) // 8362517 -> ¥83,625.17 or JP¥8,362,517
  const canaryScaledMinor = canaryMinor * 100 // 836251700 -> ¥8,362,517.00

  it('masks every currency amount completely when privacyMode is on', () => {
    for (const currency of CURRENCIES) {
      const hiddenSmall = formatMoneyDisplay(canaryMinor, currency, true)
      const hiddenLarge = formatMoneyDisplay(canaryScaledMinor, currency, true, { signed: true })
      const hiddenNeg = formatMoneyDisplay(-canaryMinor, currency, true)

      for (const out of [hiddenSmall, hiddenLarge, hiddenNeg]) {
        expect(out).toBe(PRIVACY_MASK)
        expect(out).not.toContain(PRIVACY_CANARY)
        expect(out).not.toMatch(/\d/)
      }
    }
  })

  it('formats exact unmasked money when privacyMode is off', () => {
    expect(formatMoneyDisplay(canaryMinor, 'CNY', false)).toBe('¥83,625.17')
    expect(formatMoneyDisplay(canaryScaledMinor, 'CNY', false)).toBe('¥8,362,517.00')
    expect(formatMoneyDisplay(canaryMinor, 'JPY', false)).toBe('JP¥8,362,517')
    expect(formatMoneyDisplay(12500, 'USD', false, { signed: true })).toBe('+$125.00')
  })

  it('masks card memos, merchants, and notes containing canary 8362517', () => {
    const memo = `VIP lounge benefit ref ${PRIVACY_CANARY}`
    const merchant = `Merchant-${PRIVACY_CANARY}`
    const note = `Note ${PRIVACY_CANARY} paid`

    for (const raw of [memo, merchant, note]) {
      const masked = maskText(raw, true)
      expect(masked).toBe(PRIVACY_MASK)
      expect(masked).not.toContain(PRIVACY_CANARY)
      expect(maskText(raw, false)).toBe(raw)
    }

    expect(maskText('   ', true, '—')).toBe('—')
    expect(maskText('', true)).toBe('')
  })

  it('masks card last4 digits completely in privacy mode', () => {
    const last4 = PRIVACY_CANARY.slice(-4) // 2517
    const hidden = maskLast4(last4, true)
    expect(hidden).toBe(LAST4_MASK)
    expect(hidden).not.toContain(last4)
    expect(hidden).not.toMatch(/\d/)

    expect(maskLast4(last4, false)).toBe(`••${last4}`)
    expect(maskLast4('', true)).toBe('')
  })

  it('masks utilization percentages and progress widths in privacy mode', () => {
    expect(maskPercent(8362, true)).toBe(PERCENT_MASK)
    expect(maskPercent(8362, true)).not.toMatch(/\d/)
    expect(maskPercent(8362, false)).toBe('83.6%')

    expect(maskProgressWidth(8362, true)).toBe(0)
    expect(maskProgressWidth(8362, false)).toBe(83.6)
    expect(maskProgressWidth(15000, false)).toBe(100)
  })

  it('masks counts and formats utility values cleanly', () => {
    expect(maskCount(8362517, true)).toBe(COUNT_MASK)
    expect(maskCount(8362517, true)).not.toContain(PRIVACY_CANARY)
    expect(maskCount(12, false)).toBe('12')

    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2.0 KB')
    expect(formatCountdown(299_100)).toBe('05:00')
    expect(formatCountdown(0)).toBe('00:00')

    // D-3: backup filenames, sizes, timestamps, and swipe counts never leak canary 8362517 in privacy mode
    const canaryBackupName = `cardstep-${PRIVACY_CANARY}.csbackup`
    const maskedBackupName = maskText(canaryBackupName, true)
    expect(maskedBackupName).toBe(PRIVACY_MASK)
    expect(maskedBackupName).not.toContain(PRIVACY_CANARY)

    const maskedTimestamp = maskText('2026-12-20T19:37:52.000Z', true)
    expect(maskedTimestamp).toBe(PRIVACY_MASK)
    expect(maskedTimestamp).not.toMatch(/\d/)

    expect(maskProgressWidth(5000, true)).toBe(0)
    expect(maskCount(6, true)).toBe(COUNT_MASK)
  })
})
