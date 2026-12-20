import type { InputHTMLAttributes } from 'react'
import { useAppStore } from '../../stores/useAppStore'

interface SensitiveInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  /** 'numeric' for last4/PIN, 'decimal' for money amounts, 'text' for memos/merchants */
  kind?: 'decimal' | 'numeric' | 'text'
}

export function SensitiveInput({
  kind = 'decimal',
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
      type={privacyMode ? 'password' : 'text'}
      inputMode={resolvedInputMode}
      autoComplete="off"
      className={`cs-input ${kind !== 'text' ? 'tabular-nums' : ''} ${className}`}
    />
  )
}
