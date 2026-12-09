import type { ReactNode } from 'react'
import { SectionLabel } from '../../ui/SectionLabel'

/* A labelled group in a details tab: credits' "produced by", the phone's
 * overview's "tracks" and "about". */
export function Section({
  label,
  action,
  children,
  className = 'mt-[18px]',
  labelClassName = 'h-[24px]',
}: {
  label: string
  action?: ReactNode
  children: ReactNode
  className?: string
  labelClassName?: string
}) {
  return (
    <section className={className}>
      <SectionLabel action={action} className={labelClassName}>
        {label}
      </SectionLabel>
      {children}
    </section>
  )
}

/* A stat tile: an 18/24 500 figure over its label in text-small ink-2. */
export function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-[2px]">
      <dd className="truncate text-[18px] leading-[24px] font-medium tabular-nums text-[var(--color-ink)]">{value}</dd>
      <dt className="order-last text-small text-[var(--color-ink-2)]">{label}</dt>
    </div>
  )
}
