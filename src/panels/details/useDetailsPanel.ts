import { useCallback, useEffect, useMemo, useState } from 'react'
import type { DetailsFocus } from '../../shell/panels'
import { useDetailsHistory, type DetailsHistory } from './useDetailsHistory'

/* The right panel's state (Legato v4, #635): open or closed, and when open,
 * a focus, the playing track or a node, with the panel's own history behind
 * it. App holds this; the panel draws it. What opens what (DESIGN.md, "One
 * details panel"):
 *
 *   - the player's cover, title and info button: the panel on the playing
 *     track; again, while it's there, closes it; from a node, back to it;
 *   - a node's "details" (the map's card, the library, Insights): the panel
 *     on that node;
 *   - selecting a node while the panel is open: the panel on that node
 *     (`follow`), and with it closed nothing here, since the map's card
 *     shows the selection;
 *   - a link inside the panel, back, forward, the playing chip: a visit;
 *   - Escape: closed, before anything else Escape does.
 *
 * With the focus on the playing track and nothing playing, there's nothing
 * to show, and the panel closes. */

const PLAYING: DetailsFocus = { kind: 'playing' }

export type DetailsPanelState = {
  open: boolean
  focus: DetailsFocus | null
  /** The node on screen: the playing track's, or the pinned one. Null while
   * closed, or while the playing track is between tracks. */
  shownId: number | null
  /** Open on the playing track: the player's info button is lit. */
  onPlaying: boolean
  history: DetailsHistory
  /** The player's cover, title and info button. */
  togglePlaying: () => void
  /** Opens the panel on a node, or moves it there when it's open. */
  openNode: (id: number) => void
  /** A selection on the map: moves the panel there only while it's open. */
  follow: (id: number) => void
  close: () => void
  /** Nodes deleted: their visits go, and a panel showing one closes. */
  forget: (ids: number[]) => void
}

export function useDetailsPanel(playingNodeId: number | null, somethingPlaying: boolean): DetailsPanelState {
  const [open, setOpen] = useState(false)
  const history = useDetailsHistory()
  const focus = history.current?.focus ?? null
  const onPlaying = open && focus?.kind === 'playing'
  const shownId = !open || focus == null ? null : focus.kind === 'playing' ? playingNodeId : focus.id

  const { visit, forget: forgetVisits } = history
  const togglePlaying = useCallback(() => {
    if (onPlaying) {
      setOpen(false)
      return
    }
    visit(PLAYING)
    setOpen(true)
  }, [onPlaying, visit])

  const openNode = useCallback(
    (id: number) => {
      visit({ kind: 'node', id })
      setOpen(true)
    },
    [visit],
  )

  const follow = useCallback(
    (id: number) => {
      if (open) visit({ kind: 'node', id })
    },
    [open, visit],
  )

  const close = useCallback(() => setOpen(false), [])

  const forget = useCallback(
    (ids: number[]) => {
      if (focus?.kind === 'node' && ids.includes(focus.id)) setOpen(false)
      forgetVisits(ids)
    },
    [focus, forgetVisits],
  )

  // The playing track with nothing playing: nothing to show. A moment
  // between tracks isn't that; the player itself going away is.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    if (open && focus?.kind === 'playing' && !somethingPlaying) setOpen(false)
  }, [open, focus, somethingPlaying])

  return useMemo(
    () => ({ open, focus, shownId, onPlaying, history, togglePlaying, openNode, follow, close, forget }),
    [open, focus, shownId, onPlaying, history, togglePlaying, openNode, follow, close, forget],
  )
}
