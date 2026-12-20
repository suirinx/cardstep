// Pure billing cycle, due countdown and Grace-Period Advisor ("今天刷哪张最划算") engine.
// Matches docs/CARDSTEP_V1_CONTRACT.md §3 verbatim.
import type { CreditCard, CycleInfo, GracePick } from '../types'
import {
  addMonths,
  clampDay,
  clampedDate,
  diffDays,
  parseDate,
  ymOf,
  type YearMonth
} from './dates'

/** Clamped statement date in `stmtYm` for a card with `billingDay` (1..31). */
export function statementDateInMonth(stmtYm: YearMonth, billingDay: number): string {
  return clampedDate(stmtYm, billingDay)
}

/**
 * Due date for the statement issued in `stmtYm`.
 * When `dueDay < billingDay`, repayment falls in the following calendar month (`stmtYm + 1`).
 */
export function dueDateForStatement(
  stmtYm: YearMonth,
  billingDay: number,
  dueDay: number
): string {
  const dueYm = dueDay < billingDay ? addMonths(stmtYm, 1) : stmtYm
  return clampedDate(dueYm, dueDay)
}

/**
 * Computes billing and repayment cycle dates relative to `today` (`YYYY-MM-DD`).
 *
 * - If `today.day <= clampedBillingDay(todayYm)`, this month's statement has not passed yet:
 *   `nextStatementYm = todayYm`, `lastStatementYm = todayYm - 1 month`.
 * - Otherwise, this month's statement has already been issued:
 *   `nextStatementYm = todayYm + 1 month`, `lastStatementYm = todayYm`.
 */
export function computeCycleInfo(
  billingDay: number,
  dueDay: number,
  today: string
): CycleInfo {
  const { day: todayDay } = parseDate(today)
  const todayYm = ymOf(today)
  const clampedTodayBilling = clampDay(todayYm, billingDay)

  const nextStmtYm = todayDay <= clampedTodayBilling ? todayYm : addMonths(todayYm, 1)
  const lastStmtYm = addMonths(nextStmtYm, -1)

  const nextStatementDate = statementDateInMonth(nextStmtYm, billingDay)
  const daysUntilStatement = diffDays(today, nextStatementDate)

  const lastStatementDate = statementDateInMonth(lastStmtYm, billingDay)
  const lastStatementDueDate = dueDateForStatement(lastStmtYm, billingDay, dueDay)
  const nextStatementDueDate = dueDateForStatement(nextStmtYm, billingDay, dueDay)

  const daysUntilLastDue = diffDays(today, lastStatementDueDate)
  const upcomingDueDate = daysUntilLastDue >= 0 ? lastStatementDueDate : nextStatementDueDate
  const upcomingDueStatementDate = daysUntilLastDue >= 0 ? lastStatementDate : nextStatementDate
  const daysUntilDue = diffDays(today, upcomingDueDate)

  return {
    nextStatementDate,
    daysUntilStatement,
    lastStatementDate,
    lastStatementDueDate,
    upcomingDueDate,
    daysUntilDue,
    upcomingDueStatementDate
  }
}

export interface PurchaseGraceResult {
  graceDays: number
  statementDate: string
  dueDate: string
}

/**
 * Computes the exact interest-free grace period for a purchase made on `today`.
 *
 * - If `today.day <= clampedBillingDay(todayYm)`: lands on THIS month's statement.
 * - If `today.day > clampedBillingDay(todayYm)`: lands on NEXT month's statement (longest grace window).
 */
export function computePurchaseGrace(
  billingDay: number,
  dueDay: number,
  today: string
): PurchaseGraceResult {
  const { day: todayDay } = parseDate(today)
  const todayYm = ymOf(today)
  const clampedTodayBilling = clampDay(todayYm, billingDay)

  const stmtYm = todayDay <= clampedTodayBilling ? todayYm : addMonths(todayYm, 1)
  const statementDate = statementDateInMonth(stmtYm, billingDay)
  const dueDate = dueDateForStatement(stmtYm, billingDay, dueDay)
  const graceDays = diffDays(today, dueDate)

  return { graceDays, statementDate, dueDate }
}

export interface GraceRankInput {
  card: Pick<CreditCard, 'id' | 'billingDay' | 'dueDay' | 'currency' | 'sortOrder' | 'archivedAt'>
  availableMinor: number
}

/**
 * Ranks all active (non-archived) cards by `graceDays DESC`, then `availableMinor DESC`,
 * then `sortOrder ASC`, then `id ASC`.
 */
export function rankGracePicks(
  inputs: readonly GraceRankInput[],
  today: string
): GracePick[] {
  const candidates = inputs
    .filter((item) => item.card.archivedAt === null)
    .map((item) => {
      const g = computePurchaseGrace(item.card.billingDay, item.card.dueDay, today)
      return {
        cardId: item.card.id,
        graceDays: g.graceDays,
        statementDate: g.statementDate,
        dueDate: g.dueDate,
        availableMinor: item.availableMinor,
        currency: item.card.currency,
        sortOrder: item.card.sortOrder
      }
    })

  candidates.sort((a, b) => {
    if (b.graceDays !== a.graceDays) return b.graceDays - a.graceDays
    if (b.availableMinor !== a.availableMinor) return b.availableMinor - a.availableMinor
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder
    return a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0
  })

  return candidates.map(({ sortOrder: _sortOrder, ...rest }, index) => ({
    ...rest,
    rank: index + 1
  }))
}
