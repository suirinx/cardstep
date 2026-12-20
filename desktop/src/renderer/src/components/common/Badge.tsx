import type { ReactNode } from 'react'

export type BadgeTone = 'neutral' | 'gold' | 'success' | 'warning' | 'danger'

interface BadgeProps {
  tone?: BadgeTone
  children: ReactNode
  className?: string
  'data-testid'?: string
}

const TONE_STYLES: Record<BadgeTone, { bg: string; color: string; border: string }> = {
  neutral: {
    bg: 'var(--bg-elevated)',
    color: 'var(--text-secondary)',
    border: 'var(--border-subtle)'
  },
  gold: {
    bg: 'var(--accent-soft)',
    color: 'var(--accent)',
    border: 'var(--accent-border)'
  },
  success: {
    bg: 'var(--success-soft)',
    color: 'var(--success)',
    border: 'var(--success-border)'
  },
  warning: {
    bg: 'var(--warning-soft)',
    color: 'var(--warning)',
    border: 'var(--warning-border)'
  },
  danger: {
    bg: 'var(--danger-soft)',
    color: 'var(--danger)',
    border: 'var(--danger-border)'
  }
}

export function Badge({
  tone = 'neutral',
  children,
  className = '',
  'data-testid': testId
}: BadgeProps) {
  const style = TONE_STYLES[tone]
  return (
    <span
      data-testid={testId}
      style={{
        backgroundColor: style.bg,
        color: style.color,
        borderColor: style.border
      }}
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium leading-4 whitespace-nowrap ${className}`}
    >
      {children}
    </span>
  )
}
