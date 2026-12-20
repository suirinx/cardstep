import { lazy, Suspense, useMemo, useState } from 'react'
import {
  Ban,
  CheckCircle2,
  Edit3,
  Layers,
  Plus,
  RotateCcw,
  Trash2
} from 'lucide-react'
import { t, translateError } from '@shared/i18n'
import type { InstallmentView } from '@shared/types'
import { getApi } from '../lib/api'
import { sortTotalsByPrimary } from '../lib/formatters'
import { maskText } from '../lib/privacy'
import { useAppStore } from '../stores/useAppStore'
import { Badge, type BadgeTone } from '../components/common/Badge'
import { ConfirmDialog } from '../components/common/ConfirmDialog'
import { Money } from '../components/common/Money'

const InstallmentFormModal = lazy(() =>
  import('../components/forms/InstallmentFormModal').then((m) => ({
    default: m.InstallmentFormModal
  }))
)

function statusTone(status: InstallmentView['status']): BadgeTone {
  if (status === 'completed') return 'success'
  if (status === 'cancelled') return 'neutral'
  return 'gold'
}

export function InstallmentsView() {
  const snapshot = useAppStore((s) => s.snapshot)
  const settings = useAppStore((s) => s.settings)
  const storage = useAppStore((s) => s.storage)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const pushToast = useAppStore((s) => s.pushToast)

  const locale = settings.locale
  const privacyMode = settings.privacyMode
  const readOnly = storage.mode === 'read_only'

  const [formOpen, setFormOpen] = useState(false)
  const [editingPlan, setEditingPlan] = useState<InstallmentView | null>(null)
  const [deletingPlan, setDeletingPlan] = useState<InstallmentView | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const cards = useMemo(() => snapshot?.cards ?? [], [snapshot])
  const cardById = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards])

  const installments = useMemo(() => {
    const order = { active: 0, completed: 1, cancelled: 2 }
    return [...(snapshot?.installments ?? [])].sort((a, b) => {
      if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status]
      return b.startMonth.localeCompare(a.startMonth)
    })
  }, [snapshot])

  const activeCount = useMemo(
    () => installments.filter((p) => p.status === 'active').length,
    [installments]
  )

  const summaryTotals = useMemo(() => {
    const sorted = sortTotalsByPrimary(snapshot?.totals ?? [])
    const withInst = sorted.filter(
      (item) => item.installmentRemainingMinor > 0 || item.installmentMonthlyMinor > 0
    )
    return withInst.length > 0 ? withInst : sorted.slice(0, 1)
  }, [snapshot?.totals])

  const handleMarkPaid = async (plan: InstallmentView) => {
    if (readOnly || busyId) return
    setBusyId(plan.id)
    try {
      const res = await getApi().markInstallmentTermPaid(plan.id)
      if (!res.ok) {
        pushToast('error', translateError(locale, res.code))
        return
      }
      await refreshSnapshot()
      pushToast('success', t(locale, 'installments.markPaidToast'))
    } finally {
      setBusyId(null)
    }
  }

  const handleCancelToggle = async (plan: InstallmentView) => {
    if (readOnly || busyId) return
    setBusyId(plan.id)
    try {
      const nextCancelled = plan.status !== 'cancelled'
      const res = await getApi().setInstallmentCancelled(plan.id, nextCancelled)
      if (!res.ok) {
        pushToast('error', translateError(locale, res.code))
        return
      }
      await refreshSnapshot()
      pushToast(
        'success',
        t(locale, nextCancelled ? 'installments.cancelledToast' : 'installments.restoredToast')
      )
    } finally {
      setBusyId(null)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deletingPlan || readOnly || busyId) return
    setBusyId(deletingPlan.id)
    try {
      const res = await getApi().deleteInstallment(deletingPlan.id)
      if (!res.ok) {
        pushToast('error', translateError(locale, res.code))
        return
      }
      await refreshSnapshot()
      pushToast('success', t(locale, 'installments.deletedToast'))
      setDeletingPlan(null)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-6 py-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t(locale, 'installments.title')}
          </h1>
          <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
            {t(locale, 'installments.subtitle')}
          </p>
        </div>

        <button
          type="button"
          data-testid="add-installment-btn"
          disabled={readOnly || cards.length === 0}
          onClick={() => {
            setEditingPlan(null)
            setFormOpen(true)
          }}
          className="cs-btn-primary text-xs"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t(locale, 'installments.addPlan')}</span>
        </button>
      </div>

      {summaryTotals.length > 0 && (
        <section className="cs-surface grid grid-cols-1 gap-4 rounded-xl p-5 sm:grid-cols-3">
          {summaryTotals.map((tot) => (
            <div key={tot.currency} className="contents">
              <div>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t(locale, 'installments.summaryRemaining')} ({tot.currency})
                </div>
                <div className="mt-1 text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
                  <Money minor={tot.installmentRemainingMinor} currency={tot.currency} />
                </div>
              </div>
              <div>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t(locale, 'installments.summaryMonthly')} ({tot.currency})
                </div>
                <div className="mt-1 text-xl font-semibold" style={{ color: 'var(--accent)' }}>
                  <Money minor={tot.installmentMonthlyMinor} currency={tot.currency} />
                </div>
              </div>
            </div>
          ))}
          <div className="flex flex-col justify-center">
            <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
              {t(locale, 'common.active')}
            </div>
            <div className="tabular-nums mt-1 text-xl font-semibold" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'installments.activePlansCount', { n: activeCount })}
            </div>
          </div>
        </section>
      )}

      {installments.length === 0 ? (
        <section className="cs-surface flex flex-col items-center justify-center rounded-2xl px-8 py-14 text-center">
          <Layers className="mb-3 h-8 w-8" style={{ color: 'var(--accent)' }} aria-hidden="true" />
          <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t(locale, 'installments.emptyTitle')}
          </h2>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {t(locale, 'installments.emptyBody')}
          </p>
        </section>
      ) : (
        <div className="space-y-3">
          {installments.map((plan) => {
            const card = cardById.get(plan.cardId)
            const curr = card?.currency ?? 'CNY'
            const progressPct = Math.min(100, Math.max(0, plan.progress.progressBps / 100))

            return (
              <article
                key={plan.id}
                data-testid="installment-row"
                className={`cs-surface rounded-xl p-5 ${plan.status === 'cancelled' ? 'opacity-70' : ''}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {plan.title}
                      </h2>
                      <Badge tone={statusTone(plan.status)}>
                        {plan.status === 'completed'
                          ? t(locale, 'common.completed')
                          : plan.status === 'cancelled'
                            ? t(locale, 'common.cancelled')
                            : t(locale, 'common.active')}
                      </Badge>
                    </div>
                    <div className="mt-1 flex items-center gap-2.5 text-xs" style={{ color: 'var(--text-muted)' }}>
                      <span>{card?.name ?? plan.cardId}</span>
                      <span>·</span>
                      <span className="tabular-nums">{plan.startMonth}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {plan.status === 'active' && (
                      <button
                        type="button"
                        data-testid="inst-mark-paid"
                        disabled={readOnly || busyId === plan.id}
                        onClick={() => void handleMarkPaid(plan)}
                        className="cs-btn-primary py-1.5 px-3 text-xs"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t(locale, 'installments.markPaid')}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => {
                        setEditingPlan(plan)
                        setFormOpen(true)
                      }}
                      className="cs-btn-secondary py-1.5 px-2.5 text-xs"
                    >
                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t(locale, 'common.edit')}</span>
                    </button>

                    {plan.status !== 'completed' && (
                      <button
                        type="button"
                        disabled={readOnly || busyId === plan.id}
                        onClick={() => void handleCancelToggle(plan)}
                        className="cs-btn-ghost py-1.5 px-2.5 text-xs"
                      >
                        {plan.status === 'cancelled' ? (
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {t(
                            locale,
                            plan.status === 'cancelled'
                              ? 'installments.restorePlan'
                              : 'installments.cancelPlan'
                          )}
                        </span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={readOnly || busyId === plan.id}
                      onClick={() => setDeletingPlan(plan)}
                      className="cs-btn-ghost py-1.5 px-2 text-xs"
                      style={{ color: 'var(--danger)' }}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
                  <div className="lg:col-span-5">
                    <div className="mb-1.5 flex items-center justify-between text-xs tabular-nums">
                      <span style={{ color: 'var(--text-secondary)' }}>
                        {t(locale, 'installments.progressLabel', {
                          paid: plan.paidTerms,
                          total: plan.totalTerms
                        })}
                      </span>
                      <span style={{ color: 'var(--text-muted)' }}>{progressPct.toFixed(0)}%</span>
                    </div>
                    <div
                      className="h-2 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--bg-elevated)' }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${progressPct}%`,
                          backgroundColor:
                            plan.status === 'completed' ? 'var(--success)' : 'var(--accent)'
                        }}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-3 text-xs lg:col-span-7">
                    <div>
                      <div style={{ color: 'var(--text-muted)' }}>
                        {t(locale, 'installments.remainingPrincipal')}
                      </div>
                      <div className="mt-0.5 font-semibold" style={{ color: 'var(--text-primary)' }}>
                        <Money minor={plan.progress.remainingPrincipalMinor} currency={curr} />
                      </div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--text-muted)' }}>
                        {t(locale, 'installments.nextTerm')}
                      </div>
                      <div className="tabular-nums mt-0.5 font-medium" style={{ color: 'var(--text-secondary)' }}>
                        {plan.progress.nextTermMonth ?? '—'}
                      </div>
                    </div>
                    <div>
                      <div style={{ color: 'var(--text-muted)' }}>
                        {t(locale, 'installments.nextTermAmount')}
                      </div>
                      <div className="mt-0.5 font-semibold" style={{ color: 'var(--accent)' }}>
                        <Money minor={plan.progress.nextTermAmountMinor} currency={curr} />
                      </div>
                    </div>
                  </div>
                </div>

                {plan.note.trim().length > 0 && (
                  <div
                    className="mt-3 border-t pt-2.5 text-xs"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
                  >
                    {maskText(plan.note, privacyMode)}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}

      {formOpen && (
        <Suspense fallback={null}>
          <InstallmentFormModal
            open={formOpen}
            editingPlan={editingPlan}
            onClose={() => setFormOpen(false)}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={Boolean(deletingPlan)}
        title={t(locale, 'installments.deleteConfirmTitle')}
        body={t(locale, 'installments.deleteConfirmBody', { title: deletingPlan?.title ?? '' })}
        confirmLabel={t(locale, 'installments.deletePlan')}
        danger
        busy={Boolean(busyId)}
        onCancel={() => setDeletingPlan(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  )
}
