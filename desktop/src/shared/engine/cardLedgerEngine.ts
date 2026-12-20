// Pure credit card ledger, statement overpayment guard, installment, annual-fee and alert engine.
// Matches docs/CARDSTEP_V1_CONTRACT.md §2 verbatim (exact integer minor-unit arithmetic).
import {
  CREDIT_TX_TYPES,
  DEBIT_TX_TYPES,
  type AnnualFeeProgress,
  type CardMetrics,
  type CardStatement,
  type CardTransaction,
  type CardView,
  type CategoryBucket,
  type CreditCard,
  type CurrencyCode,
  type CurrencyTotals,
  type DashboardSnapshot,
  type DueAlert,
  type InstallmentPlan,
  type InstallmentProgress,
  type InstallmentView,
  type MonthlyBucket,
  type ReminderDismissal,
  type StatementStatus,
  type StatementView
} from '../types'
import { computeCycleInfo, rankGracePicks } from './cycleEngine'
import { addMonths, addYears, diffDays, formatYm, isValidIsoDate, parseYm, ymOf } from './dates'

const DEBIT_SET = new Set<string>(DEBIT_TX_TYPES)
const CREDIT_SET = new Set<string>(CREDIT_TX_TYPES)

/** Returns the set of transaction IDs that have been reversed by another row. */
export function collectReversedTxIds(transactions: readonly CardTransaction[]): Set<string> {
  const reversed = new Set<string>()
  for (const tx of transactions) {
    if (tx.reversesTxId !== null) {
      reversed.add(tx.reversesTxId)
    }
  }
  return reversed
}

/**
 * Active transactions exclude BOTH reversed original rows AND reversal rows themselves,
 * preserving an immutable audit trail without affecting totals.
 */
export function filterActiveTransactions(
  transactions: readonly CardTransaction[],
  reversedIds: ReadonlySet<string> = collectReversedTxIds(transactions)
): CardTransaction[] {
  return transactions.filter((tx) => tx.reversesTxId === null && !reversedIds.has(tx.id))
}

/** Exact BigInt conservation check for repaying a statement. */
export function checkStatementOverpayment(
  statement: Pick<CardStatement, 'statementTotalMinor' | 'paidMinor'>,
  repayAmountMinor: number
): { ok: true; remainingAfterMinor: number } | { ok: false; remainingBeforeMinor: number } {
  const total = BigInt(Math.trunc(statement.statementTotalMinor))
  const paid = BigInt(Math.trunc(statement.paidMinor))
  const repay = BigInt(Math.trunc(repayAmountMinor))
  const remaining = total > paid ? total - paid : 0n
  if (repay > remaining) {
    return { ok: false, remainingBeforeMinor: Number(remaining) }
  }
  return { ok: true, remainingAfterMinor: Number(remaining - repay) }
}

/** Derives display status (`open` | `partial` | `paid` | `overdue`) for `today`. */
export function deriveStatementStatus(
  statement: Pick<CardStatement, 'statementTotalMinor' | 'paidMinor' | 'dueDate'>,
  today: string
): StatementStatus {
  if (statement.paidMinor >= statement.statementTotalMinor) return 'paid'
  if (today > statement.dueDate) return 'overdue'
  if (statement.paidMinor > 0) return 'partial'
  return 'open'
}

export function computeCardMetrics(
  card: Pick<CreditCard, 'id' | 'creditLimitMinor'>,
  activeCardTxs: readonly CardTransaction[],
  cardStatements: readonly CardStatement[]
): CardMetrics {
  let debit = 0n
  let credit = 0n

  for (const tx of activeCardTxs) {
    const amt = BigInt(Math.trunc(tx.amountMinor))
    if (DEBIT_SET.has(tx.txType)) {
      debit += amt
    } else if (CREDIT_SET.has(tx.txType)) {
      credit += amt
    }
  }

  const txNetDebt = debit > credit ? debit - credit : 0n

  let openStmtRem = 0n
  for (const stmt of cardStatements) {
    if (stmt.status === 'paid') continue
    const tot = BigInt(Math.trunc(stmt.statementTotalMinor))
    const paid = BigInt(Math.trunc(stmt.paidMinor))
    if (tot > paid) {
      openStmtRem += tot - paid
    }
  }

  const effectiveUsed = txNetDebt > openStmtRem ? txNetDebt : openStmtRem
  const limit = BigInt(Math.max(0, Math.trunc(card.creditLimitMinor)))
  const available = limit > effectiveUsed ? limit - effectiveUsed : 0n
  const utilizationBps =
    limit > 0n ? Number((effectiveUsed * 10_000n + limit / 2n) / limit) : 0

  return {
    txNetDebtMinor: Number(txNetDebt),
    openStatementsRemainingMinor: Number(openStmtRem),
    effectiveUsedMinor: Number(effectiveUsed),
    availableMinor: Number(available),
    utilizationBps,
    activeTxCount: activeCardTxs.length
  }
}

/** Resolves the rolling 12-month annual-fee window `[cycleStart, cycleEnd)` containing `today`. */
export function resolveAnnualFeeWindow(
  annualFeeCycleStart: string,
  today: string
): { cycleStart: string; cycleEnd: string } {
  if (!annualFeeCycleStart || !isValidIsoDate(annualFeeCycleStart)) {
    const year = Number(today.slice(0, 4))
    return {
      cycleStart: `${year}-01-01`,
      cycleEnd: `${year + 1}-01-01`
    }
  }

  let start = annualFeeCycleStart
  let end = addYears(start, 1)
  let guard = 0
  while (today >= end && guard < 200) {
    start = end
    end = addYears(start, 1)
    guard += 1
  }
  while (today < start && guard < 200) {
    end = start
    start = addYears(end, -1)
    guard += 1
  }
  return { cycleStart: start, cycleEnd: end }
}

export function computeAnnualFeeProgress(
  card: Pick<
    CreditCard,
    | 'annualFeeMode'
    | 'annualFeeMinor'
    | 'annualFeeTargetCount'
    | 'annualFeeTargetMinor'
    | 'annualFeeCycleStart'
    | 'annualFeeManualSwipes'
    | 'annualFeeWaived'
  >,
  activeCardTxs: readonly CardTransaction[],
  today: string
): AnnualFeeProgress {
  const { cycleStart, cycleEnd } = resolveAnnualFeeWindow(card.annualFeeCycleStart, today)
  const daysLeft = Math.max(0, diffDays(today, cycleEnd))

  let spendCount = 0
  let spendMinor = 0n
  for (const tx of activeCardTxs) {
    if (tx.txType !== 'spend') continue
    if (tx.txDate >= cycleStart && tx.txDate < cycleEnd) {
      spendCount += 1
      spendMinor += BigInt(Math.trunc(tx.amountMinor))
    }
  }

  let current = 0
  let target = 0
  if (card.annualFeeMode === 'swipe_count') {
    current = spendCount + Math.max(0, Math.trunc(card.annualFeeManualSwipes))
    target = Math.max(0, Math.trunc(card.annualFeeTargetCount))
  } else if (card.annualFeeMode === 'spend_amount') {
    current = Number(spendMinor)
    target = Math.max(0, Math.trunc(card.annualFeeTargetMinor))
  }

  const remaining = Math.max(0, target - current)
  const met =
    card.annualFeeWaived ||
    card.annualFeeMode === 'none' ||
    (target > 0 && current >= target)

  const progressBps = met
    ? 10_000
    : target > 0
      ? Math.min(10_000, Math.floor((current * 10_000) / target))
      : 0

  return {
    mode: card.annualFeeMode,
    waived: card.annualFeeWaived,
    cycleStart,
    cycleEnd,
    daysLeft,
    current,
    target,
    remaining,
    progressBps,
    met,
    feeMinor: card.annualFeeMinor
  }
}

/** Exact integer monthly principal (`>= 1` per schema CHECK constraint). */
export function computeMonthlyPrincipalMinor(
  totalPrincipalMinor: number,
  totalTerms: number
): number {
  const principal = BigInt(Math.max(1, Math.trunc(totalPrincipalMinor)))
  const terms = BigInt(Math.max(1, Math.trunc(totalTerms)))
  const floor = principal / terms
  return Number(floor > 0n ? floor : 1n)
}

export function computeInstallmentProgress(plan: InstallmentPlan): InstallmentProgress {
  const totalTerms = Math.max(1, Math.trunc(plan.totalTerms))
  const paidTerms = Math.min(totalTerms, Math.max(0, Math.trunc(plan.paidTerms)))
  const remainingTerms = Math.max(0, totalTerms - paidTerms)

  const totalPrincipal = BigInt(Math.max(0, Math.trunc(plan.totalPrincipalMinor)))
  const monthlyPrincipal = BigInt(Math.max(0, Math.trunc(plan.monthlyPrincipalMinor)))
  const paidPrincipalRaw =
    paidTerms >= totalTerms ? totalPrincipal : BigInt(paidTerms) * monthlyPrincipal
  const paidPrincipal = paidPrincipalRaw > totalPrincipal ? totalPrincipal : paidPrincipalRaw
  const remainingPrincipal =
    plan.status === 'active' && remainingTerms > 0
      ? totalPrincipal > paidPrincipal
        ? totalPrincipal - paidPrincipal
        : 0n
      : 0n

  const progressBps = Math.min(10_000, Math.floor((paidTerms * 10_000) / totalTerms))
  const nextTermMonth =
    plan.status === 'active' && remainingTerms > 0
      ? formatYm(addMonths(parseYm(plan.startMonth), paidTerms))
      : null

  let nextTermAmount = 0n
  if (plan.status === 'active' && remainingTerms > 0) {
    const fee = BigInt(Math.max(0, Math.trunc(plan.monthlyFeeMinor)))
    const termPrincipal = remainingTerms === 1 ? remainingPrincipal : monthlyPrincipal
    nextTermAmount = termPrincipal + fee
  }

  return {
    remainingTerms,
    remainingPrincipalMinor: Number(remainingPrincipal),
    paidPrincipalMinor: Number(paidPrincipal),
    progressBps,
    nextTermMonth,
    nextTermAmountMinor: Number(nextTermAmount)
  }
}

/** Scans active cards & statements to produce actionable, privacy-safe due alerts. */
export function computeDueAlerts(
  cards: readonly CardView[],
  statements: readonly StatementView[],
  dismissedKeys: ReadonlySet<string>,
  today: string
): DueAlert[] {
  const statementsByCard = new Map<string, StatementView[]>()
  for (const stmt of statements) {
    const list = statementsByCard.get(stmt.cardId) ?? []
    list.push(stmt)
    statementsByCard.set(stmt.cardId, list)
  }

  const alerts: DueAlert[] = []
  const seenKeys = new Set<string>()
  const pushAlert = (alert: DueAlert): void => {
    if (dismissedKeys.has(alert.dedupeKey) || seenKeys.has(alert.dedupeKey)) return
    seenKeys.add(alert.dedupeKey)
    alerts.push(alert)
  }

  for (const card of cards) {
    if (card.archivedAt !== null || !card.reminderEnabled) continue
    const cardStmts = statementsByCard.get(card.id) ?? []
    const remindSet = new Set(card.remindDays)
    let matchedUpcomingStmt = false

    for (const stmt of cardStmts) {
      if (stmt.remainingMinor <= 0) continue
      const days = diffDays(today, stmt.dueDate)
      if (stmt.dueDate === card.cycle.upcomingDueDate) {
        matchedUpcomingStmt = true
      }
      if (days < 0) {
        pushAlert({
          dedupeKey: `overdue:${card.id}:${stmt.dueDate}`,
          kind: 'overdue',
          cardId: card.id,
          dueDate: stmt.dueDate,
          daysUntilDue: days,
          amountMinor: stmt.remainingMinor,
          currency: card.currency
        })
      } else if (remindSet.has(days)) {
        pushAlert({
          dedupeKey: `due:${card.id}:${stmt.dueDate}:${days}`,
          kind: 'due_soon',
          cardId: card.id,
          dueDate: stmt.dueDate,
          daysUntilDue: days,
          amountMinor: stmt.remainingMinor,
          currency: card.currency
        })
      }
    }

    if (!matchedUpcomingStmt && card.metrics.effectiveUsedMinor > 0) {
      const days = card.cycle.daysUntilDue
      if (remindSet.has(days)) {
        pushAlert({
          dedupeKey: `due:${card.id}:${card.cycle.upcomingDueDate}:${days}`,
          kind: 'due_soon',
          cardId: card.id,
          dueDate: card.cycle.upcomingDueDate,
          daysUntilDue: days,
          amountMinor: card.metrics.effectiveUsedMinor,
          currency: card.currency
        })
      }
    }

    if (card.cycle.daysUntilStatement === 0) {
      pushAlert({
        dedupeKey: `stmt:${card.id}:${card.cycle.nextStatementDate}`,
        kind: 'statement_today',
        cardId: card.id,
        dueDate: card.cycle.nextStatementDate,
        daysUntilDue: 0,
        amountMinor: card.metrics.effectiveUsedMinor,
        currency: card.currency
      })
    }
  }

  const kindOrder = { overdue: 0, due_soon: 1, statement_today: 2 } as const
  alerts.sort((a, b) => {
    if (kindOrder[a.kind] !== kindOrder[b.kind]) return kindOrder[a.kind] - kindOrder[b.kind]
    if (a.daysUntilDue !== b.daysUntilDue) return a.daysUntilDue - b.daysUntilDue
    return a.cardId < b.cardId ? -1 : a.cardId > b.cardId ? 1 : 0
  })

  return alerts
}

export function computeMonthlyBreakdown(
  activeTxs: readonly CardTransaction[],
  today: string,
  monthCount = 12
): MonthlyBucket[] {
  const endYm = ymOf(today)
  const startMonth = formatYm(addMonths(endYm, -(monthCount - 1)))
  const endMonth = formatYm(endYm)

  const buckets = new Map<
    string,
    {
      month: string
      currency: CurrencyCode
      spend: bigint
      refund: bigint
      feeInterest: bigint
      repayment: bigint
      txCount: number
    }
  >()

  for (const tx of activeTxs) {
    const month = tx.txDate.slice(0, 7)
    if (month < startMonth || month > endMonth) continue
    const key = `${month}:${tx.currency}`
    const cur = buckets.get(key) ?? {
      month,
      currency: tx.currency,
      spend: 0n,
      refund: 0n,
      feeInterest: 0n,
      repayment: 0n,
      txCount: 0
    }
    const amt = BigInt(Math.trunc(tx.amountMinor))
    if (tx.txType === 'spend') cur.spend += amt
    else if (tx.txType === 'refund') cur.refund += amt
    else if (tx.txType === 'fee' || tx.txType === 'interest') cur.feeInterest += amt
    else if (tx.txType === 'repayment') cur.repayment += amt
    cur.txCount += 1
    buckets.set(key, cur)
  }

  return [...buckets.values()]
    .map((b) => ({
      month: b.month,
      currency: b.currency,
      spendMinor: Number(b.spend),
      refundMinor: Number(b.refund),
      netSpendMinor: Number(b.spend > b.refund ? b.spend - b.refund : 0n),
      feeInterestMinor: Number(b.feeInterest),
      repaymentMinor: Number(b.repayment),
      txCount: b.txCount
    }))
    .sort((a, b) =>
      a.month !== b.month
        ? a.month < b.month
          ? -1
          : 1
        : a.currency < b.currency
          ? -1
          : a.currency > b.currency
            ? 1
            : 0
    )
}

export function computeCategoryBreakdown(
  activeTxs: readonly CardTransaction[]
): CategoryBucket[] {
  const map = new Map<
    string,
    { category: string; currency: CurrencyCode; spend: bigint; refund: bigint; txCount: number }
  >()
  for (const tx of activeTxs) {
    if (tx.txType !== 'spend' && tx.txType !== 'refund') continue
    const key = `${tx.category}:${tx.currency}`
    const cur = map.get(key) ?? {
      category: tx.category,
      currency: tx.currency,
      spend: 0n,
      refund: 0n,
      txCount: 0
    }
    const amt = BigInt(Math.trunc(tx.amountMinor))
    if (tx.txType === 'spend') cur.spend += amt
    else cur.refund += amt
    cur.txCount += 1
    map.set(key, cur)
  }

  return [...map.values()]
    .map((b) => ({
      category: b.category,
      currency: b.currency,
      netSpendMinor: Number(b.spend > b.refund ? b.spend - b.refund : 0n),
      txCount: b.txCount
    }))
    .filter((b) => b.netSpendMinor > 0)
    .sort((a, b) => b.netSpendMinor - a.netSpendMinor)
}

export interface SnapshotInput {
  cards: readonly CreditCard[]
  transactions: readonly CardTransaction[]
  statements: readonly CardStatement[]
  installments: readonly InstallmentPlan[]
  dismissals: readonly ReminderDismissal[]
  today: string
}

export function buildDashboardSnapshot(input: SnapshotInput): DashboardSnapshot {
  const { cards, transactions, statements, installments, dismissals, today } = input
  const reversedIds = collectReversedTxIds(transactions)
  const activeTxs = filterActiveTransactions(transactions, reversedIds)

  const activeTxsByCard = new Map<string, CardTransaction[]>()
  for (const tx of activeTxs) {
    const list = activeTxsByCard.get(tx.cardId) ?? []
    list.push(tx)
    activeTxsByCard.set(tx.cardId, list)
  }

  const statementsByCard = new Map<string, CardStatement[]>()
  for (const stmt of statements) {
    const list = statementsByCard.get(stmt.cardId) ?? []
    list.push(stmt)
    statementsByCard.set(stmt.cardId, list)
  }

  const cardViews: CardView[] = cards.map((card) => {
    const cardTxs = activeTxsByCard.get(card.id) ?? []
    const cardStmts = statementsByCard.get(card.id) ?? []
    return {
      ...card,
      metrics: computeCardMetrics(card, cardTxs, cardStmts),
      cycle: computeCycleInfo(card.billingDay, card.dueDay, today),
      annualFee: computeAnnualFeeProgress(card, cardTxs, today)
    }
  })

  const cardById = new Map(cardViews.map((c) => [c.id, c]))

  const statementViews: StatementView[] = statements.map((stmt) => ({
    ...stmt,
    displayStatus: deriveStatementStatus(stmt, today),
    remainingMinor: Math.max(0, stmt.statementTotalMinor - stmt.paidMinor)
  }))

  const installmentViews: InstallmentView[] = installments.map((plan) => ({
    ...plan,
    progress: computeInstallmentProgress(plan)
  }))

  const totalsMap = new Map<
    CurrencyCode,
    {
      currency: CurrencyCode
      cardCount: number
      limit: bigint
      used: bigint
      available: bigint
      instRemaining: bigint
      instMonthly: bigint
    }
  >()

  for (const card of cardViews) {
    if (card.archivedAt !== null) continue
    const entry = totalsMap.get(card.currency) ?? {
      currency: card.currency,
      cardCount: 0,
      limit: 0n,
      used: 0n,
      available: 0n,
      instRemaining: 0n,
      instMonthly: 0n
    }
    entry.cardCount += 1
    entry.limit += BigInt(Math.max(0, card.creditLimitMinor))
    entry.used += BigInt(Math.max(0, card.metrics.effectiveUsedMinor))
    entry.available += BigInt(Math.max(0, card.metrics.availableMinor))
    totalsMap.set(card.currency, entry)
  }

  for (const inst of installmentViews) {
    if (inst.status !== 'active') continue
    const card = cardById.get(inst.cardId)
    if (!card || card.archivedAt !== null) continue
    const entry = totalsMap.get(card.currency)
    if (!entry) continue
    entry.instRemaining += BigInt(Math.max(0, inst.progress.remainingPrincipalMinor))
    entry.instMonthly += BigInt(Math.max(0, inst.progress.nextTermAmountMinor))
  }

  const totals: CurrencyTotals[] = [...totalsMap.values()]
    .map((e) => ({
      currency: e.currency,
      cardCount: e.cardCount,
      totalLimitMinor: Number(e.limit),
      totalUsedMinor: Number(e.used),
      totalAvailableMinor: Number(e.available),
      utilizationBps: e.limit > 0n ? Number((e.used * 10_000n + e.limit / 2n) / e.limit) : 0,
      installmentRemainingMinor: Number(e.instRemaining),
      installmentMonthlyMinor: Number(e.instMonthly)
    }))
    .sort((a, b) =>
      b.cardCount !== a.cardCount
        ? b.cardCount - a.cardCount
        : a.currency < b.currency
          ? -1
          : 1
    )

  const gracePicks = rankGracePicks(
    cardViews.map((card) => ({ card, availableMinor: card.metrics.availableMinor })),
    today
  )

  const dismissedSet = new Set(dismissals.map((d) => d.dedupeKey))
  const dueAlerts = computeDueAlerts(cardViews, statementViews, dismissedSet, today)

  return {
    today,
    cards: cardViews,
    statements: statementViews,
    installments: installmentViews,
    totalTransactionCount: transactions.length,
    totals,
    gracePicks,
    dueAlerts,
    monthly: computeMonthlyBreakdown(activeTxs, today),
    categories: computeCategoryBreakdown(activeTxs)
  }
}
