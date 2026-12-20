import { useEffect, useState, type FormEvent } from 'react'
import { Check } from 'lucide-react'
import { t, translateError } from '@shared/i18n'
import { minorToInput, parseMajorToMinor } from '@shared/money'
import {
  ACCENT_COLORS,
  ANNUAL_FEE_MODES,
  CURRENCIES,
  type AnnualFeeMode,
  type CardView,
  type CurrencyCode,
  type RepayMode
} from '@shared/types'
import { getApi } from '../../lib/api'
import { useAppStore } from '../../stores/useAppStore'
import { Modal } from '../common/Modal'
import { SensitiveInput } from '../common/SensitiveInput'

const REMIND_DAY_OPTIONS = [0, 1, 3, 5, 7]

interface CardFormModalProps {
  open: boolean
  editingCard: CardView | null
  onClose: () => void
  onSaved?: () => void
}

export function CardFormModal({ open, editingCard, onClose, onSaved }: CardFormModalProps) {
  const settings = useAppStore((s) => s.settings)
  const storage = useAppStore((s) => s.storage)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const pushToast = useAppStore((s) => s.pushToast)
  const locale = settings.locale
  const readOnly = storage.mode === 'read_only'

  const [name, setName] = useState('')
  const [issuer, setIssuer] = useState('')
  const [last4, setLast4] = useState('')
  const [currency, setCurrency] = useState<CurrencyCode>(settings.defaultCurrency)
  const [limitText, setLimitText] = useState('')
  const [billingDay, setBillingDay] = useState('5')
  const [dueDay, setDueDay] = useState('25')
  const [repayMode, setRepayMode] = useState<RepayMode>('manual')
  const [remindDays, setRemindDays] = useState<number[]>([3, 1, 0])
  const [reminderEnabled, setReminderEnabled] = useState(true)
  const [annualFeeMode, setAnnualFeeMode] = useState<AnnualFeeMode>('none')
  const [annualFeeText, setAnnualFeeText] = useState('0')
  const [annualFeeTargetCount, setAnnualFeeTargetCount] = useState('6')
  const [annualFeeTargetText, setAnnualFeeTargetText] = useState('0')
  const [annualFeeCycleStart, setAnnualFeeCycleStart] = useState('')
  const [annualFeeManualSwipes, setAnnualFeeManualSwipes] = useState('0')
  const [annualFeeWaived, setAnnualFeeWaived] = useState(false)
  const [accentColor, setAccentColor] = useState<string>(ACCENT_COLORS[0])
  const [memo, setMemo] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setError('')
    if (editingCard) {
      setName(editingCard.name)
      setIssuer(editingCard.issuer)
      setLast4(editingCard.last4)
      setCurrency(editingCard.currency)
      setLimitText(minorToInput(editingCard.creditLimitMinor, editingCard.currency))
      setBillingDay(String(editingCard.billingDay))
      setDueDay(String(editingCard.dueDay))
      setRepayMode(editingCard.repayMode)
      setRemindDays(editingCard.remindDays)
      setReminderEnabled(editingCard.reminderEnabled)
      setAnnualFeeMode(editingCard.annualFeeMode)
      setAnnualFeeText(minorToInput(editingCard.annualFeeMinor, editingCard.currency))
      setAnnualFeeTargetCount(String(editingCard.annualFeeTargetCount))
      setAnnualFeeTargetText(minorToInput(editingCard.annualFeeTargetMinor, editingCard.currency))
      setAnnualFeeCycleStart(editingCard.annualFeeCycleStart)
      setAnnualFeeManualSwipes(String(editingCard.annualFeeManualSwipes))
      setAnnualFeeWaived(editingCard.annualFeeWaived)
      setAccentColor(editingCard.accentColor || ACCENT_COLORS[0])
      setMemo(editingCard.memo)
    } else {
      setName('')
      setIssuer('')
      setLast4('')
      setCurrency(settings.defaultCurrency)
      setLimitText('')
      setBillingDay('5')
      setDueDay('25')
      setRepayMode('manual')
      setRemindDays([3, 1, 0])
      setReminderEnabled(true)
      setAnnualFeeMode('none')
      setAnnualFeeText('0')
      setAnnualFeeTargetCount('6')
      setAnnualFeeTargetText('0')
      setAnnualFeeCycleStart('')
      setAnnualFeeManualSwipes('0')
      setAnnualFeeWaived(false)
      setAccentColor(ACCENT_COLORS[0])
      setMemo('')
    }
  }, [open, editingCard, settings.defaultCurrency])

  const toggleRemindDay = (day: number) => {
    setRemindDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => b - a)
    )
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (readOnly || saving) return

    const trimmedName = name.trim()
    if (!trimmedName) {
      setError(t(locale, 'cards.validationName'))
      return
    }
    const cleanLast4 = last4.trim()
    if (cleanLast4.length > 0 && !/^\d{4}$/.test(cleanLast4)) {
      setError(t(locale, 'cards.validationLast4'))
      return
    }
    const creditLimitMinor =
      limitText.trim() === '' ? 0 : parseMajorToMinor(limitText, currency)
    if (creditLimitMinor === null || creditLimitMinor < 0) {
      setError(t(locale, 'cards.validationLimit'))
      return
    }
    const bDay = Number.parseInt(billingDay, 10)
    const dDay = Number.parseInt(dueDay, 10)
    if (
      !Number.isInteger(bDay) ||
      bDay < 1 ||
      bDay > 31 ||
      !Number.isInteger(dDay) ||
      dDay < 1 ||
      dDay > 31
    ) {
      setError(t(locale, 'cards.validationDay'))
      return
    }

    const feeMinor =
      annualFeeMode === 'none' || annualFeeText.trim() === ''
        ? 0
        : (parseMajorToMinor(annualFeeText, currency) ?? 0)
    const targetMinor =
      annualFeeMode === 'spend_amount' && annualFeeTargetText.trim() !== ''
        ? (parseMajorToMinor(annualFeeTargetText, currency) ?? 0)
        : 0
    const targetCount =
      annualFeeMode === 'swipe_count'
        ? Math.max(0, Number.parseInt(annualFeeTargetCount, 10) || 0)
        : 0
    const manualSwipes =
      annualFeeMode === 'swipe_count'
        ? Math.max(0, Number.parseInt(annualFeeManualSwipes, 10) || 0)
        : 0

    setSaving(true)
    setError('')
    try {
      const res = await getApi().upsertCard({
        id: editingCard?.id,
        name: trimmedName,
        issuer: issuer.trim(),
        last4: cleanLast4,
        currency,
        creditLimitMinor,
        billingDay: bDay,
        dueDay: dDay,
        repayMode,
        remindDays,
        reminderEnabled,
        annualFeeMode,
        annualFeeMinor: feeMinor,
        annualFeeTargetCount: targetCount,
        annualFeeTargetMinor: targetMinor,
        annualFeeCycleStart: annualFeeCycleStart.trim(),
        annualFeeManualSwipes: manualSwipes,
        annualFeeWaived,
        accentColor,
        memo: memo.trim()
      })
      if (!res.ok) {
        setError(translateError(locale, res.code))
        return
      }
      await refreshSnapshot()
      pushToast('success', t(locale, 'cards.savedToast'))
      onSaved?.()
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t(locale, editingCard ? 'cards.editCard' : 'cards.addCard')}
      maxWidthClass="max-w-2xl"
    >
      <form data-testid="card-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'cards.cardName')} *
            </label>
            <input
              data-testid="card-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t(locale, 'cards.cardNamePlaceholder')}
              className="cs-input"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'cards.issuer')}
            </label>
            <input
              data-testid="card-issuer"
              type="text"
              value={issuer}
              onChange={(e) => setIssuer(e.target.value)}
              placeholder={t(locale, 'cards.issuerPlaceholder')}
              className="cs-input"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'cards.last4')}
            </label>
            <SensitiveInput
              data-testid="card-last4"
              kind="numeric"
              maxLength={4}
              value={last4}
              onChange={(e) => setLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
              placeholder={t(locale, 'cards.last4Placeholder')}
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'cards.currency')}
            </label>
            <select
              data-testid="card-currency"
              value={currency}
              onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
              className="cs-input"
            >
              {CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'cards.creditLimit')} ({currency})
            </label>
            <SensitiveInput
              data-testid="card-limit"
              kind="decimal"
              value={limitText}
              onChange={(e) => setLimitText(e.target.value)}
              placeholder="50000"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'cards.repayMode')}
            </label>
            <select
              value={repayMode}
              onChange={(e) => setRepayMode(e.target.value as RepayMode)}
              className="cs-input"
            >
              <option value="manual">{t(locale, 'cards.repayManual')}</option>
              <option value="auto_debit">{t(locale, 'cards.repayAutoDebit')}</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'cards.billingDay')}
            </label>
            <input
              data-testid="card-billing-day"
              type="number"
              min={1}
              max={31}
              value={billingDay}
              onChange={(e) => setBillingDay(e.target.value)}
              className="cs-input tabular-nums"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'cards.dueDay')}
            </label>
            <input
              data-testid="card-due-day"
              type="number"
              min={1}
              max={31}
              value={dueDay}
              onChange={(e) => setDueDay(e.target.value)}
              className="cs-input tabular-nums"
            />
          </div>
        </div>

        <div
          className="border-t pt-3.5"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'cards.remindDays')}
            </span>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
              <input
                type="checkbox"
                checked={reminderEnabled}
                onChange={(e) => setReminderEnabled(e.target.checked)}
                className="h-3.5 w-3.5 accent-[var(--accent)]"
              />
              <span>{t(locale, 'cards.reminderEnabled')}</span>
            </label>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {REMIND_DAY_OPTIONS.map((day) => {
              const active = remindDays.includes(day)
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleRemindDay(day)}
                  className="rounded-md border px-2.5 py-1 text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-input)',
                    borderColor: active ? 'var(--accent-border)' : 'var(--border-default)',
                    color: active ? 'var(--accent)' : 'var(--text-secondary)'
                  }}
                >
                  {day === 0 ? t(locale, 'cards.remindDayZero') : t(locale, 'cards.remindDayN', { n: day })}
                </button>
              )
            })}
          </div>
        </div>

        <div
          className="space-y-3 border-t pt-3.5"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                {t(locale, 'cards.annualFeeMode')}
              </label>
              <select
                value={annualFeeMode}
                onChange={(e) => setAnnualFeeMode(e.target.value as AnnualFeeMode)}
                className="cs-input"
              >
                {ANNUAL_FEE_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {mode === 'none'
                      ? t(locale, 'cards.feeModeNone')
                      : mode === 'swipe_count'
                        ? t(locale, 'cards.feeModeSwipeCount')
                        : mode === 'spend_amount'
                          ? t(locale, 'cards.feeModeSpendAmount')
                          : t(locale, 'cards.feeModeFixed')}
                  </option>
                ))}
              </select>
            </div>

            {annualFeeMode !== 'none' && (
              <div>
                <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'cards.annualFeeAmount')} ({currency})
                </label>
                <SensitiveInput
                  kind="decimal"
                  value={annualFeeText}
                  onChange={(e) => setAnnualFeeText(e.target.value)}
                />
              </div>
            )}
          </div>

          {annualFeeMode !== 'none' && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {annualFeeMode === 'swipe_count' && (
                <>
                  <div>
                    <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                      {t(locale, 'cards.annualFeeTargetCount')}
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={annualFeeTargetCount}
                      onChange={(e) => setAnnualFeeTargetCount(e.target.value)}
                      className="cs-input tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                      {t(locale, 'cards.annualFeeManualSwipes')}
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={annualFeeManualSwipes}
                      onChange={(e) => setAnnualFeeManualSwipes(e.target.value)}
                      className="cs-input tabular-nums"
                    />
                  </div>
                </>
              )}

              {annualFeeMode === 'spend_amount' && (
                <div>
                  <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t(locale, 'cards.annualFeeTargetAmount')} ({currency})
                  </label>
                  <SensitiveInput
                    kind="decimal"
                    value={annualFeeTargetText}
                    onChange={(e) => setAnnualFeeTargetText(e.target.value)}
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'cards.annualFeeCycleStart')}
                </label>
                <input
                  type="date"
                  value={annualFeeCycleStart}
                  onChange={(e) => setAnnualFeeCycleStart(e.target.value)}
                  className="cs-input tabular-nums"
                />
              </div>

              <div className="flex items-end pb-2">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  <input
                    type="checkbox"
                    checked={annualFeeWaived}
                    onChange={(e) => setAnnualFeeWaived(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[var(--accent)]"
                  />
                  <span>{t(locale, 'cards.annualFeeWaived')}</span>
                </label>
              </div>
            </div>
          )}
        </div>

        <div
          className="space-y-3 border-t pt-3.5"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div>
            <span className="mb-1.5 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'cards.accentColor')}
            </span>
            <div className="flex flex-wrap gap-2">
              {ACCENT_COLORS.map((swatch) => {
                const selected = accentColor === swatch
                return (
                  <button
                    key={swatch}
                    type="button"
                    aria-label={swatch}
                    aria-pressed={selected}
                    onClick={() => setAccentColor(swatch)}
                    className="flex h-7 w-7 items-center justify-center rounded-full border-2 transition-transform"
                    style={{
                      backgroundColor: swatch,
                      borderColor: selected ? 'var(--text-primary)' : 'transparent'
                    }}
                  >
                    {selected && <Check className="h-3.5 w-3.5 text-[#0E1214]" aria-hidden="true" />}
                  </button>
                )
              })}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'cards.memo')}
            </label>
            <SensitiveInput
              data-testid="card-memo"
              kind="text"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder={t(locale, 'cards.memoPlaceholder')}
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
            data-testid="card-save"
            disabled={readOnly || saving}
            className="cs-btn-primary"
          >
            {t(locale, 'common.save')}
          </button>
        </div>
      </form>
    </Modal>
  )
}
