import { formatMoneyDisplay } from '../../lib/privacy'
import { useAppStore } from '../../stores/useAppStore'

interface MoneyProps {
  minor: number
  currency: string
  signed?: boolean
  className?: string
}

export function Money({ minor, currency, signed = false, className = '' }: MoneyProps) {
  const privacyMode = useAppStore((s) => s.settings.privacyMode)
  const display = formatMoneyDisplay(minor, currency, privacyMode, { signed })

  return <span className={`tabular-nums ${className}`}>{display}</span>
}
