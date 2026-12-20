import { describe, expect, it } from 'vitest'
import {
  computeCycleInfo,
  computePurchaseGrace,
  dueDateForStatement,
  rankGracePicks
} from '../../src/shared/engine/cycleEngine'
import { clampedDate, diffDays, isLeapYear } from '../../src/shared/engine/dates'

describe('cycleEngine — month-end clamping, cross-month cycles & grace-period advisor', () => {
  it('clamps month-end billing/due days accurately across common and leap years', () => {
    expect(isLeapYear(2024)).toBe(true)
    expect(isLeapYear(2025)).toBe(false)
    expect(isLeapYear(2000)).toBe(true)
    expect(isLeapYear(1900)).toBe(false)

    expect(clampedDate({ year: 2025, month: 2 }, 31)).toBe('2025-02-28')
    expect(clampedDate({ year: 2024, month: 2 }, 31)).toBe('2024-02-29')
    expect(clampedDate({ year: 2026, month: 4 }, 31)).toBe('2026-04-30')
    expect(clampedDate({ year: 2026, month: 1 }, 31)).toBe('2026-01-31')
  })

  it('handles cross-month dueDay < billingDay vs same-month dueDay >= billingDay', () => {
    // Billing day 25, due day 13 -> next month's 13th
    expect(dueDateForStatement({ year: 2026, month: 12 }, 25, 13)).toBe('2027-01-13')
    // Billing day 5, due day 25 -> same month's 25th
    expect(dueDateForStatement({ year: 2026, month: 12 }, 5, 25)).toBe('2026-12-25')
    // Billing day 31, due day 30 -> cross-month into Feb 28 (common) / Feb 29 (leap)
    expect(dueDateForStatement({ year: 2025, month: 1 }, 31, 30)).toBe('2025-02-28')
    expect(dueDateForStatement({ year: 2024, month: 1 }, 31, 30)).toBe('2024-02-29')
  })

  it('computes exact cycle dates and upcoming due countdown', () => {
    // Card: billing 10, due 28 (same month). Today 2026-03-15 -> last stmt Mar 10 due Mar 28 (13d left)
    const c1 = computeCycleInfo(10, 28, '2026-03-15')
    expect(c1.lastStatementDate).toBe('2026-03-10')
    expect(c1.lastStatementDueDate).toBe('2026-03-28')
    expect(c1.nextStatementDate).toBe('2026-04-10')
    expect(c1.upcomingDueDate).toBe('2026-03-28')
    expect(c1.daysUntilDue).toBe(13)
    expect(c1.daysUntilStatement).toBe(26)

    // Cross-month card: billing 20, due 8. Today 2026-03-05 -> last stmt Feb 20 due Mar 08 (3d left)
    const c2 = computeCycleInfo(20, 8, '2026-03-05')
    expect(c2.lastStatementDate).toBe('2026-02-20')
    expect(c2.lastStatementDueDate).toBe('2026-03-08')
    expect(c2.upcomingDueDate).toBe('2026-03-08')
    expect(c2.daysUntilDue).toBe(3)
    expect(c2.nextStatementDate).toBe('2026-03-20')
  })

  it('grants longest grace window the day AFTER billing day vs shortest ON billing day', () => {
    // Billing 15, due 5 (cross-month)
    const onBilling = computePurchaseGrace(15, 5, '2026-03-15')
    expect(onBilling.statementDate).toBe('2026-03-15')
    expect(onBilling.dueDate).toBe('2026-04-05')
    expect(onBilling.graceDays).toBe(21)

    const dayAfter = computePurchaseGrace(15, 5, '2026-03-16')
    expect(dayAfter.statementDate).toBe('2026-04-15')
    expect(dayAfter.dueDate).toBe('2026-05-05')
    expect(dayAfter.graceDays).toBe(diffDays('2026-03-16', '2026-05-05'))
    expect(dayAfter.graceDays).toBe(50)
  })

  it('ranks active cards by graceDays DESC then availableMinor DESC and excludes archived cards', () => {
    const picks = rankGracePicks(
      [
        {
          card: {
            id: 'card-short',
            billingDay: 20,
            dueDay: 10,
            currency: 'CNY',
            sortOrder: 0,
            archivedAt: null
          },
          availableMinor: 9_000_000
        },
        {
          card: {
            id: 'card-best-low-avail',
            billingDay: 15,
            dueDay: 5,
            currency: 'CNY',
            sortOrder: 1,
            archivedAt: null
          },
          availableMinor: 1_000_000
        },
        {
          card: {
            id: 'card-best-high-avail',
            billingDay: 15,
            dueDay: 5,
            currency: 'CNY',
            sortOrder: 2,
            archivedAt: null
          },
          availableMinor: 5_000_000
        },
        {
          card: {
            id: 'card-archived',
            billingDay: 15,
            dueDay: 9,
            currency: 'CNY',
            sortOrder: 3,
            archivedAt: '2026-01-01T00:00:00.000Z'
          },
          availableMinor: 9_999_999
        }
      ],
      '2026-03-16'
    )

    expect(picks.map((p) => p.cardId)).toEqual([
      'card-best-high-avail',
      'card-best-low-avail',
      'card-short'
    ])
    expect(picks[0].rank).toBe(1)
    expect(picks[0].graceDays).toBe(50)
    expect(picks[1].rank).toBe(2)
    expect(picks[1].graceDays).toBe(50)
    expect(picks[2].rank).toBe(3)
    expect(picks[2].graceDays).toBe(25)
  })
})
