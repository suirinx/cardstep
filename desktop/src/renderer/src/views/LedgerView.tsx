import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import {
  BarChart3,
  Edit3,
  EyeOff,
  FileSpreadsheet,
  Plus,
  RotateCcw,
  Search,
  Trash2
} from 'lucide-react'
import { t, translateError } from '@shared/i18n'
import {
  CREDIT_TX_TYPES,
  TX_TYPES,
  type CardTransaction,
  type CurrencyCode,
  type StatementView,
  type TxType
} from '@shared/types'
import { getApi } from '../lib/api'
import { SensitiveInput } from '../components/common/SensitiveInput'
import {
  categoryLabelKey,
  sortTotalsByPrimary,
  statementStatusLabelKey,
  txTypeLabelKey
} from '../lib/formatters'
import { maskText } from '../lib/privacy'
import { useAppStore } from '../stores/useAppStore'
import { Badge, type BadgeTone } from '../components/common/Badge'
import { ConfirmDialog } from '../components/common/ConfirmDialog'
import { Modal } from '../components/common/Modal'
import { Money } from '../components/common/Money'

const StatementFormModal = lazy(() =>
  import('../components/forms/StatementFormModal').then((m) => ({ default: m.StatementFormModal }))
)
const TxFormModal = lazy(() =>
  import('../components/forms/TxFormModal').then((m) => ({ default: m.TxFormModal }))
)

function statementTone(status: StatementView['displayStatus']): BadgeTone {
  switch (status) {
    case 'paid':
      return 'success'
    case 'partial':
      return 'warning'
    case 'overdue':
      return 'danger'
    default:
      return 'gold'
  }
}

export function LedgerView() {
  const snapshot = useAppStore((s) => s.snapshot)
  const snapshotRevision = useAppStore((s) => s.snapshotRevision)
  const settings = useAppStore((s) => s.settings)
  const storage = useAppStore((s) => s.storage)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const pushToast = useAppStore((s) => s.pushToast)

  const locale = settings.locale
  const privacyMode = settings.privacyMode
  const readOnly = storage.mode === 'read_only'

  const cards = useMemo(() => snapshot?.cards ?? [], [snapshot])
  const cardById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards])
  const statements = useMemo(
    () =>
      [...(snapshot?.statements ?? [])].sort((a, b) => {
        if (b.cycleMonth !== a.cycleMonth) return b.cycleMonth.localeCompare(a.cycleMonth)
        return b.dueDate.localeCompare(a.dueDate)
      }),
    [snapshot]
  )

  const [filterCardId, setFilterCardId] = useState('')
  const [filterMonth, setFilterMonth] = useState('')
  const [filterType, setFilterType] = useState<'' | TxType>('')
  const [filterSearch, setFilterSearch] = useState('')
  const [includeReversed, setIncludeReversed] = useState(true)
  const [transactions, setTransactions] = useState<CardTransaction[]>([])
  const [loadingTx, setLoadingTx] = useState(false)

  const [txModalOpen, setTxModalOpen] = useState(false)
  const [stmtModalOpen, setStmtModalOpen] = useState(false)
  const [editingStmt, setEditingStmt] = useState<StatementView | null>(null)
  const [deletingStmt, setDeletingStmt] = useState<StatementView | null>(null)
  const [reversingTx, setReversingTx] = useState<CardTransaction | null>(null)
  const [reverseReason, setReverseReason] = useState('')
  const [reverseError, setReverseError] = useState('')
  const [busy, setBusy] = useState(false)

  const primaryCurrency: CurrencyCode = useMemo(() => {
    const sorted = sortTotalsByPrimary(snapshot?.totals ?? [])
    return sorted[0]?.currency ?? settings.defaultCurrency
  }, [snapshot?.totals, settings.defaultCurrency])

  const analyticsCurrencies = useMemo(() => {
    const set = new Set<CurrencyCode>()
    for (const m of snapshot?.monthly ?? []) set.add(m.currency)
    for (const c of snapshot?.categories ?? []) set.add(c.currency)
    if (set.size === 0) set.add(primaryCurrency)
    return Array.from(set)
  }, [snapshot?.monthly, snapshot?.categories, primaryCurrency])

  const [analyticsCurrency, setAnalyticsCurrency] = useState<CurrencyCode>(primaryCurrency)

  useEffect(() => {
    if (!analyticsCurrencies.includes(analyticsCurrency)) {
      setAnalyticsCurrency(analyticsCurrencies[0] ?? primaryCurrency)
    }
  }, [analyticsCurrencies, analyticsCurrency, primaryCurrency])

  const loadTransactions = useCallback(async () => {
    setLoadingTx(true)
    try {
      const res = await getApi().listTransactions({
        cardId: filterCardId || null,
        month: filterMonth || null,
        txType: filterType || null,
        search: filterSearch.trim() || null,
        includeReversed,
        limit: 250
      })
      if (res.ok) {
        setTransactions(res.data)
      }
    } finally {
      setLoadingTx(false)
    }
  }, [filterCardId, filterMonth, filterType, filterSearch, includeReversed])

  useEffect(() => {
    void loadTransactions()
  }, [loadTransactions, snapshotRevision])

  const reversedOriginIds = useMemo(() => {
    const ids = new Set<string>()
    for (const tx of transactions) {
      if (tx.reversesTxId) ids.add(tx.reversesTxId)
    }
    return ids
  }, [transactions])

  const monthlyBuckets = useMemo(() => {
    const list = (snapshot?.monthly ?? [])
      .filter((m) => m.currency === analyticsCurrency)
      .sort((a, b) => a.month.localeCompare(b.month))
    return list.slice(-12)
  }, [snapshot?.monthly, analyticsCurrency])

  const maxMonthlyMinor = useMemo(() => {
    let maxVal = 0
    for (const m of monthlyBuckets) {
      if (m.netSpendMinor > maxVal) maxVal = m.netSpendMinor
      if (m.repaymentMinor > maxVal) maxVal = m.repaymentMinor
    }
    return maxVal
  }, [monthlyBuckets])

  const categoryBuckets = useMemo(() => {
    return (snapshot?.categories ?? [])
      .filter((c) => c.currency === analyticsCurrency && c.netSpendMinor > 0)
      .sort((a, b) => b.netSpendMinor - a.netSpendMinor)
  }, [snapshot?.categories, analyticsCurrency])

  const totalCategorySpend = useMemo(
    () => categoryBuckets.reduce((sum, item) => sum + item.netSpendMinor, 0),
    [categoryBuckets]
  )

  const handleConfirmReverse = async () => {
    if (!reversingTx || readOnly || busy) return
    setBusy(true)
    setReverseError('')
    try {
      const res = await getApi().reverseTransaction(reversingTx.id, reverseReason.trim())
      if (!res.ok) {
        setReverseError(translateError(locale, res.code))
        return
      }
      await refreshSnapshot()
      await loadTransactions()
      pushToast('success', t(locale, 'ledger.txReversedToast'))
      setReversingTx(null)
      setReverseReason('')
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteStatement = async () => {
    if (!deletingStmt || readOnly || busy) return
    setBusy(true)
    try {
      const res = await getApi().deleteStatement(deletingStmt.id)
      if (!res.ok) {
        pushToast('error', translateError(locale, res.code))
        return
      }
      await refreshSnapshot()
      pushToast('success', t(locale, 'ledger.stmtDeletedToast'))
      setDeletingStmt(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-6 py-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t(locale, 'ledger.title')}
          </h1>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
            {t(locale, 'ledger.subtitle')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="add-statement-btn"
            disabled={readOnly || cards.length === 0}
            onClick={() => {
              setEditingStmt(null)
              setStmtModalOpen(true)
            }}
            className="cs-btn-secondary text-xs"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t(locale, 'ledger.addStatement')}</span>
          </button>

          <button
            type="button"
            data-testid="record-tx-btn"
            disabled={readOnly || cards.length === 0}
            onClick={() => setTxModalOpen(true)}
            className="cs-btn-primary text-xs"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t(locale, 'ledger.recordTx')}</span>
          </button>
        </div>
      </div>

      {/* Section 1: Statements */}
      <section className="cs-surface rounded-xl p-5">
        <div className="mb-3.5 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t(locale, 'ledger.statementsTitle')}
          </h2>
          <span className="tabular-nums text-xs" style={{ color: 'var(--text-muted)' }}>
            {statements.length}
          </span>
        </div>

        {statements.length === 0 ? (
          <p className="py-4 text-xs" style={{ color: 'var(--text-muted)' }}>
            {t(locale, 'ledger.noStatements')}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  <th className="pb-2.5 pr-3 font-medium">{t(locale, 'ledger.colCard')}</th>
                  <th className="pb-2.5 pr-3 font-medium">{t(locale, 'ledger.stmtCycleMonthShort')}</th>
                  <th className="pb-2.5 pr-3 font-medium">{t(locale, 'ledger.stmtDueDate')}</th>
                  <th className="pb-2.5 pr-3 text-right font-medium">{t(locale, 'ledger.stmtTotal')}</th>
                  <th className="pb-2.5 pr-3 text-right font-medium">{t(locale, 'ledger.stmtPaid')}</th>
                  <th className="pb-2.5 pr-3 text-right font-medium">{t(locale, 'ledger.stmtRemaining')}</th>
                  <th className="pb-2.5 pr-3 font-medium">{t(locale, 'common.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {statements.map((st) => {
                  const card = cardById.get(st.cardId)
                  const curr = card?.currency ?? 'CNY'
                  return (
                    <tr
                      key={st.id}
                      data-testid="statement-row"
                      className="border-b last:border-b-0"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <td className="py-2.5 pr-3 font-medium" style={{ color: 'var(--text-primary)' }}>
                        <div>{card?.name ?? st.cardId}</div>
                        {st.note.trim().length > 0 && (
                          <div className="text-[11px] font-normal" style={{ color: 'var(--text-muted)' }}>
                            {maskText(st.note, privacyMode)}
                          </div>
                        )}
                      </td>
                      <td className="tabular-nums py-2.5 pr-3" style={{ color: 'var(--text-secondary)' }}>
                        {st.cycleMonth}
                      </td>
                      <td className="tabular-nums py-2.5 pr-3" style={{ color: 'var(--text-secondary)' }}>
                        <div>{st.dueDate}</div>
                        <Badge tone={statementTone(st.displayStatus)} className="mt-0.5">
                          {t(locale, statementStatusLabelKey(st.displayStatus))}
                        </Badge>
                      </td>
                      <td className="py-2.5 pr-3 text-right font-medium" style={{ color: 'var(--text-primary)' }}>
                        <Money minor={st.statementTotalMinor} currency={curr} />
                      </td>
                      <td className="py-2.5 pr-3 text-right" style={{ color: 'var(--success)' }}>
                        <Money minor={st.paidMinor} currency={curr} />
                      </td>
                      <td className="py-2.5 pr-3 text-right font-semibold" style={{ color: 'var(--accent)' }}>
                        <Money minor={st.remainingMinor} currency={curr} />
                      </td>
                      <td className="py-2.5 pr-1">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={readOnly}
                            aria-label={t(locale, 'common.edit')}
                            onClick={() => {
                              setEditingStmt(st)
                              setStmtModalOpen(true)
                            }}
                            className="cs-btn-ghost p-1.5"
                          >
                            <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={readOnly}
                            aria-label={t(locale, 'common.delete')}
                            onClick={() => setDeletingStmt(st)}
                            className="cs-btn-ghost p-1.5"
                            style={{ color: 'var(--danger)' }}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 2: Transactions */}
      <section className="cs-surface rounded-xl p-5">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t(locale, 'ledger.transactionsTitle')}
          </h2>
          <label
            className="inline-flex cursor-pointer items-center gap-2 text-xs"
            style={{ color: 'var(--text-secondary)' }}
          >
            <input
              type="checkbox"
              checked={includeReversed}
              onChange={(e) => setIncludeReversed(e.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
            <span>{t(locale, 'ledger.showReversed')}</span>
          </label>
        </div>

        <div className="mb-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <select
            aria-label={t(locale, 'ledger.filterCard')}
            value={filterCardId}
            onChange={(e) => setFilterCardId(e.target.value)}
            className="cs-input py-1.5 text-xs"
          >
            <option value="">{t(locale, 'ledger.allCards')}</option>
            {cards.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <input
            aria-label={t(locale, 'ledger.filterMonth')}
            type="month"
            value={filterMonth}
            onChange={(e) => setFilterMonth(e.target.value)}
            className="cs-input tabular-nums py-1.5 text-xs"
          />

          <select
            aria-label={t(locale, 'ledger.filterType')}
            value={filterType}
            onChange={(e) => setFilterType(e.target.value as '' | TxType)}
            className="cs-input py-1.5 text-xs"
          >
            <option value="">{t(locale, 'ledger.allTypes')}</option>
            {TX_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(locale, txTypeLabelKey(type))}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5"
              style={{ color: 'var(--text-muted)' }}
              aria-hidden="true"
            />
            <SensitiveInput
              kind="text"
              aria-label={t(locale, 'ledger.filterSearch')}
              value={filterSearch}
              onChange={(e) => setFilterSearch(e.target.value)}
              placeholder={t(locale, 'ledger.filterSearch')}
              className="py-1.5 pl-8 text-xs"
            />
          </div>
        </div>

        {loadingTx && transactions.length === 0 ? (
          <p className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            {t(locale, 'common.loading')}
          </p>
        ) : transactions.length === 0 ? (
          <p className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            {t(locale, 'ledger.noTransactions')}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  <th className="pb-2.5 pr-3 font-medium">{t(locale, 'ledger.colDate')}</th>
                  <th className="pb-2.5 pr-3 font-medium">{t(locale, 'ledger.colCard')}</th>
                  <th className="pb-2.5 pr-3 font-medium">{t(locale, 'ledger.colType')}</th>
                  <th className="pb-2.5 pr-3 font-medium">{t(locale, 'ledger.colMerchant')}</th>
                  <th className="pb-2.5 pr-3 font-medium">{t(locale, 'ledger.colCategory')}</th>
                  <th className="pb-2.5 pr-3 text-right font-medium">{t(locale, 'ledger.colAmount')}</th>
                  <th className="pb-2.5 text-right font-medium">{t(locale, 'common.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((tx) => {
                  const card = cardById.get(tx.cardId)
                  const isReversal = Boolean(tx.reversesTxId)
                  const isReversed = reversedOriginIds.has(tx.id)
                  const struck = isReversal || isReversed
                  const isCredit = CREDIT_TX_TYPES.includes(tx.txType)

                  const maskedMerchant = maskText(tx.merchant, privacyMode)
                  const maskedNote = maskText(tx.note, privacyMode)

                  return (
                    <tr
                      key={tx.id}
                      data-testid="tx-row"
                      className={`border-b last:border-b-0 ${struck ? 'opacity-65' : ''}`}
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <td className={`tabular-nums py-2.5 pr-3 ${struck ? 'line-through' : ''}`} style={{ color: 'var(--text-secondary)' }}>
                        {tx.txDate}
                      </td>
                      <td className={`py-2.5 pr-3 font-medium ${struck ? 'line-through' : ''}`} style={{ color: 'var(--text-primary)' }}>
                        {card?.name ?? tx.cardId}
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge tone={isCredit ? 'success' : 'neutral'}>
                            {t(locale, txTypeLabelKey(tx.txType))}
                          </Badge>
                          {isReversed && <Badge tone="danger">{t(locale, 'ledger.txReversedBadge')}</Badge>}
                          {isReversal && <Badge tone="warning">{t(locale, 'ledger.txReversalBadge')}</Badge>}
                        </div>
                      </td>
                      <td className={`py-2.5 pr-3 ${struck ? 'line-through' : ''}`}>
                        <div style={{ color: 'var(--text-primary)' }}>{maskedMerchant || '—'}</div>
                        {maskedNote && (
                          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            {maskedNote}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 pr-3" style={{ color: 'var(--text-secondary)' }}>
                        {t(locale, categoryLabelKey(tx.category))}
                      </td>
                      <td
                        className={`py-2.5 pr-3 text-right font-semibold ${struck ? 'line-through' : ''}`}
                        style={{ color: isCredit ? 'var(--success)' : 'var(--text-primary)' }}
                      >
                        <Money minor={tx.amountMinor} currency={tx.currency} />
                      </td>
                      <td className="py-2.5 text-right">
                        {!isReversed && !isReversal && (
                          <button
                            type="button"
                            data-testid="tx-reverse-btn"
                            disabled={readOnly}
                            onClick={() => {
                              setReversingTx(tx)
                              setReverseReason('')
                              setReverseError('')
                            }}
                            className="cs-btn-ghost py-1 px-2 text-xs"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t(locale, 'ledger.reverseAction')}</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 3: Monthly Analytics & Categories */}
      <section className="cs-surface rounded-xl p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
            <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t(locale, 'ledger.analyticsTitle')}
            </h2>
          </div>

          {analyticsCurrencies.length > 1 && (
            <div className="flex items-center gap-1">
              {analyticsCurrencies.map((curr) => (
                <button
                  key={curr}
                  type="button"
                  onClick={() => setAnalyticsCurrency(curr)}
                  className="rounded-md border px-2.5 py-1 text-xs font-medium"
                  style={{
                    backgroundColor: analyticsCurrency === curr ? 'var(--accent-soft)' : 'transparent',
                    borderColor: analyticsCurrency === curr ? 'var(--accent-border)' : 'var(--border-subtle)',
                    color: analyticsCurrency === curr ? 'var(--accent)' : 'var(--text-secondary)'
                  }}
                >
                  {curr}
                </button>
              ))}
            </div>
          )}
        </div>

        {privacyMode ? (
          <div
            className="flex items-center justify-center gap-2.5 rounded-lg border py-10 text-xs"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-secondary)'
            }}
          >
            <EyeOff className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
            <span>{t(locale, 'ledger.privacyChartHidden')}</span>
          </div>
        ) : monthlyBuckets.length === 0 && categoryBuckets.length === 0 ? (
          <p className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            {t(locale, 'ledger.noAnalytics')}
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <div className="mb-3 flex items-center justify-between text-xs">
                <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'ledger.monthlyTrend')} ({analyticsCurrency})
                </span>
                <div className="flex items-center gap-3">
                  <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                    <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: 'var(--accent)' }} />
                    {t(locale, 'ledger.spendSeries')}
                  </span>
                  <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                    <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: 'var(--success)' }} />
                    {t(locale, 'ledger.repaymentSeries')}
                  </span>
                </div>
              </div>

              {monthlyBuckets.length === 0 ? (
                <p className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t(locale, 'common.noData')}
                </p>
              ) : (
                <div className="w-full overflow-x-auto">
                  <svg
                    viewBox={`0 0 ${Math.max(420, monthlyBuckets.length * 46)} 170`}
                    className="h-44 w-full"
                    role="img"
                    aria-label={t(locale, 'ledger.monthlyTrend')}
                  >
                    {[0.25, 0.5, 0.75, 1].map((ratio) => {
                      const y = 140 - ratio * 120
                      return (
                        <line
                          key={ratio}
                          x1={8}
                          x2={Math.max(412, monthlyBuckets.length * 46 - 8)}
                          y1={y}
                          y2={y}
                          stroke="var(--border-subtle)"
                          strokeWidth="1"
                        />
                      )
                    })}
                    {monthlyBuckets.map((bucket, idx) => {
                      const groupX = 16 + idx * 44
                      const denom = maxMonthlyMinor || 1
                      const spendH = Math.max(2, Math.round((Math.max(0, bucket.netSpendMinor) / denom) * 120))
                      const repayH = Math.max(2, Math.round((Math.max(0, bucket.repaymentMinor) / denom) * 120))
                      return (
                        <g key={bucket.month}>
                          <rect
                            x={groupX}
                            y={140 - spendH}
                            width={12}
                            height={spendH}
                            rx={3}
                            fill="var(--accent)"
                          />
                          <rect
                            x={groupX + 15}
                            y={140 - repayH}
                            width={12}
                            height={repayH}
                            rx={3}
                            fill="var(--success)"
                          />
                          <text
                            x={groupX + 13}
                            y={158}
                            textAnchor="middle"
                            fontSize="10"
                            fill="var(--text-muted)"
                          >
                            {bucket.month.slice(5)}
                          </text>
                        </g>
                      )
                    })}
                  </svg>
                </div>
              )}
            </div>

            <div className="lg:col-span-5">
              <div className="mb-3 text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                {t(locale, 'ledger.categoryBreakdown')} ({analyticsCurrency})
              </div>
              {categoryBuckets.length === 0 ? (
                <p className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t(locale, 'common.noData')}
                </p>
              ) : (
                <div className="space-y-2.5">
                  {categoryBuckets.slice(0, 7).map((cat) => {
                    const share = totalCategorySpend > 0 ? (cat.netSpendMinor / totalCategorySpend) * 100 : 0
                    return (
                      <div key={cat.category} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span style={{ color: 'var(--text-primary)' }}>
                            {t(locale, categoryLabelKey(cat.category))}
                          </span>
                          <span className="tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                            <Money minor={cat.netSpendMinor} currency={cat.currency} />
                            <span className="ml-1.5" style={{ color: 'var(--text-muted)' }}>
                              ({share.toFixed(1)}%)
                            </span>
                          </span>
                        </div>
                        <div
                          className="h-1.5 w-full overflow-hidden rounded-full"
                          style={{ backgroundColor: 'var(--bg-elevated)' }}
                        >
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${Math.min(100, share)}%`, backgroundColor: 'var(--accent)' }}
                          />
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {txModalOpen && (
        <Suspense fallback={null}>
          <TxFormModal
            open={txModalOpen}
            onClose={() => setTxModalOpen(false)}
            onSaved={() => void loadTransactions()}
          />
        </Suspense>
      )}

      {stmtModalOpen && (
        <Suspense fallback={null}>
          <StatementFormModal
            open={stmtModalOpen}
            editingStatement={editingStmt}
            onClose={() => setStmtModalOpen(false)}
          />
        </Suspense>
      )}

      <Modal
        open={Boolean(reversingTx)}
        onClose={() => setReversingTx(null)}
        title={t(locale, 'ledger.reverseTitle')}
        maxWidthClass="max-w-md"
      >
        <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          {t(locale, 'ledger.reverseBody')}
        </p>
        <div className="mt-4">
          <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            {t(locale, 'ledger.reverseReason')}
          </label>
          <SensitiveInput
            kind="text"
            value={reverseReason}
            onChange={(e) => setReverseReason(e.target.value)}
            placeholder={t(locale, 'ledger.reverseReasonPlaceholder')}
          />
        </div>
        {reverseError && (
          <div
            data-testid="form-error"
            role="alert"
            className="mt-3 rounded-lg border px-3 py-2 text-xs font-medium"
            style={{
              backgroundColor: 'var(--danger-soft)',
              borderColor: 'var(--danger-border)',
              color: 'var(--danger)'
            }}
          >
            {reverseError}
          </div>
        )}
        <div className="mt-5 flex items-center justify-end gap-2.5">
          <button type="button" onClick={() => setReversingTx(null)} className="cs-btn-secondary" disabled={busy}>
            {t(locale, 'common.cancel')}
          </button>
          <button
            type="button"
            data-testid="reverse-confirm"
            disabled={readOnly || busy}
            onClick={() => void handleConfirmReverse()}
            className="cs-btn-danger"
          >
            {t(locale, 'ledger.reverseConfirm')}
          </button>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(deletingStmt)}
        title={t(locale, 'ledger.stmtDeleteTitle')}
        body={t(locale, 'ledger.stmtDeleteBody', { cycle: deletingStmt?.cycleMonth ?? '' })}
        confirmLabel={t(locale, 'common.delete')}
        danger
        busy={busy}
        onCancel={() => setDeletingStmt(null)}
        onConfirm={() => void handleDeleteStatement()}
      />
    </div>
  )
}
