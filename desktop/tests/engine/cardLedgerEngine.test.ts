import { describe, expect, it } from 'vitest'
import {
  buildDashboardSnapshot,
  checkStatementOverpayment,
  computeAnnualFeeProgress,
  computeCardMetrics,
  computeInstallmentProgress,
  computeMonthlyPrincipalMinor
} from '../../src/shared/engine/cardLedgerEngine'
import { currencyDecimals, formatMinor, parseMajorToMinor } from '../../src/shared/money'
import type {
  CardStatement,
  CardTransaction,
  CreditCard,
  InstallmentPlan
} from '../../src/shared/types'

const TS = '2026-03-01T00:00:00.000Z'

function makeCard(overrides: Partial<CreditCard> = {}): CreditCard {
  return {
    id: 'c1',
    name: 'Gold Card',
    issuer: 'Bank A',
    last4: '4321',
    currency: 'CNY',
    creditLimitMinor: 5_000_000, // ¥50,000.00
    billingDay: 10,
    dueDay: 28,
    repayMode: 'manual',
    remindDays: [3, 1, 0],
    reminderEnabled: true,
    annualFeeMode: 'none',
    annualFeeMinor: 0,
    annualFeeTargetCount: 0,
    annualFeeTargetMinor: 0,
    annualFeeCycleStart: '',
    annualFeeManualSwipes: 0,
    annualFeeWaived: false,
    accentColor: '#D6B872',
    memo: '',
    sortOrder: 0,
    archivedAt: null,
    createdAt: TS,
    updatedAt: TS,
    ...overrides
  }
}

describe('cardLedgerEngine & money — exact minor units, reversals, overpayment & installments', () => {
  it('handles JPY (0 decimals) and CNY/USD (2 decimals) with zero floating-point drift', () => {
    expect(currencyDecimals('JPY')).toBe(0)
    expect(currencyDecimals('CNY')).toBe(2)
    expect(currencyDecimals('USD')).toBe(2)

    expect(parseMajorToMinor('83,625.17', 'CNY')).toBe(8_362_517)
    expect(formatMinor(8_362_517, 'CNY')).toBe('¥83,625.17')
    expect(parseMajorToMinor('12500', 'JPY')).toBe(12500)
    expect(parseMajorToMinor('12500.5', 'JPY')).toBeNull()
    expect(formatMinor(12500, 'JPY')).toBe('JP¥12,500')
    expect(parseMajorToMinor('19.99', 'USD')).toBe(1999)
    expect(parseMajorToMinor('19.999', 'USD')).toBeNull()
  })

  it('excludes reversed transactions and reversal rows while honoring max(txDebt, openStmtRemaining)', () => {
    const card = makeCard({ creditLimitMinor: 1_000_000 })
    const txs: CardTransaction[] = [
      {
        id: 'tx1',
        cardId: 'c1',
        txType: 'spend',
        txDate: '2026-03-02',
        amountMinor: 300_000,
        currency: 'CNY',
        category: 'dining',
        merchant: 'Bistro',
        note: '',
        reversesTxId: null,
        statementId: null,
        createdAt: TS,
        updatedAt: TS
      },
      {
        id: 'tx2',
        cardId: 'c1',
        txType: 'spend',
        txDate: '2026-03-03',
        amountMinor: 200_000,
        currency: 'CNY',
        category: 'shopping',
        merchant: 'Store',
        note: '',
        reversesTxId: null,
        statementId: null,
        createdAt: TS,
        updatedAt: TS
      },
      {
        id: 'tx2-rev',
        cardId: 'c1',
        txType: 'spend',
        txDate: '2026-03-04',
        amountMinor: 200_000,
        currency: 'CNY',
        category: 'shopping',
        merchant: 'Store',
        note: 'voided',
        reversesTxId: 'tx2',
        statementId: null,
        createdAt: TS,
        updatedAt: TS
      },
      {
        id: 'tx3',
        cardId: 'c1',
        txType: 'refund',
        txDate: '2026-03-05',
        amountMinor: 50_000,
        currency: 'CNY',
        category: 'dining',
        merchant: 'Bistro',
        note: '',
        reversesTxId: null,
        statementId: null,
        createdAt: TS,
        updatedAt: TS
      }
    ]

    const snapTxFirst = buildDashboardSnapshot({
      cards: [card],
      transactions: txs,
      statements: [],
      installments: [],
      dismissals: [],
      today: '2026-03-10'
    })
    // Active net debt = 300_000 - 50_000 = 250_000 (tx2 & tx2-rev excluded!)
    expect(snapTxFirst.cards[0].metrics.txNetDebtMinor).toBe(250_000)
    expect(snapTxFirst.cards[0].metrics.effectiveUsedMinor).toBe(250_000)
    expect(snapTxFirst.cards[0].metrics.availableMinor).toBe(750_000)
    expect(snapTxFirst.cards[0].metrics.utilizationBps).toBe(2500)

    // Statement-first workflow (statement remaining 400_000 > txNetDebt 250_000)
    const stmt: CardStatement = {
      id: 's1',
      cardId: 'c1',
      cycleMonth: '2026-02',
      statementDate: '2026-02-10',
      dueDate: '2026-02-28',
      statementTotalMinor: 500_000,
      minPaymentMinor: 50_000,
      paidMinor: 100_000,
      status: 'partial',
      note: '',
      createdAt: TS,
      updatedAt: TS
    }
    const m2 = computeCardMetrics(card, [txs[0], txs[3]], [stmt])
    expect(m2.txNetDebtMinor).toBe(250_000)
    expect(m2.openStatementsRemainingMinor).toBe(400_000)
    expect(m2.effectiveUsedMinor).toBe(400_000)
    expect(m2.availableMinor).toBe(600_000)
  })

  it('enforces exact BigInt overpayment conservation guard', () => {
    expect(checkStatementOverpayment({ statementTotalMinor: 500_000, paidMinor: 200_000 }, 300_000)).toEqual({
      ok: true,
      remainingAfterMinor: 0
    })
    expect(checkStatementOverpayment({ statementTotalMinor: 500_000, paidMinor: 200_000 }, 300_001)).toEqual({
      ok: false,
      remainingBeforeMinor: 300_000
    })
  })

  it('computes annual fee waiver progress for swipe_count and spend_amount rolling cycles', () => {
    const cardSwipe = makeCard({
      annualFeeMode: 'swipe_count',
      annualFeeMinor: 60_000,
      annualFeeTargetCount: 6,
      annualFeeCycleStart: '2025-05-01',
      annualFeeManualSwipes: 2
    })
    const activeTxs: CardTransaction[] = [
      {
        id: 't-in-1',
        cardId: 'c1',
        txType: 'spend',
        txDate: '2025-06-10',
        amountMinor: 10_000,
        currency: 'CNY',
        category: 'general',
        merchant: '',
        note: '',
        reversesTxId: null,
        statementId: null,
        createdAt: TS,
        updatedAt: TS
      },
      {
        id: 't-in-2',
        cardId: 'c1',
        txType: 'spend',
        txDate: '2026-01-15',
        amountMinor: 25_000,
        currency: 'CNY',
        category: 'general',
        merchant: '',
        note: '',
        reversesTxId: null,
        statementId: null,
        createdAt: TS,
        updatedAt: TS
      },
      {
        id: 't-out',
        cardId: 'c1',
        txType: 'spend',
        txDate: '2025-04-30', // before cycle start
        amountMinor: 99_900,
        currency: 'CNY',
        category: 'general',
        merchant: '',
        note: '',
        reversesTxId: null,
        statementId: null,
        createdAt: TS,
        updatedAt: TS
      }
    ]

    const progSwipe = computeAnnualFeeProgress(cardSwipe, activeTxs, '2026-03-01')
    expect(progSwipe.cycleStart).toBe('2025-05-01')
    expect(progSwipe.cycleEnd).toBe('2026-05-01')
    expect(progSwipe.current).toBe(4) // 2 active spends + 2 manual
    expect(progSwipe.remaining).toBe(2)
    expect(progSwipe.met).toBe(false)

    const cardSpend = makeCard({
      annualFeeMode: 'spend_amount',
      annualFeeMinor: 360_000,
      annualFeeTargetMinor: 30_000,
      annualFeeCycleStart: '2025-05-01'
    })
    const progSpend = computeAnnualFeeProgress(cardSpend, activeTxs, '2026-03-01')
    expect(progSpend.current).toBe(35_000)
    expect(progSpend.met).toBe(true)
    expect(progSpend.progressBps).toBe(10_000)
  })

  it('computes installment remaining principal and final-term rounding remainder accurately', () => {
    const monthly = computeMonthlyPrincipalMinor(100_000, 3) // 33333
    expect(monthly).toBe(33_333)
    const plan: InstallmentPlan = {
      id: 'i1',
      cardId: 'c1',
      title: 'Laptop',
      totalPrincipalMinor: 100_000,
      totalTerms: 3,
      paidTerms: 2,
      monthlyPrincipalMinor: monthly,
      monthlyFeeMinor: 500,
      startMonth: '2026-01',
      status: 'active',
      note: '',
      createdAt: TS,
      updatedAt: TS
    }
    const prog = computeInstallmentProgress(plan)
    expect(prog.remainingTerms).toBe(1)
    expect(prog.paidPrincipalMinor).toBe(66_666)
    expect(prog.remainingPrincipalMinor).toBe(33_334)
    expect(prog.nextTermMonth).toBe('2026-03')
    expect(prog.nextTermAmountMinor).toBe(33_834) // 33334 remainder + 500 fee
  })
})
