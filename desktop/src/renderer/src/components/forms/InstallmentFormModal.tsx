import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { t, translateError } from '@shared/i18n'
import { minorToInput, parseMajorToMinor } from '@shared/money'
import type { InstallmentView } from '@shared/types'
import { getApi } from '../../lib/api'
import { isYearMonth } from '../../lib/formatters'
import { useAppStore } from '../../stores/useAppStore'
import { Modal } from '../common/Modal'
import { SensitiveInput } from '../common/SensitiveInput'

interface InstallmentFormModalProps {
  open: boolean
  editingPlan: InstallmentView | null
  onClose: () => void
}

export function InstallmentFormModal({
  open,
  editingPlan,
  onClose
}: InstallmentFormModalProps) {
  const snapshot = useAppStore((s) => s.snapshot)
  const settings = useAppStore((s) => s.settings)
  const storage = useAppStore((s) => s.storage)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const pushToast = useAppStore((s) => s.pushToast)

  const locale = settings.locale
  const readOnly = storage.mode === 'read_only'
  const cards = useMemo(() => snapshot?.cards ?? [], [snapshot])
  const todayMonth = (snapshot?.today ?? new Date().toISOString().slice(0, 10)).slice(0, 7)

  const [cardId, setCardId] = useState('')
  const [title, setTitle] = useState('')
  const [principalText, setPrincipalText] = useState('')
  const [totalTerms, setTotalTerms] = useState('12')
  const [paidTerms, setPaidTerms] = useState('0')
  const [monthlyFeeText, setMonthlyFeeText] = useState('0')
  const [startMonth, setStartMonth] = useState(todayMonth)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setError('')
    if (editingPlan) {
      const card = cards.find((c) => c.id === editingPlan.cardId)
      const curr = card?.currency ?? 'CNY'
      setCardId(editingPlan.cardId)
      setTitle(editingPlan.title)
      setPrincipalText(minorToInput(editingPlan.totalPrincipalMinor, curr))
      setTotalTerms(String(editingPlan.totalTerms))
      setPaidTerms(String(editingPlan.paidTerms))
      setMonthlyFeeText(minorToInput(editingPlan.monthlyFeeMinor, curr))
      setStartMonth(editingPlan.startMonth)
      setNote(editingPlan.note)
    } else {
      const firstCard = cards.find((c) => !c.archivedAt) ?? cards[0]
      setCardId(firstCard?.id ?? '')
      setTitle('')
      setPrincipalText('')
      setTotalTerms('12')
      setPaidTerms('0')
      setMonthlyFeeText('0')
      setStartMonth(todayMonth)
      setNote('')
    }
  }, [open, editingPlan, cards, todayMonth])

  const selectedCard = useMemo(() => cards.find((c) => c.id === cardId), [cards, cardId])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (readOnly || saving) return

    if (!selectedCard) {
      setError(t(locale, 'ledger.validationCard'))
      return
    }
    const trimmedTitle = title.trim()
    if (!trimmedTitle) {
      setError(t(locale, 'installments.validationTitle'))
      return
    }
    const totalPrincipalMinor = parseMajorToMinor(principalText, selectedCard.currency)
    if (totalPrincipalMinor === null || totalPrincipalMinor <= 0) {
      setError(t(locale, 'installments.validationPrincipal'))
      return
    }
    const terms = Number.parseInt(totalTerms, 10)
    if (!Number.isInteger(terms) || terms < 1 || terms > 120) {
      setError(t(locale, 'installments.validationTerms'))
      return
    }
    const paid = Number.parseInt(paidTerms, 10)
    if (!Number.isInteger(paid) || paid < 0 || paid > terms) {
      setError(t(locale, 'installments.validationPaidTerms'))
      return
    }
    if (!isYearMonth(startMonth)) {
      setError(t(locale, 'ledger.validationCycleMonth'))
      return
    }
    const monthlyFeeMinor =
      monthlyFeeText.trim() === ''
        ? 0
        : (parseMajorToMinor(monthlyFeeText, selectedCard.currency) ?? 0)

    setSaving(true)
    setError('')
    try {
      const res = await getApi().upsertInstallment({
        id: editingPlan?.id,
        cardId: selectedCard.id,
        title: trimmedTitle,
        totalPrincipalMinor,
        totalTerms: terms,
        paidTerms: paid,
        monthlyFeeMinor,
        startMonth: startMonth.trim(),
        note: note.trim()
      })
      if (!res.ok) {
        setError(translateError(locale, res.code))
        return
      }
      await refreshSnapshot()
      pushToast('success', t(locale, 'installments.savedToast'))
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t(locale, editingPlan ? 'installments.editPlan' : 'installments.addPlan')}
    >
      <form
        data-testid="installment-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-4"
      >
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'installments.planCard')}
            </label>
            <select
              value={cardId}
              onChange={(e) => setCardId(e.target.value)}
              className="cs-input"
            >
              {cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.issuer ? `${c.name} (${c.issuer})` : c.name} · {c.currency}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'installments.planTitle')} *
            </label>
            <input
              data-testid="inst-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t(locale, 'installments.planTitlePlaceholder')}
              className="cs-input"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'installments.totalPrincipal')} {selectedCard ? `(${selectedCard.currency})` : ''}
            </label>
            <SensitiveInput
              data-testid="inst-principal"
              kind="decimal"
              value={principalText}
              onChange={(e) => setPrincipalText(e.target.value)}
              placeholder="12000"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'installments.totalTerms')}
            </label>
            <input
              data-testid="inst-terms"
              type="number"
              min={1}
              max={120}
              value={totalTerms}
              onChange={(e) => setTotalTerms(e.target.value)}
              className="cs-input tabular-nums"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'installments.paidTerms')}
            </label>
            <input
              type="number"
              min={0}
              max={120}
              value={paidTerms}
              onChange={(e) => setPaidTerms(e.target.value)}
              className="cs-input tabular-nums"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'installments.monthlyFee')}
            </label>
            <SensitiveInput
              kind="decimal"
              value={monthlyFeeText}
              onChange={(e) => setMonthlyFeeText(e.target.value)}
              placeholder="0"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'installments.startMonth')}
            </label>
            <input
              type="month"
              value={startMonth}
              onChange={(e) => setStartMonth(e.target.value)}
              className="cs-input tabular-nums"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'common.note')}
            </label>
            <SensitiveInput
              kind="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>

        {error && (
          <div
            data-testid="form-error"
            role="alert"
            className="rounded-lg border px-3 py-2 text-xs font-medium"
            style={{
              backgroundColor: 'var(--danger-soft)',
              borderColor: 'var(--danger-border)',
              color: 'var(--danger)'
            }}
          >
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-2">
          <button type="button" onClick={onClose} className="cs-btn-secondary" disabled={saving}>
            {t(locale, 'common.cancel')}
          </button>
          <button
            type="submit"
            data-testid="inst-save"
            disabled={readOnly || saving || cards.length === 0}
            className="cs-btn-primary"
          >
            {t(locale, 'common.save')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
