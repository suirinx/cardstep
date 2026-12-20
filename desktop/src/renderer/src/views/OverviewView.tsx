import { lazy, Suspense, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CreditCard,
  Edit3,
  Plus,
  Sparkles,
  TrendingDown,
  TrendingUp,
  X
} from 'lucide-react'
import { t, translateError } from '@shared/i18n'
import type { CardView, DueAlert, TxType } from '@shared/types'
import { getApi } from '../lib/api'
import { formatDueCountdown, sortTotalsByPrimary } from '../lib/formatters'
import { maskLast4, maskPercent, maskProgressWidth } from '../lib/privacy'
import { useAppStore } from '../stores/useAppStore'
import { Badge } from '../components/common/Badge'
import { Money } from '../components/common/Money'

const CardFormModal = lazy(() =>
  import('../components/forms/CardFormModal').then((m) => ({ default: m.CardFormModal }))
)
const TxFormModal = lazy(() =>
  import('../components/forms/TxFormModal').then((m) => ({ default: m.TxFormModal }))
)

export function OverviewView() {
  const snapshot = useAppStore((s) => s.snapshot)
  const settings = useAppStore((s) => s.settings)
  const storage = useAppStore((s) => s.storage)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const pushToast = useAppStore((s) => s.pushToast)

  const locale = settings.locale
  const privacyMode = settings.privacyMode
  const readOnly = storage.mode === 'read_only'

  const [cardModalOpen, setCardModalOpen] = useState(false)
  const [editingCard, setEditingCard] = useState<CardView | null>(null)
  const [txModalState, setTxModalState] = useState<{
    open: boolean
    cardId?: string
    txType: TxType
  }>({ open: false, txType: 'spend' })
  const [dismissingKey, setDismissingKey] = useState<string | null>(null)

  const activeCards = useMemo(
    () => (snapshot?.cards ?? []).filter((c) => !c.archivedAt),
    [snapshot]
  )
  const cardById = useMemo(
    () => new Map((snapshot?.cards ?? []).map((c) => [c.id, c])),
    [snapshot]
  )
  const sortedTotals = useMemo(
    () => sortTotalsByPrimary(snapshot?.totals ?? []),
    [snapshot]
  )
  const primaryTotal = sortedTotals[0] ?? null
  const secondaryTotals = sortedTotals.slice(1)

  const gracePicks = snapshot?.gracePicks ?? []
  const topPick = gracePicks[0] ?? null
  const topPickCard = topPick ? cardById.get(topPick.cardId) : undefined
  const runnersUp = gracePicks.slice(1, 3)

  const visibleAlerts = useMemo(
    () => (settings.remindersEnabled ? (snapshot?.dueAlerts ?? []) : []),
    [settings.remindersEnabled, snapshot]
  )

  const handleDismissAlert = async (alert: DueAlert) => {
    if (readOnly || dismissingKey) return
    setDismissingKey(alert.dedupeKey)
    try {
      const res = await getApi().dismissReminder(alert.dedupeKey)
      if (!res.ok) {
        pushToast('error', translateError(locale, res.code))
        return
      }
      await refreshSnapshot()
    } finally {
      setDismissingKey(null)
    }
  }

  const formatAlertCopy = (alert: DueAlert): string => {
    const cardName = cardById.get(alert.cardId)?.name ?? ''
    if (alert.kind === 'overdue') {
      return t(locale, 'overview.dueBannerOverdue', {
        card: cardName,
        days: Math.abs(alert.daysUntilDue),
        dueDate: alert.dueDate
      })
    }
    if (alert.kind === 'statement_today') {
      return t(locale, 'overview.dueBannerStatementToday', {
        card: cardName,
        dueDate: alert.dueDate
      })
    }
    if (alert.daysUntilDue === 0) {
      return t(locale, 'overview.dueBannerDueToday', {
        card: cardName,
        dueDate: alert.dueDate
      })
    }
    return t(locale, 'overview.dueBannerDueSoon', {
      card: cardName,
      days: alert.daysUntilDue,
      dueDate: alert.dueDate
    })
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-6 py-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t(locale, 'overview.title')}
          </h1>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
            {t(locale, 'overview.subtitle')}
          </p>
        </div>

        {activeCards.length > 0 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={readOnly}
              onClick={() => setTxModalState({ open: true, cardId: activeCards[0]?.id, txType: 'spend' })}
              className="cs-btn-secondary text-xs"
            >
              <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t(locale, 'ledger.recordTx')}</span>
            </button>
            <button
              type="button"
              disabled={readOnly}
              onClick={() => {
                setEditingCard(null)
                setCardModalOpen(true)
              }}
              className="cs-btn-primary text-xs"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t(locale, 'cards.addCard')}</span>
            </button>
          </div>
        )}
      </div>

      {visibleAlerts.length > 0 && (
        <div className="space-y-2">
          {visibleAlerts.map((alert) => {
            const isOverdue = alert.kind === 'overdue'
            return (
              <div
                key={alert.dedupeKey}
                data-testid="due-banner"
                role="status"
                className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3"
                style={{
                  backgroundColor: isOverdue ? 'var(--danger-soft)' : 'var(--warning-soft)',
                  borderColor: isOverdue ? 'var(--danger-border)' : 'var(--warning-border)'
                }}
              >
                <div className="flex min-w-0 items-center gap-3">
                  <AlertTriangle
                    className="h-4 w-4 shrink-0"
                    style={{ color: isOverdue ? 'var(--danger)' : 'var(--warning)' }}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 text-sm">
                    <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                      {formatAlertCopy(alert)}
                    </span>
                    {alert.amountMinor > 0 && (
                      <span className="ml-2 text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                        {t(locale, 'overview.dueBannerAmountPrefix')}{' '}
                        <Money minor={alert.amountMinor} currency={alert.currency} />
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="due-banner-dismiss"
                  disabled={readOnly || dismissingKey === alert.dedupeKey}
                  aria-label={t(locale, 'overview.dueBannerDismiss')}
                  onClick={() => void handleDismissAlert(alert)}
                  className="cs-btn-ghost shrink-0 text-xs"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t(locale, 'overview.dueBannerDismiss')}</span>
                </button>
              </div>
            )
          })}
        </div>
      )}

      {activeCards.length === 0 ? (
        <section className="cs-surface flex flex-col items-center justify-center rounded-2xl px-8 py-16 text-center">
          <div
            className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl border"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--accent)'
            }}
          >
            <CreditCard className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t(locale, 'overview.emptyTitle')}
          </h2>
          <p className="mt-2 max-w-md text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {t(locale, 'overview.emptyBody')}
          </p>
          <button
            type="button"
            data-testid="empty-add-card"
            disabled={readOnly}
            onClick={() => {
              setEditingCard(null)
              setCardModalOpen(true)
            }}
            className="cs-btn-primary mt-6"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{t(locale, 'overview.emptyCta')}</span>
          </button>
        </section>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <section
              data-testid="overview-totals"
              className="cs-surface flex flex-col justify-between rounded-xl p-5 lg:col-span-7"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {t(locale, 'overview.totalsTitle')}
                  </h2>
                  {primaryTotal && (
                    <Badge tone="gold">
                      {primaryTotal.currency} · {t(locale, 'common.cardsCount', { n: primaryTotal.cardCount })}
                    </Badge>
                  )}
                </div>

                {primaryTotal && (
                  <div className="mt-4">
                    <div className="grid grid-cols-3 gap-4">
                      <div>
                        <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                          {t(locale, 'overview.totalAvailable')}
                        </div>
                        <div className="mt-1 text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
                          <Money minor={primaryTotal.totalAvailableMinor} currency={primaryTotal.currency} />
                        </div>
                      </div>
                      <div>
                        <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                          {t(locale, 'overview.totalUsed')}
                        </div>
                        <div className="mt-1 text-xl font-semibold" style={{ color: 'var(--accent)' }}>
                          <Money minor={primaryTotal.totalUsedMinor} currency={primaryTotal.currency} />
                        </div>
                      </div>
                      <div>
                        <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                          {t(locale, 'overview.totalLimit')}
                        </div>
                        <div className="mt-1 text-xl font-semibold" style={{ color: 'var(--text-secondary)' }}>
                          <Money minor={primaryTotal.totalLimitMinor} currency={primaryTotal.currency} />
                        </div>
                      </div>
                    </div>

                    <div className="mt-4">
                      <div className="mb-1.5 flex items-center justify-between text-xs">
                        <span style={{ color: 'var(--text-muted)' }}>{t(locale, 'overview.utilization')}</span>
                        <span className="tabular-nums font-medium" style={{ color: 'var(--text-secondary)' }}>
                          {maskPercent(primaryTotal.utilizationBps, privacyMode)}
                        </span>
                      </div>
                      <div
                        className="h-2 w-full overflow-hidden rounded-full"
                        style={{ backgroundColor: 'var(--bg-elevated)' }}
                      >
                        <div
                          className="h-full rounded-full transition-all duration-300"
                          style={{
                            width: `${maskProgressWidth(primaryTotal.utilizationBps, privacyMode)}%`,
                            backgroundColor:
                              primaryTotal.utilizationBps >= 8000 ? 'var(--danger)' : 'var(--accent)'
                          }}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {secondaryTotals.length > 0 && (
                <div
                  className="mt-4 border-t pt-3.5"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div className="mb-2 text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                    {t(locale, 'overview.otherCurrencies')}
                  </div>
                  <div className="flex flex-wrap gap-3">
                    {secondaryTotals.map((tot) => (
                      <div
                        key={tot.currency}
                        className="flex items-center gap-2.5 rounded-lg border px-3 py-1.5 text-xs"
                        style={{
                          backgroundColor: 'var(--bg-elevated)',
                          borderColor: 'var(--border-subtle)'
                        }}
                      >
                        <span className="font-semibold" style={{ color: 'var(--accent)' }}>
                          {tot.currency}
                        </span>
                        <span style={{ color: 'var(--text-secondary)' }}>
                          <Money minor={tot.totalUsedMinor} currency={tot.currency} />
                          {' / '}
                          <Money minor={tot.totalLimitMinor} currency={tot.currency} />
                        </span>
                        <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
                          {maskPercent(tot.utilizationBps, privacyMode)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>

            <section
              data-testid="grace-top-pick"
              className="cs-surface flex flex-col justify-between rounded-xl p-5 lg:col-span-5"
              style={{ borderColor: 'var(--accent-border)' }}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 shrink-0" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                    <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {t(locale, 'overview.graceTitle')}
                    </h2>
                  </div>
                  {topPick && (
                    <Badge tone="gold" className="tabular-nums">
                      {t(locale, 'overview.graceDays', { n: topPick.graceDays })}
                    </Badge>
                  )}
                </div>

                {topPick && topPickCard ? (
                  <div className="mt-3.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {topPickCard.name}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 text-xs" style={{ color: 'var(--text-muted)' }}>
                          {topPickCard.issuer && <span>{topPickCard.issuer}</span>}
                          {topPickCard.last4 && (
                            <span className="tabular-nums">
                              {maskLast4(topPickCard.last4, privacyMode)}
                            </span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={readOnly}
                        onClick={() =>
                          setTxModalState({ open: true, cardId: topPickCard.id, txType: 'spend' })
                        }
                        className="cs-btn-primary shrink-0 py-1.5 px-3 text-xs"
                      >
                        {t(locale, 'overview.quickSpend')}
                      </button>
                    </div>

                    <div
                      className="mt-3 grid grid-cols-3 gap-2 rounded-lg border px-3 py-2 text-xs"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)'
                      }}
                    >
                      <div>
                        <div style={{ color: 'var(--text-muted)' }}>
                          {t(locale, 'overview.graceStatementDate')}
                        </div>
                        <div className="tabular-nums mt-0.5 font-medium" style={{ color: 'var(--text-primary)' }}>
                          {topPick.statementDate}
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--text-muted)' }}>
                          {t(locale, 'overview.graceDueDate')}
                        </div>
                        <div className="tabular-nums mt-0.5 font-medium" style={{ color: 'var(--text-primary)' }}>
                          {topPick.dueDate}
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--text-muted)' }}>
                          {t(locale, 'overview.graceAvailable')}
                        </div>
                        <div className="mt-0.5 font-medium" style={{ color: 'var(--success)' }}>
                          <Money minor={topPick.availableMinor} currency={topPick.currency} />
                        </div>
                      </div>
                    </div>

                    {runnersUp.length > 0 && (
                      <div className="mt-3 space-y-1.5">
                        <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                          {t(locale, 'overview.graceRunnersUp')}
                        </div>
                        {runnersUp.map((pick, idx) => {
                          const c = cardById.get(pick.cardId)
                          if (!c) return null
                          return (
                            <div
                              key={pick.cardId}
                              className="flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  className="tabular-nums font-medium"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  #{idx + 2}
                                </span>
                                <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                                  {c.name}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-3 tabular-nums">
                                <span style={{ color: 'var(--text-muted)' }}>{pick.dueDate}</span>
                                <span className="font-semibold" style={{ color: 'var(--accent)' }}>
                                  {t(locale, 'common.days', { n: pick.graceDays })}
                                </span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="mt-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                    {t(locale, 'overview.graceNoCards')}
                  </p>
                )}
              </div>
            </section>
          </div>

          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t(locale, 'overview.cardsTitle')}
              </h2>
              <button
                type="button"
                onClick={() => setActiveView('cards')}
                className="cs-btn-ghost text-xs"
              >
                <span>{t(locale, 'overview.viewAllCards')}</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <div
              data-testid="card-grid"
              className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
            >
              {activeCards.map((card) => {
                const dueTone =
                  card.cycle.daysUntilDue < 0
                    ? 'danger'
                    : card.cycle.daysUntilDue <= 3
                      ? 'warning'
                      : 'neutral'
                return (
                  <article
                    key={card.id}
                    data-testid="card-tile"
                    className="cs-surface flex flex-col overflow-hidden rounded-xl"
                  >
                    <div
                      className="h-1 w-full"
                      style={{ backgroundColor: card.accentColor || '#D6B872' }}
                    />
                    <div className="flex flex-1 flex-col justify-between p-4">
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h3
                              className="truncate text-sm font-semibold"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {card.name}
                            </h3>
                            <div
                              className="mt-0.5 flex items-center gap-2 text-xs"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {card.issuer && <span className="truncate">{card.issuer}</span>}
                              {card.last4 && (
                                <span className="tabular-nums">
                                  {maskLast4(card.last4, privacyMode)}
                                </span>
                              )}
                            </div>
                          </div>
                          <Badge tone={dueTone} className="tabular-nums">
                            {formatDueCountdown(card.cycle.daysUntilDue, locale)}
                          </Badge>
                        </div>

                        <div className="mt-4">
                          <div className="flex items-baseline justify-between gap-2 text-xs">
                            <span style={{ color: 'var(--text-muted)' }}>
                              {t(locale, 'cards.usedLabel')}{' '}
                              <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                                <Money minor={card.metrics.effectiveUsedMinor} currency={card.currency} />
                              </span>
                            </span>
                            <span style={{ color: 'var(--text-muted)' }}>
                              <Money minor={card.creditLimitMinor} currency={card.currency} />
                            </span>
                          </div>
                          <div
                            className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full"
                            style={{ backgroundColor: 'var(--bg-elevated)' }}
                          >
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{
                                width: `${maskProgressWidth(card.metrics.utilizationBps, privacyMode)}%`,
                                backgroundColor:
                                  card.metrics.utilizationBps >= 8000
                                    ? 'var(--danger)'
                                    : card.accentColor || 'var(--accent)'
                              }}
                            />
                          </div>
                        </div>

                        <div
                          className="mt-3 flex items-center justify-between text-xs tabular-nums"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          <span className="inline-flex items-center gap-1">
                            <CalendarClock className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                            {t(locale, 'overview.nextDue')}: {card.cycle.upcomingDueDate}
                          </span>
                          <span style={{ color: 'var(--text-muted)' }}>
                            {maskPercent(card.metrics.utilizationBps, privacyMode)}
                          </span>
                        </div>
                      </div>

                      <div
                        className="mt-4 flex items-center justify-between gap-1.5 border-t pt-3"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={readOnly}
                            onClick={() =>
                              setTxModalState({ open: true, cardId: card.id, txType: 'spend' })
                            }
                            className="cs-btn-secondary py-1 px-2.5 text-xs"
                          >
                            <TrendingUp className="h-3 w-3" aria-hidden="true" />
                            <span>{t(locale, 'overview.quickSpend')}</span>
                          </button>
                          <button
                            type="button"
                            disabled={readOnly}
                            onClick={() =>
                              setTxModalState({ open: true, cardId: card.id, txType: 'repayment' })
                            }
                            className="cs-btn-secondary py-1 px-2.5 text-xs"
                          >
                            <TrendingDown className="h-3 w-3" aria-hidden="true" />
                            <span>{t(locale, 'overview.quickRepay')}</span>
                          </button>
                        </div>

                        <button
                          type="button"
                          disabled={readOnly}
                          onClick={() => {
                            setEditingCard(card)
                            setCardModalOpen(true)
                          }}
                          className="cs-btn-ghost py-1 px-2 text-xs"
                        >
                          <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t(locale, 'overview.quickEdit')}</span>
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          </section>
        </>
      )}

      {cardModalOpen && (
        <Suspense fallback={null}>
          <CardFormModal
            open={cardModalOpen}
            editingCard={editingCard}
            onClose={() => setCardModalOpen(false)}
          />
        </Suspense>
      )}

      {txModalState.open && (
        <Suspense fallback={null}>
          <TxFormModal
            open={txModalState.open}
            initialCardId={txModalState.cardId}
            initialTxType={txModalState.txType}
            onClose={() => setTxModalState((prev) => ({ ...prev, open: false }))}
          />
        </Suspense>
      )}
    </div>
  )
}
