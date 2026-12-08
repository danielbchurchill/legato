import type { ReactNode } from 'react'

/* A tab with nothing in it says so, and offers the one way on when there is
 * one: up next with nothing after this track, a track with no lyrics. The
 * phone's up next draws it too (phone/UpNextList.tsx). */
export function Empty({ title, body, icon, children }: { title: string; body: ReactNode; icon?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-[10px] px-[12px] pt-[48px] text-center">
      {icon && <span className="text-[var(--color-ink-3)]">{icon}</span>}
      <span className="text-heading text-[var(--color-ink)]">{title}</span>
      <span className="text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink-2)]">{body}</span>
      {children && <div className="mt-[4px] flex gap-[8px]">{children}</div>}
    </div>
  )
}
