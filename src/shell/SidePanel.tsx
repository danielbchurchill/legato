import type { ReactNode } from 'react'
import { Icon } from '../ui/Icon'
import { ScrollArea } from '../ui/ScrollArea'
import { useShellLayout, type PanelSide } from './layout'
import { PanelGrip } from './PanelGrip'
import { usePanelGrip } from './panelWidths'
import { Surface } from './Surface'

/* The two side panels' frames. Content is the caller's; these own position,
 * material, scrolling and the grip that resizes them.
 *
 * Left: beside the rail, full height. Right: against the right edge, full
 * height too: the player centres on the free space between them and is
 * never wider than it, so it never reaches under the right panel, and the
 * panel doesn't jump when playback starts or stops (#288). The exception is
 * a browser window with no room for the transport between them, where the
 * player floats over both panels' inner edges (#293). Both are glass at
 * --radius-panel with their content in an overlay-scrollbar ScrollArea, x
 * pinned closed (#86).
 *
 * Each draws at the width the shell layout gives it (v4, #634): 320 and
 * 360 until someone drags its inner edge, and the width they dragged to
 * after that, held narrower in a window without room for it. The grip
 * comes after the panel, so it sits over the panel's edge but under what
 * the page draws later, as the player in a window too narrow for it. */

const GRIP_LABEL: Record<PanelSide, string> = {
  left: 'Resize the left panel',
  right: 'Resize the details panel',
}

function Grip({ side }: { side: PanelSide }) {
  const grip = usePanelGrip(side, useShellLayout())
  return <PanelGrip side={side} label={GRIP_LABEL[side]} {...grip} />
}

export function LeftPanel({ children, label }: { children: ReactNode; label: string }) {
  const layout = useShellLayout()
  return (
    <>
      <Surface
        role="complementary"
        aria-label={label}
        className="absolute top-[var(--inset)] bottom-[var(--inset)] left-[calc(var(--inset)+var(--rail-width)+8px)] z-20 flex flex-col overflow-hidden rounded-[var(--radius-panel)]"
        style={{ width: layout.leftPanelWidth }}
      >
        <ScrollArea className="flex-1" contentClassName="px-[20px] pt-[14px] pb-[20px]">
          {children}
        </ScrollArea>
      </Surface>
      <Grip side="left" />
    </>
  )
}

/** `fill` holds the panel still and gives the content its full height, for
 * content that scrolls a part of itself: the now playing panel's lyrics
 * (#445), under a header that stays put. It's the same scroller either way,
 * so switching it doesn't remount the content. */
export function RightPanel({ children, label, wash, fill }: { children: ReactNode; label: string; wash?: string; fill?: boolean }) {
  const layout = useShellLayout()
  return (
    <>
      <Surface
        role="complementary"
        aria-label={label}
        className="absolute top-[var(--inset)] right-[var(--inset)] bottom-[var(--inset)] z-20 flex flex-col overflow-hidden rounded-[var(--radius-panel)]"
        // The wash sits under the glass's own surface colour, so the panel keeps
        // its material and the cover colour reads as light falling through it.
        style={{ width: layout.rightPanelWidth, ...(wash ? { background: `${wash}, var(--color-surface)` } : {}) }}
      >
        <ScrollArea className="flex-1" contentClassName={fill ? 'flex h-full flex-col p-[12px]' : 'p-[12px]'}>
          {children}
        </ScrollArea>
      </Surface>
      <Grip side="right" />
    </>
  )
}

/* A panel's title row: the title in title style, ghost actions on the right,
 * 36px tall so the actions' 32px buttons sit centred on the title. */
export function PanelHeader({ title, actions }: { title: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex h-[36px] items-center justify-between gap-[8px]">
      <h2 className="min-w-0 truncate text-title text-[var(--color-ink)]">{title}</h2>
      {actions && <div className="flex shrink-0 gap-[2px]">{actions}</div>}
    </div>
  )
}

/* A sub-page's way back: a chevron and the parent's name, secondary 500.
 * `large` stretches its target to 44px for a phone (#389). */
export function BackRow({ label, onBack, large = false }: { label: string; onBack: () => void; large?: boolean }) {
  return (
    <button
      type="button"
      onClick={onBack}
      className={`-ml-[4px] flex h-[36px] items-center gap-[4px] text-[length:var(--text-secondary)] font-medium text-[var(--color-ink-2)] transition-colors duration-[var(--motion-fast)] hover:text-[var(--color-ink)] ${
        large ? "relative before:absolute before:inset-x-0 before:-inset-y-[4px] before:content-['']" : ''
      }`}
    >
      <span className="inline-flex rotate-90">
        <Icon name="chevron-down" size={16} />
      </span>
      {label}
    </button>
  )
}
