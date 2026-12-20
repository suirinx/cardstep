import { lazy, Suspense, useMemo, useState } from 'react'
import {
  Archive,
  ArchiveRestore,
  Award,
  Calendar,
  CreditCard,
  Edit3,
  Plus,
  Trash2
} from 'lucide-react'
import { t, translateError } from '@shared/i18n'
import type { CardView } from '@shared/types'
import { getApi } from '../lib/api'
import { formatDueCountdown } from '../lib/formatters'
import {
  formatMoneyDisplay,
  maskCount,
  maskLast4,
  maskPercent,
  maskProgressWidth,
  maskText
} from '../lib/privacy'
import { useAppStore } from '../stores/useAppStore'
import { Badge } from '../components/common/Badge'
import { ConfirmDialog } from '../components/common/ConfirmDialog'
import { Money } from '../components/common/Money'

const CardFormModal = lazy(() =>
  import('../components/forms/CardFormModal').then((m) => ({ default: m.CardFormModal }))
)

export function CardsView() {
  const snapshot = useAppStore((s) => s.snapshot)
  const settings = useAppStore((s) => s.settings)
  const storage = useAppStore((s) => s.storage)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const pushToast = useAppStore((s) => s.pushToast)

  const locale = settings.locale
  const privacyMode = settings.privacyMode
  const readOnly = storage.mode === 'read_only'

  const [showArchived, setShowArchived] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [editingCard, setEditingCard] = useState<CardView | null>(null)
  const [deletingCard, setDeletingCard] = useState<CardView | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const cards = useMemo(() => snapshot?.cards ?? [], [snapshot])
  const graceByCard = useMemo(
    () => new Map((snapshot?.gracePicks ?? []).map((p) => [p.cardId, p])),
    [snapshot]
  )

  const activeCount = useMemo(() => cards.filter((c) => !c.archivedAt).length, [cards])
  const archivedCount = cards.length - activeCount

  const visibleCards = useMemo(() => {
    const filtered = showArchived ? cards : cards.filter((c) => !c.archivedAt)
    return [...filtered].sort((a, b) => {
      const aArch = a.archivedAt ? 1 : 0
      const bArch = b.archivedAt ? 1 : 0
      if (aArch !== bArch) return aArch - bArch
      return a.sortOrder - b.sortOrder
    })
  }, [cards, showArchived])

  const handleArchiveToggle = async (card: CardView) => {
    if (readOnly || busyId) return
    setBusyId(card.id)
    try {
      const nextArchived = !card.archivedAt
      const res = await getApi().setCardArchived(card.id, nextArchived)
      if (!res.ok) {
        pushToast('error', translateError(locale, res.code))
        return
      }
      await refreshSnapshot()
      pushToast('success', t(locale, nextArchived ? 'cards.archivedToast' : 'cards.unarchivedToast'))
    } finally {
      setBusyId(null)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deletingCard || readOnly || busyId) return
    setBusyId(deletingCard.id)
    try {
      const res = await getApi().deleteCard(deletingCard.id)
      if (!res.ok) {
        pushToast('error', translateError(locale, res.code))
        return
      }
      await refreshSnapshot()
      pushToast('success', t(locale, 'cards.deletedToast'))
      setDeletingCard(null)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-6 py-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t(locale, 'cards.title')}
          </h1>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
            {t(locale, 'cards.activeSummary', { active: activeCount, archived: archivedCount })}
          </p>
        </div>

        <div className="flex items-center gap-3">
          {archivedCount > 0 && (
            <label
              className="inline-flex cursor-pointer items-center gap-2 text-xs"
              style={{ color: 'var(--text-secondary)' }}
            >
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--accent)]"
              />
              <span>{t(locale, 'cards.showArchived')}</span>
            </label>
          )}

          <button
            type="button"
            data-testid="add-card-btn"
            disabled={readOnly}
            onClick={() => {
              setEditingCard(null)
              setFormOpen(true)
            }}
            className="cs-btn-primary text-xs"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t(locale, 'cards.addCard')}</span>
          </button>
        </div>
      </div>

      {visibleCards.length === 0 ? (
        <section className="cs-surface flex flex-col items-center justify-center rounded-2xl px-8 py-14 text-center">
          <CreditCard className="mb-3 h-8 w-8" style={{ color: 'var(--accent)' }} aria-hidden="true" />
          <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t(locale, 'cards.emptyTitle')}
          </h2>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {t(locale, 'cards.emptyBody')}
          </p>
        </section>
      ) : (
        <div className="space-y-3.5">
          {visibleCards.map((card) => {
            const grace = graceByCard.get(card.id)
            const isArchived = Boolean(card.archivedAt)
            const fee = card.annualFee

            return (
              <article
                key={card.id}
                className={`cs-surface overflow-hidden rounded-xl ${isArchived ? 'opacity-75' : ''}`}
              >
                <div
                  className="h-1 w-full"
                  style={{ backgroundColor: card.accentColor || '#D6B872' }}
                />
                <div className="p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {card.name}
                        </h2>
                        <Badge tone="gold">{card.currency}</Badge>
                        <Badge tone="neutral">
                          {card.repayMode === 'auto_debit'
                            ? t(locale, 'cards.repayAutoDebit')
                            : t(locale, 'cards.repayManual')}
                        </Badge>
                        {isArchived && <Badge tone="neutral">{t(locale, 'common.archived')}</Badge>}
                      </div>
                      <div
                        className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {card.issuer && <span>{card.issuer}</span>}
                        {card.last4 && (
                          <span className="tabular-nums">{maskLast4(card.last4, privacyMode)}</span>
                        )}
                        <span className="tabular-nums">
                          {t(locale, 'cards.billingDayShort')}:{' '}
                          {t(locale, 'common.dayOfMonth', { n: card.billingDay })}
                        </span>
                        <span className="tabular-nums">
                          {t(locale, 'cards.dueDayShort')}:{' '}
                          {t(locale, 'common.dayOfMonth', { n: card.dueDay })}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={readOnly}
                        onClick={() => {
                          setEditingCard(card)
                          setFormOpen(true)
                        }}
                        className="cs-btn-secondary py-1.5 px-2.5 text-xs"
                      >
                        <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t(locale, 'common.edit')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={readOnly || busyId === card.id}
                        onClick={() => void handleArchiveToggle(card)}
                        className="cs-btn-ghost py-1.5 px-2.5 text-xs"
                      >
                        {isArchived ? (
                          <ArchiveRestore className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>{t(locale, isArchived ? 'cards.unarchive' : 'cards.archive')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={readOnly || busyId === card.id}
                        onClick={() => setDeletingCard(card)}
                        className="cs-btn-ghost py-1.5 px-2.5 text-xs"
                        style={{ color: 'var(--danger)' }}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t(locale, 'common.delete')}</span>
                      </button>
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
                    <div className="lg:col-span-5">
                      <div className="grid grid-cols-3 gap-2 text-xs">
                        <div>
                          <div style={{ color: 'var(--text-muted)' }}>{t(locale, 'cards.usedLabel')}</div>
                          <div className="mt-0.5 font-semibold" style={{ color: 'var(--text-primary)' }}>
                            <Money minor={card.metrics.effectiveUsedMinor} currency={card.currency} />
                          </div>
                        </div>
                        <div>
                          <div style={{ color: 'var(--text-muted)' }}>{t(locale, 'cards.availableLabel')}</div>
                          <div className="mt-0.5 font-semibold" style={{ color: 'var(--success)' }}>
                            <Money minor={card.metrics.availableMinor} currency={card.currency} />
                          </div>
                        </div>
                        <div>
                          <div style={{ color: 'var(--text-muted)' }}>{t(locale, 'cards.limitLabel')}</div>
                          <div className="mt-0.5 font-semibold" style={{ color: 'var(--text-secondary)' }}>
                            <Money minor={card.creditLimitMinor} currency={card.currency} />
                          </div>
                        </div>
                      </div>
                      <div className="mt-2 flex items-center gap-2.5">
                        <div
                          className="h-1.5 flex-1 overflow-hidden rounded-full"
                          style={{ backgroundColor: 'var(--bg-elevated)' }}
                        >
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${maskProgressWidth(card.metrics.utilizationBps, privacyMode)}%`,
                              backgroundColor:
                                card.metrics.utilizationBps >= 8000
                                  ? 'var(--danger)'
                                  : card.accentColor || 'var(--accent)'
                            }}
                          />
                        </div>
                        <span className="tabular-nums text-xs" style={{ color: 'var(--text-muted)' }}>
                          {maskPercent(card.metrics.utilizationBps, privacyMode)}
                        </span>
                      </div>
                    </div>

                    <div
                      className="grid grid-cols-3 gap-2 rounded-lg border px-3 py-2 text-xs lg:col-span-4"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)'
                      }}
                    >
                      <div>
                        <div className="flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                          <Calendar className="h-3 w-3" aria-hidden="true" />
                          <span>{t(locale, 'cards.cycleNextStatement')}</span>
                        </div>
                        <div className="tabular-nums mt-0.5 font-medium" style={{ color: 'var(--text-primary)' }}>
                          {card.cycle.nextStatementDate}
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--text-muted)' }}>{t(locale, 'cards.cycleUpcomingDue')}</div>
                        <div className="tabular-nums mt-0.5 font-medium" style={{ color: 'var(--text-primary)' }}>
                          {card.cycle.upcomingDueDate}
                        </div>
                        <div className="tabular-nums text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {formatDueCountdown(card.cycle.daysUntilDue, locale)}
                        </div>
                      </div>
                      <div>
                        <div style={{ color: 'var(--text-muted)' }}>{t(locale, 'cards.cycleGraceToday')}</div>
                        <div className="tabular-nums mt-0.5 font-semibold" style={{ color: 'var(--accent)' }}>
                          {grace ? t(locale, 'common.days', { n: grace.graceDays }) : '—'}
                        </div>
                      </div>
                    </div>

                    <div
                      className="flex flex-col justify-center rounded-lg border px-3 py-2 text-xs lg:col-span-3"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-subtle)'
                      }}
                    >
                      {fee.mode === 'none' ? (
                        <div className="flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                          <Award className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t(locale, 'cards.feeModeNone')}</span>
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                              <Money minor={fee.feeMinor} currency={card.currency} />
                            </span>
                            {fee.waived ? (
                              <Badge tone="success">{t(locale, 'cards.annualFeeWaivedBadge')}</Badge>
                            ) : fee.met ? (
                              <Badge tone="success">{t(locale, 'cards.annualFeeMet')}</Badge>
                            ) : fee.mode === 'fixed' ? (
                              <Badge tone="warning">{t(locale, 'cards.annualFeeFixedBadge')}</Badge>
                            ) : (
                              <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
                                {t(locale, 'cards.annualFeeDaysLeft', { days: fee.daysLeft })}
                              </span>
                            )}
                          </div>

                          {(fee.mode === 'swipe_count' || fee.mode === 'spend_amount') && (
                            <>
                              <div
                                className="h-1.5 w-full overflow-hidden rounded-full"
                                style={{ backgroundColor: 'var(--bg-surface)' }}
                              >
                                <div
                                  className="h-full rounded-full"
                                  style={{
                                    width: `${maskProgressWidth(fee.progressBps, privacyMode)}%`,
                                    backgroundColor: fee.met || fee.waived ? 'var(--success)' : 'var(--accent)'
                                  }}
                                />
                              </div>
                              <div className="tabular-nums text-[11px]" style={{ color: 'var(--text-muted)' }}>
                                {fee.mode === 'swipe_count'
                                  ? t(locale, 'cards.annualFeeSwipeProgress', {
                                      current: maskCount(fee.current, privacyMode),
                                      target: maskCount(fee.target, privacyMode)
                                    })
                                  : t(locale, 'cards.annualFeeSpendProgress', {
                                      current: formatMoneyDisplay(fee.current, card.currency, privacyMode),
                                      target: formatMoneyDisplay(fee.target, card.currency, privacyMode)
                                    })}
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {card.memo.trim().length > 0 && (
                    <div
                      className="mt-3 border-t pt-2.5 text-xs"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-secondary)'
                      }}
                    >
                      <span style={{ color: 'var(--text-muted)' }}>{t(locale, 'cards.memo')}: </span>
                      <span>{maskText(card.memo, privacyMode)}</span>
                    </div>
                  )}
                </div>
              </article>
            )
          })}
        </div>
      )}

      {formOpen && (
        <Suspense fallback={null}>
          <CardFormModal
            open={formOpen}
            editingCard={editingCard}
            onClose={() => setFormOpen(false)}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={Boolean(deletingCard)}
        title={t(locale, 'cards.deleteConfirmTitle')}
        body={t(locale, 'cards.deleteConfirmBody', { name: deletingCard?.name ?? '' })}
        confirmLabel={t(locale, 'cards.deleteCard')}
        danger
        busy={Boolean(busyId)}
        onCancel={() => setDeletingCard(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  )
}
