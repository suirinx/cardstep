import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { t, translateError } from '@shared/i18n'
import { minorToInput, parseMajorToMinor } from '@shared/money'
import type { StatementView } from '@shared/types'
import { getApi } from '../../lib/api'
import { defaultStatementDatesForCard, isIsoDate, isYearMonth } from '../../lib/formatters'
import { useAppStore } from '../../stores/useAppStore'
import { Modal } from '../common/Modal'
import { SensitiveInput } from '../common/SensitiveInput'

interface StatementFormModalProps {
  open: boolean
  editingStatement: StatementView | null
  onClose: () => void
}

export function StatementFormModal({
  open,
  editingStatement,
  onClose
}: StatementFormModalProps) {
  const snapshot = useAppStore((s) => s.snapshot)
  const settings = useAppStore((s) => s.settings)
  const storage = useAppStore((s) => s.storage)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const pushToast = useAppStore((s) => s.pushToast)

  const locale = settings.locale
  const readOnly = storage.mode === 'read_only'
  const cards = useMemo(() => snapshot?.cards ?? [], [snapshot])
  const today = snapshot?.today ?? new Date().toISOString().slice(0, 10)

  const [cardId, setCardId] = useState('')
  const [cycleMonth, setCycleMonth] = useState('')
  const [statementDate, setStatementDate] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [totalText, setTotalText] = useState('')
  const [minPayText, setMinPayText] = useState('0')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setError('')
    if (editingStatement) {
      const card = cards.find((c) => c.id === editingStatement.cardId)
      const curr = card?.currency ?? 'CNY'
      setCardId(editingStatement.cardId)
      setCycleMonth(editingStatement.cycleMonth)
      setStatementDate(editingStatement.statementDate)
      setDueDate(editingStatement.dueDate)
      setTotalText(minorToInput(editingStatement.statementTotalMinor, curr))
      setMinPayText(minorToInput(editingStatement.minPaymentMinor, curr))
      setNote(editingStatement.note)
    } else {
      const firstCard = cards.find((c) => !c.archivedAt) ?? cards[0]
      const defaults = defaultStatementDatesForCard(firstCard, today)
      setCardId(firstCard?.id ?? '')
      setCycleMonth(defaults.cycleMonth)
      setStatementDate(defaults.statementDate)
      setDueDate(defaults.dueDate)
      setTotalText('')
      setMinPayText('0')
      setNote('')
    }
  }, [open, editingStatement, cards, today])

  const selectedCard = useMemo(() => cards.find((c) => c.id === cardId), [cards, cardId])

  const handleCardChange = (nextCardId: string) => {
    setCardId(nextCardId)
    if (!editingStatement) {
      const nextCard = cards.find((c) => c.id === nextCardId)
      const defaults = defaultStatementDatesForCard(nextCard, today)
      setCycleMonth(defaults.cycleMonth)
      setStatementDate(defaults.statementDate)
      setDueDate(defaults.dueDate)
    }
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (readOnly || saving) return

    if (!selectedCard) {
      setError(t(locale, 'ledger.validationCard'))
      return
    }
    if (!isYearMonth(cycleMonth)) {
      setError(t(locale, 'ledger.validationCycleMonth'))
      return
    }
    if (!isIsoDate(statementDate) || !isIsoDate(dueDate)) {
      setError(t(locale, 'ledger.validationDate'))
      return
    }
    const statementTotalMinor = parseMajorToMinor(totalText, selectedCard.currency)
    if (statementTotalMinor === null || statementTotalMinor < 0) {
      setError(t(locale, 'ledger.validationStmtTotal'))
      return
    }
    const minPaymentMinor =
      minPayText.trim() === ''
        ? 0
        : (parseMajorToMinor(minPayText, selectedCard.currency) ?? 0)

    setSaving(true)
    setError('')
    try {
      const res = await getApi().upsertStatement({
        id: editingStatement?.id,
        cardId: selectedCard.id,
        cycleMonth: cycleMonth.trim(),
        statementDate: statementDate.trim(),
        dueDate: dueDate.trim(),
        statementTotalMinor,
        minPaymentMinor,
        note: note.trim()
      })
      if (!res.ok) {
        setError(translateError(locale, res.code))
        return
      }
      await refreshSnapshot()
      pushToast('success', t(locale, 'ledger.stmtSavedToast'))
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t(locale, editingStatement ? 'ledger.editStatement' : 'ledger.addStatement')}
    >
      <form
        data-testid="statement-form"
        onSubmit={(e) => void handleSubmit(e)}
        className="space-y-4"
      >
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'ledger.txCard')}
            </label>
            <select
              value={cardId}
              disabled={Boolean(editingStatement)}
              onChange={(e) => handleCardChange(e.target.value)}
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
              {t(locale, 'ledger.stmtCycleMonth')}
            </label>
            <input
              type="month"
              value={cycleMonth}
              onChange={(e) => setCycleMonth(e.target.value)}
              className="cs-input tabular-nums"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'ledger.stmtDate')}
            </label>
            <input
              type="date"
              value={statementDate}
              onChange={(e) => setStatementDate(e.target.value)}
              className="cs-input tabular-nums"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'ledger.stmtDueDate')}
            </label>
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="cs-input tabular-nums"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'ledger.stmtTotal')} {selectedCard ? `(${selectedCard.currency})` : ''}
            </label>
            <SensitiveInput
              data-testid="stmt-total"
              kind="decimal"
              value={totalText}
              onChange={(e) => setTotalText(e.target.value)}
              placeholder="0.00"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'ledger.stmtMinPayment')}
            </label>
            <SensitiveInput
              kind="decimal"
              value={minPayText}
              onChange={(e) => setMinPayText(e.target.value)}
              placeholder="0.00"
            />
          </div>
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
            data-testid="stmt-save"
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
