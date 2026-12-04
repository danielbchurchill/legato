import type { ReactNode, Ref } from 'react'

/* A section's label: 12/16 500 ink-2 with +0.02em tracking, lowercase, and
 * an optional trailer on the right — a mono count, or a link ("see all").
 * This is the v2 replacement for SectionHeader's header-rule-row rhythm:
 * sections are separated by space now, not by rules.
 *
 * `headingRef` makes the heading a place focus can be put, not one Tab
 * stops at: a section that replaces the control that had focus moves focus
 * to its heading (#616). It draws no ring, being a heading, not a control. */

export function SectionLabel({
  children,
  count,
  action,
  className = '',
  headingRef,
}: {
  children: ReactNode
  count?: number | string
  action?: ReactNode
  className?: string
  headingRef?: Ref<HTMLHeadingElement>
}) {
  return (
    <div className={`flex items-center justify-between gap-[8px] ${className}`}>
      <h3
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
        className={`text-label text-[var(--color-ink-2)] ${headingRef ? 'outline-none' : ''}`}
      >
        {children}
      </h3>
      {count != null && <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">{count}</span>}
      {action}
    </div>
  )
}
