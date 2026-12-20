export function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="2"
        y="2"
        width="28"
        height="28"
        rx="7"
        fill="var(--bg-elevated)"
        stroke="var(--accent-border)"
        strokeWidth="1.5"
      />
      <rect x="7" y="18" width="18" height="4.5" rx="1.5" fill="var(--accent)" />
      <rect x="7" y="12" width="13" height="3.5" rx="1.2" fill="var(--accent)" fillOpacity="0.72" />
      <rect x="7" y="7.5" width="8" height="2.5" rx="1" fill="var(--accent)" fillOpacity="0.44" />
    </svg>
  )
}
