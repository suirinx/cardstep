import type { InputHTMLAttributes } from 'react'
import { useAppStore } from '../../stores/useAppStore'

interface SensitiveInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  /** 'numeric' for last4/PIN, 'decimal' for money amounts, 'text' for memos/merchants/paths */
  kind?: 'decimal' | 'numeric' | 'text'
  /** Force password masking regardless of privacyMode (e.g., encryption passphrases). */
  alwaysMasked?: boolean
}

export function SensitiveInput({
  kind = 'decimal',
  alwaysMasked = false,
  className = '',
  inputMode,
  ...rest
}: SensitiveInputProps) {
  const privacyMode = useAppStore((s) => s.settings.privacyMode)
  const resolvedInputMode =
    inputMode ?? (kind === 'decimal' ? 'decimal' : kind === 'numeric' ? 'numeric' : 'text')

  return (
    <input
      {...rest}
      type={alwaysMasked || privacyMode ? 'password' : 'text'}
      inputMode={resolvedInputMode}
      autoComplete="off"
      className={`cs-input ${kind !== 'text' ? 'tabular-nums' : ''} ${className}`}
    />
  )
}
