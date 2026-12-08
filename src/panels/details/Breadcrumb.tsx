import { Fragment } from 'react'
import { Equaliser } from '../../ui/Equaliser'
import { Icon } from '../../ui/Icon'
import { IconButton } from '../../ui/IconButton'
import { useFadeIn } from './useFadeIn'

/* The details panel's top row (Legato v4, #635), 32px: back and forward
 * through the panel's own history, then where the node sits, its ancestry
 * as crumbs (an album's artist; a track's artist and album), then the
 * playing chip and close.
 *
 * The node's own name isn't a crumb: the header says it. Crumbs are 13px
 * ink-2, stepping to ink under the pointer, and only the nearest parent
 * truncates, so the artist stays whole. Each is a link, a visit like any
 * other. A name with no node behind it stays text.
 *
 * The chip is the way back to what's playing, shown only while the panel
 * shows something else and something is playing: a 26px pill with a
 * hairline, the equaliser and "playing". */

export type Crumb = { label: string; id: number | null }

type BreadcrumbProps = {
  crumbs: Crumb[]
  canBack: boolean
  canForward: boolean
  onBack: () => void
  onForward: () => void
  onOpenNode: (id: number) => void
  /** The playing track's title, while the chip shows; null hides it. */
  playingTitle: string | null
  /** Whether sound is coming out, so the chip's equaliser moves. */
  audible: boolean
  onPlaying: () => void
  onClose: () => void
}

export function Breadcrumb({
  crumbs,
  canBack,
  canForward,
  onBack,
  onForward,
  onOpenNode,
  playingTitle,
  audible,
  onPlaying,
  onClose,
}: BreadcrumbProps) {
  // A crumb gained or lost fades in with the rest of the words.
  const fade = useFadeIn<HTMLElement>(crumbs.map((c) => c.id ?? c.label).join('/'))
  return (
    <div className="flex h-[32px] shrink-0 items-center gap-[2px]">
      <IconButton icon="chevron-left" label="Back" size={28} iconSize={16} disabled={!canBack} onClick={onBack} />
      <IconButton icon="chevron-right" label="Forward" size={28} iconSize={16} disabled={!canForward} onClick={onForward} />
      {crumbs.length > 0 && (
        <nav ref={fade} aria-label="Where this is" data-crumbs className="flex min-w-0 items-center gap-[2px]">
          {crumbs.map((crumb, i) => {
            const nearest = i === crumbs.length - 1
            const className = `min-w-0 truncate text-[13px] leading-[18px] text-[var(--color-ink-2)] ${nearest ? 'shrink' : 'shrink-0'}`
            return (
              <Fragment key={`${crumb.id ?? crumb.label}-${i}`}>
                {i > 0 && (
                  <span aria-hidden="true" className="inline-flex shrink-0 text-[var(--color-ink-3)]">
                    <Icon name="chevron-right" size={12} />
                  </span>
                )}
                {crumb.id != null ? (
                  <button
                    type="button"
                    title={crumb.label}
                    onClick={() => onOpenNode(crumb.id!)}
                    className={`${className} text-left hover:text-[var(--color-ink)]`}
                  >
                    {crumb.label}
                  </button>
                ) : (
                  <span title={crumb.label} className={className}>
                    {crumb.label}
                  </span>
                )}
              </Fragment>
            )
          })}
        </nav>
      )}
      <span className="min-w-[8px] flex-1" />
      {playingTitle != null && (
        <button
          type="button"
          onClick={onPlaying}
          aria-label={`Back to the playing track, ${playingTitle}`}
          className="inline-flex h-[26px] max-w-[150px] shrink-0 items-center gap-[6px] rounded-full border border-[var(--color-line-strong)] pr-[10px] pl-[8px] text-[12px] leading-none font-medium text-[var(--color-ink-2)] hover:bg-[var(--color-wash)] hover:text-[var(--color-ink)]"
        >
          <Equaliser playing={audible} />
          <span className="truncate">playing</span>
        </button>
      )}
      <IconButton icon="panel-right-contract" label="Close the panel" shortcut="esc" size={28} iconSize={18} onClick={onClose} />
    </div>
  )
}
