import { useEffect, useRef, type CSSProperties, type ReactNode, type Ref } from 'react'
import { AccountAvatar } from '../auth/AccountAvatar'
import { useAccount } from '../auth/accountContext'
import { Icon } from '../ui/Icon'

/* The phone's pages (Legato v4, #643): each tab's root and every page
 * pushed over it fill the screen, opaque on the canvas, so no strip of map
 * ever shows above one. The dock floats over them; whatever scrolls pads
 * its end by the dock's height and 21px more, so its last row clears the
 * dock. PhoneShell sets --dock-height on the shell for this, since the dock
 * is 116px with the mini player and 58px without.
 *
 * Every page and root stays mounted while it's under another or on a tab
 * out of sight, hidden rather than gone, so each keeps its scroll and
 * whatever was typed or chosen in it. */

/** The end padding of anything that scrolls under the dock. */
export const UNDER_DOCK = 'calc(env(safe-area-inset-bottom) + var(--dock-height, 0px) + 21px)'

type FrameProps = {
  /** The accessible name. */
  label: string
  /** On top of the tab showing. Otherwise hidden, but kept. */
  visible: boolean
  /** Shown but out of reach: what's under the playing track's page while a
   * swipe drags it down (#644). */
  peek?: boolean
  children: ReactNode
  /** Over the canvas, from the top of the screen: a cover's colour. */
  wash?: string
}

/** A tab's root: the map's lies under it. */
export function TabRoot({ label, visible, peek = false, children }: FrameProps) {
  return (
    <section
      aria-label={label}
      data-phone-visible={visible || undefined}
      inert={!visible}
      className="absolute inset-0 z-[25] flex flex-col bg-[var(--color-canvas)]"
      style={frameStyle(visible || peek)}
    >
      {children}
    </section>
  )
}

/** A page pushed over a tab's root. It takes the focus as it comes to the
 * top, so a screen reader starts there. */
export function PhonePage({ label, visible, peek = false, wash, children }: FrameProps) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (visible) ref.current?.focus({ preventScroll: true })
  }, [visible])
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label={label}
      data-phone-visible={visible || undefined}
      inert={!visible}
      className="absolute inset-0 z-30 flex flex-col bg-[var(--color-canvas)] outline-none"
      style={{ ...frameStyle(visible || peek), backgroundImage: wash }}
    >
      {children}
    </section>
  )
}

function frameStyle(visible: boolean): CSSProperties {
  return { paddingTop: 'env(safe-area-inset-top)', visibility: visible ? undefined : 'hidden' }
}

/** What scrolls on a page: to the screen's bottom edge, under the dock.
 * A tap on the selected tab scrolls the one showing to its top. */
export function PageScroller({ children, className = '', ref }: { children: ReactNode; className?: string; ref?: Ref<HTMLDivElement> }) {
  return (
    <div
      ref={ref}
      data-tab-scroller
      className={`relative min-h-0 flex-1 overflow-y-auto overscroll-contain ${className}`}
      style={{ paddingBottom: UNDER_DOCK }}
    >
      {children}
    </div>
  )
}

/** The top of a pushed page, as the handoff's details and You draw it: a
 * 56px row with back, labelled with what's under the page, and the page's
 * own actions at its right. */
export function BackRow({ back, onBack, children }: { back: string; onBack: () => void; children?: ReactNode }) {
  return (
    <div className="relative z-[1] flex h-[56px] shrink-0 items-center gap-[2px] px-[6px] pt-[12px]">
      <button
        type="button"
        aria-label={`Back to ${back}`}
        onClick={onBack}
        className="flex h-[44px] min-w-0 items-center rounded-[14px] pr-[10px] text-[14px] leading-[20px] text-[var(--color-ink-2)]"
      >
        <span className="grid size-[44px] shrink-0 place-items-center">
          <Icon name="chevron-left" size={24} />
        </span>
        <span className="truncate">{back}</span>
      </button>
      <span className="flex-1" />
      {children}
    </div>
  )
}

/** A tab root's header: its title in text-display, then anything the tab
 * adds, then the avatar, which opens You. 56px, the title 12px under the
 * top inset. */
export function TabHeader({ title, onOpenYou, children }: { title: string; onOpenYou: () => void; children?: ReactNode }) {
  return (
    <div className="flex min-h-[56px] shrink-0 items-center gap-[8px] px-[16px] pt-[12px]">
      <h1 className="min-w-0 flex-1 truncate text-display text-[var(--color-ink)]">{title}</h1>
      {children}
      <AvatarButton onClick={onOpenYou} />
    </div>
  )
}

/** The 32px avatar in a 44px round target. Over the map it's glass. */
export function AvatarButton({ onClick, glass = false }: { onClick: () => void; glass?: boolean }) {
  const user = useAccount()
  return (
    <button
      type="button"
      aria-label="You"
      onClick={onClick}
      className={`grid size-[44px] shrink-0 place-items-center rounded-full ${glass ? 'glass' : ''}`}
      style={glass ? { boxShadow: 'var(--shadow-sm)' } : undefined}
    >
      <AccountAvatar user={user} size="header" />
    </button>
  )
}
