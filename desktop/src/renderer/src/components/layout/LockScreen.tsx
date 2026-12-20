import { useEffect, useState, type FormEvent } from 'react'
import { Delete, Lock, ShieldCheck } from 'lucide-react'
import { t, translateError } from '@shared/i18n'
import { getApi } from '../../lib/api'
import { useAppStore } from '../../stores/useAppStore'
import { BrandMark } from '../common/BrandMark'

const PAD_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9']

export function LockScreen() {
  const lock = useAppStore((s) => s.lock)
  const setLock = useAppStore((s) => s.setLock)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const locale = useAppStore((s) => s.settings.locale)

  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (lock.lockoutUntil <= Date.now()) return
    const timer = window.setInterval(() => {
      const next = Date.now()
      setNowMs(next)
      if (next >= lock.lockoutUntil) {
        window.clearInterval(timer)
      }
    }, 500)
    return () => window.clearInterval(timer)
  }, [lock.lockoutUntil])

  const lockoutRemainingSec = Math.max(0, Math.ceil((lock.lockoutUntil - nowMs) / 1000))
  const isLockedOut = lockoutRemainingSec > 0

  const appendDigit = (digit: string) => {
    if (submitting || isLockedOut) return
    setError('')
    setPin((prev) => (prev.length < 8 ? prev + digit : prev))
  }

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault()
    if (submitting || isLockedOut) return
    if (!/^\d{4,8}$/.test(pin)) {
      setError(t(locale, 'settings.pinInvalidFormat'))
      return
    }
    setSubmitting(true)
    setError('')
    try {
      const res = await getApi().unlock(pin)
      if (res.ok) {
        setPin('')
        setLock(res.data)
        if (!res.data.locked) {
          await refreshSnapshot()
        }
      } else {
        setPin('')
        setError(translateError(locale, res.code))
        const stateRes = await getApi().getLockState()
        if (stateRes.ok) {
          setLock(stateRes.data)
          setNowMs(Date.now())
        }
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      data-testid="lock-screen"
      className="fixed inset-0 z-[100] flex items-center justify-center p-6"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      <div
        className="w-full max-w-sm rounded-2xl border p-7"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
          boxShadow: 'var(--shadow-modal)'
        }}
      >
        <div className="flex flex-col items-center text-center">
          <div className="mb-4 flex items-center gap-2.5">
            <BrandMark size={34} />
            <span className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t(locale, 'brand.fullName')}
            </span>
          </div>
          <div
            className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--accent)'
            }}
          >
            <Lock className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="text-lg font-semibold" style={{ color: 'var(--text-primary)' }}>
            {t(locale, 'lock.title')}
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {t(locale, 'lock.subtitle')}
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-4">
          <div>
            <input
              data-testid="lock-pin-input"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              maxLength={8}
              value={pin}
              disabled={submitting || isLockedOut}
              placeholder={t(locale, 'lock.pinPlaceholder')}
              onChange={(e) => {
                setError('')
                setPin(e.target.value.replace(/\D/g, '').slice(0, 8))
              }}
              className="cs-input tabular-nums text-center text-lg tracking-[0.35em]"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            {PAD_DIGITS.map((digit) => (
              <button
                key={digit}
                type="button"
                disabled={submitting || isLockedOut}
                onClick={() => appendDigit(digit)}
                className="cs-btn-secondary tabular-nums py-2.5 text-base font-semibold"
              >
                {digit}
              </button>
            ))}
            <button
              type="button"
              disabled={submitting || isLockedOut || pin.length === 0}
              onClick={() => {
                setPin('')
                setError('')
              }}
              className="cs-btn-ghost py-2.5 text-xs"
            >
              {t(locale, 'lock.clearPin')}
            </button>
            <button
              type="button"
              disabled={submitting || isLockedOut}
              onClick={() => appendDigit('0')}
              className="cs-btn-secondary tabular-nums py-2.5 text-base font-semibold"
            >
              0
            </button>
            <button
              type="button"
              disabled={submitting || isLockedOut || pin.length === 0}
              aria-label={t(locale, 'lock.backspace')}
              onClick={() => setPin((prev) => prev.slice(0, -1))}
              className="cs-btn-ghost py-2.5"
            >
              <Delete className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          {(isLockedOut || error || lock.failedAttempts > 0) && (
            <div
              data-testid="form-error"
              role="alert"
              className="rounded-lg border px-3 py-2 text-center text-xs font-medium"
              style={{
                backgroundColor: 'var(--danger-soft)',
                borderColor: 'var(--danger-border)',
                color: 'var(--danger)'
              }}
            >
              {isLockedOut
                ? t(locale, 'lock.lockoutMessage', { seconds: lockoutRemainingSec })
                : error || t(locale, 'lock.failedCount', { n: lock.failedAttempts })}
            </div>
          )}

          <button
            type="submit"
            data-testid="lock-unlock-btn"
            disabled={submitting || isLockedOut || pin.length < 4}
            className="cs-btn-primary w-full py-2.5"
          >
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            <span>{submitting ? t(locale, 'lock.unlocking') : t(locale, 'lock.unlock')}</span>
          </button>
        </form>
      </div>
    </div>
  )
}
