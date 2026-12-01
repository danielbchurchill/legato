import { useContext, useLayoutEffect } from 'react'
import { UpdatePill } from './DesktopUpdatePill'
import { useShellLayout } from './layout'
import { OutOfDatePill } from './ServerUpdateNotice'
import { OutOfDateContext } from './serverUpdate'

/* What hangs under the capsule on the desktop shell, top to bottom: the
 * out-of-date notice while the connected server is too old for this client
 * (#193, here since #424), then one release pill, the app's own update
 * first and then the server's (#405, DesktopUpdatePill.tsx). The notice
 * can't be dismissed, and only that server's owner can clear it, so it
 * never holds back the app's own update: when both apply they stack, the
 * notice nearest the capsule.
 *
 * Each pill takes the gap the release pill alone always had, --spacing-sm,
 * and centres on the capsule's axis. The column stays inside the free space
 * between the panels, as the capsule does, and a pill wraps rather than run
 * under a panel, which would cut it off (layout.ts's underCapsuleWidth). It
 * floats over the stage and takes no room. The column itself takes no
 * pointer events, so the space beside a narrow pill still reaches the map. */
export function UnderCapsule({ hidden }: { hidden: boolean }) {
  const layout = useShellLayout()
  const { claim } = useContext(OutOfDateContext)
  // Before the first paint with the capsule in it, so App.tsx's notice at
  // the top of the window never shows over the capsule for a frame.
  useLayoutEffect(() => claim(), [claim])
  return (
    <div
      data-under-capsule
      className="pointer-events-none absolute top-[calc(var(--inset)+var(--capsule-height)+var(--spacing-sm))] z-20 flex -translate-x-1/2 flex-col items-center gap-[var(--spacing-sm)]"
      style={{ left: layout.capsuleCx, width: layout.underCapsuleWidth }}
    >
      <OutOfDatePill hidden={hidden} />
      <UpdatePill hidden={hidden} />
    </div>
  )
}
