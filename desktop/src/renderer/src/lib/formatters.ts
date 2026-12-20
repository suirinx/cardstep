import { t, type I18nKey } from '@shared/i18n'
import type {
  AppLocale,
  CardView,
  CurrencyTotals,
  StatementStatus,
  ThemePreference,
  TxType
} from '@shared/types'

export function resolveTheme(pref: ThemePreference): 'dark' | 'light' {
  if (pref === 'dark' || pref === 'light') return pref
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
  }
  return 'dark'
}

export function txTypeLabelKey(txType: TxType): I18nKey {
  switch (txType) {
    case 'spend':
      return 'ledger.txTypeSpend'
    case 'refund':
      return 'ledger.txTypeRefund'
    case 'fee':
      return 'ledger.txTypeFee'
    case 'interest':
      return 'ledger.txTypeInterest'
    case 'repayment':
      return 'ledger.txTypeRepayment'
    case 'statement_adjustment':
      return 'ledger.txTypeAdjustment'
  }
}

export function categoryLabelKey(category: string): I18nKey {
  switch (category) {
    case 'dining':
      return 'ledger.catDining'
    case 'groceries':
      return 'ledger.catGroceries'
    case 'shopping':
      return 'ledger.catShopping'
    case 'travel':
      return 'ledger.catTravel'
    case 'transport':
      return 'ledger.catTransport'
    case 'utilities':
      return 'ledger.catUtilities'
    case 'entertainment':
      return 'ledger.catEntertainment'
    case 'health':
      return 'ledger.catHealth'
    case 'education':
      return 'ledger.catEducation'
    case 'digital':
      return 'ledger.catDigital'
    case 'other':
      return 'ledger.catOther'
    default:
      return 'ledger.catGeneral'
  }
}

export function statementStatusLabelKey(status: StatementStatus): I18nKey {
  switch (status) {
    case 'open':
      return 'ledger.stmtStatusOpen'
    case 'partial':
      return 'ledger.stmtStatusPartial'
    case 'paid':
      return 'ledger.stmtStatusPaid'
    case 'overdue':
      return 'ledger.stmtStatusOverdue'
  }
}

export function sortTotalsByPrimary(totals: CurrencyTotals[]): CurrencyTotals[] {
  return [...totals].sort((a, b) => {
    if (b.cardCount !== a.cardCount) return b.cardCount - a.cardCount
    if (a.currency === 'CNY') return -1
    if (b.currency === 'CNY') return 1
    return a.currency.localeCompare(b.currency)
  })
}

export function formatDueCountdown(daysUntilDue: number, locale: AppLocale): string {
  if (daysUntilDue < 0) {
    return t(locale, 'common.daysOverdue', { n: Math.abs(daysUntilDue) })
  }
  if (daysUntilDue === 0) {
    return t(locale, 'common.dueToday')
  }
  return t(locale, 'common.daysLeft', { n: daysUntilDue })
}

export function defaultStatementDatesForCard(
  card: CardView | undefined,
  today: string
): { cycleMonth: string; statementDate: string; dueDate: string } {
  if (card) {
    const stmtDate = card.cycle.lastStatementDate || card.cycle.nextStatementDate || today
    const dueDate = card.cycle.lastStatementDueDate || card.cycle.upcomingDueDate || today
    return {
      cycleMonth: stmtDate.slice(0, 7),
      statementDate: stmtDate,
      dueDate
    }
  }
  return {
    cycleMonth: today.slice(0, 7),
    statementDate: today,
    dueDate: today
  }
}

export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value.trim())
}

export function isYearMonth(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value.trim())
}
