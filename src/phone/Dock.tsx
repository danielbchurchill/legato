import type { ReactNode } from 'react'

/* The phone's dock (Legato v4, #643): one floating glass surface, 8px in
 * from the left, the right and the bottom safe-area inset, --dock-radius
 * corners. The mini player sits over the tab row; while the playing track's
 * page is open the mini player folds away and the dock is the tab row
 * alone. It replaces v2's sheet at peek. Pages scroll under it, padding
 * their end by its height and 21px more (PhonePage.tsx). */

/** The dock's distance from the sides and the bottom safe-area inset. */
export const DOCK_INSET = 8

/** The dock's height with the mini player: glass's 1px hairline top and
 * bottom, the 56px row (MINI_PLAYER_HEIGHT), its 2px progress line and the
 * 56px tab row (TAB_ROW_HEIGHT). */
export const DOCK_WITH_PLAYER = 116
/** The tab row alone, in its hairlines. */
export const DOCK_ALONE = 58

type DockProps = {
  /** The mini player, or nothing while the playing track's page is open. */
  miniPlayer: ReactNode
  tabBar: ReactNode
}

export function Dock({ miniPlayer, tabBar }: DockProps) {
  return (
    <div
      data-phone-dock
      className="glass absolute z-40 overflow-hidden rounded-[var(--dock-radius)]"
      style={{
        left: DOCK_INSET,
        right: DOCK_INSET,
        bottom: `calc(env(safe-area-inset-bottom) + ${DOCK_INSET}px)`,
        height: miniPlayer != null ? DOCK_WITH_PLAYER : DOCK_ALONE,
      }}
    >
      {miniPlayer}
      {tabBar}
    </div>
  )
}
