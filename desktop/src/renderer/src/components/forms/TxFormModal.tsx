import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { t, translateError } from '@shared/i18n'
import { formatMinor, parseMajorToMinor } from '@shared/money'
import { TX_CATEGORIES, TX_TYPES, type TxType } from '@shared/types'
import { getApi } from '../../lib/api'
import { categoryLabelKey, isIsoDate, txTypeLabelKey } from '../../lib/formatters'
import { useAppStore } from '../../stores/useAppStore'
import { Modal } from '../common/Modal'
import { SensitiveInput } from '../common/SensitiveInput'

interface TxFormModalProps {
  open: boolean
  initialCardId?: string
  initialTxType?: TxType
  onClose: () => void
  onSaved?: () => void
}

export function TxFormModal({
  open,
  initialCardId,
  initialTxType = 'spend',
  onClose,
  onSaved
}: TxFormModalProps) {
  const snapshot = useAppStore((s) => s.snapshot)
  const settings = useAppStore((s) => s.settings)
  const storage = useAppStore((s) => s.storage)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const pushToast = useAppStore((s) => s.pushToast)

  const locale = settings.locale
  const privacyMode = settings.privacyMode
  const readOnly = storage.mode === 'read_only'

  const cards = useMemo(() => snapshot?.cards ?? [], [snapshot])
  const activeCards = useMemo(() => cards.filter((c) => !c.archivedAt), [cards])
  const selectableCards = activeCards.length > 0 ? activeCards : cards

  const [cardId, setCardId] = useState('')
  const [txType, setTxType] = useState<TxType>(initialTxType)
  const [amountText, setAmountText] = useState('')
  const [txDate, setTxDate] = useState('')
  const [category, setCategory] = useState<string>('general')
  const [merchant, setMerchant] = useState('')
  const [note, setNote] = useState('')
  const [statementId, setStatementId] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setError('')
    const defaultCard =
      (initialCardId && selectableCards.find((c) => c.id === initialCardId)?.id) ||
      selectableCards[0]?.id ||
      ''
    setCardId(defaultCard)
    setTxType(initialTxType)
    setAmountText('')
    setTxDate(snapshot?.today ?? new Date().toISOString().slice(0, 10))
    setCategory('general')
    setMerchant('')
    setNote('')
    setStatementId('')
  }, [open, initialCardId, initialTxType, selectableCards, snapshot?.today])

  const selectedCard = useMemo(
    () => cards.find((c) => c.id === cardId),
    [cards, cardId]
  )

  const cardStatements = useMemo(() => {
    if (!snapshot || !cardId) return []
    return snapshot.statements
      .filter((st) => st.cardId === cardId)
      .sort((a, b) => b.dueDate.localeCompare(a.dueDate))
  }, [snapshot, cardId])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (readOnly || saving) return

    if (!selectedCard) {
      setError(t(locale, 'ledger.validationCard'))
      return
    }
    const amountMinor = parseMajorToMinor(amountText, selectedCard.currency)
    if (amountMinor === null || amountMinor <= 0) {
      setError(t(locale, 'ledger.validationAmount'))
      return
    }
    if (!isIsoDate(txDate)) {
      setError(t(locale, 'ledger.validationDate'))
      return
    }

    setSaving(true)
    setError('')
    try {
      const res = await getApi().recordTransaction({
        cardId: selectedCard.id,
        txType,
        txDate: txDate.trim(),
        amountMinor,
        category,
        merchant: merchant.trim(),
        note: note.trim(),
        statementId: txType === 'repayment' && statementId ? statementId : null
      })
      if (!res.ok) {
        setError(translateError(locale, res.code))
        return
      }
      await refreshSnapshot()
      pushToast('success', t(locale, 'ledger.txSavedToast'))
      onSaved?.()
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={t(locale, 'ledger.recordTx')}>
      <form data-testid="tx-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'ledger.txCard')}
            </label>
            <select
              data-testid="tx-card"
              value={cardId}
              onChange={(e) => {
                setCardId(e.target.value)
                setStatementId('')
              }}
              className="cs-input"
            >
              {selectableCards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.issuer ? `${c.name} (${c.issuer})` : c.name} · {c.currency}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'ledger.txType')}
            </label>
            <select
              data-testid="tx-type"
              value={txType}
              onChange={(e) => {
                const next = e.target.value as TxType
                setTxType(next)
                if (next !== 'repayment') setStatementId('')
              }}
              className="cs-input"
            >
              {TX_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(locale, txTypeLabelKey(type))}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'ledger.txAmount')} {selectedCard ? `(${selectedCard.currency})` : ''}
            </label>
            <SensitiveInput
              data-testid="tx-amount"
              kind="decimal"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              placeholder="0.00"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'ledger.txDate')}
            </label>
            <input
              data-testid="tx-date"
              type="date"
              value={txDate}
              onChange={(e) => setTxDate(e.target.value)}
              className="cs-input tabular-nums"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'ledger.txCategory')}
            </label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="cs-input"
            >
              {TX_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {t(locale, categoryLabelKey(cat))}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'ledger.txMerchant')}
            </label>
            <SensitiveInput
              data-testid="tx-merchant"
              kind="text"
              value={merchant}
              onChange={(e) => setMerchant(e.target.value)}
              placeholder={t(locale, 'ledger.txMerchantPlaceholder')}
            />
          </div>
        </div>

        {txType === 'repayment' && (
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'ledger.txStatement')}
            </label>
            <select
              data-testid="tx-statement"
              value={statementId}
              onChange={(e) => setStatementId(e.target.value)}
              className="cs-input"
            >
              <option value="">{t(locale, 'ledger.txStatementNone')}</option>
              {cardStatements.map((st) => (
                <option key={st.id} value={st.id}>
                  {privacyMode
                    ? t(locale, 'ledger.txStatementOptionMasked', { cycle: st.cycleMonth })
                    : t(locale, 'ledger.txStatementOption', {
                        cycle: st.cycleMonth,
                        remaining: formatMinor(st.remainingMinor, selectedCard?.currency ?? 'CNY')
                      })}
                </option>
              ))}
            </select>
          </div>
        )}

        <div>
          <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
            {t(locale, 'ledger.txNote')}
          </label>
          <SensitiveInput
            kind="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t(locale, 'ledger.txNotePlaceholder')}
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
            data-testid="tx-save"
            disabled={readOnly || saving || selectableCards.length === 0}
            className="cs-btn-primary"
          >
            {t(locale, 'common.save')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
