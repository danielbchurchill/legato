import { useRef } from 'react'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { CLOSE_NOTICE_TITLE, KEEP_RUNNING, QUIT, closeNoticeBody, useCloseNotice, type CloseNoticeView } from './closeNotice'

/* The first close's notice (#552, closeNotice.ts): the app's Dialog over the
 * whole window, since it's about the app rather than anything in it, and it
 * has to show on every screen, the first run and the sign-in included.
 *
 * Keep running is the default: it takes the focus, so Enter answers with
 * it, and Escape gives the same answer, as a second close does. It's the
 * primary pill because it's what closing already does; quit is beside it.
 * A press on the wash answers nothing, as with any alert: missing the box
 * shouldn't decide. */
export function CloseNoticeDialog({ view }: { view: CloseNoticeView }) {
  const keepRef = useRef<HTMLButtonElement>(null)
  return (
    <Dialog
      open={view.open}
      onClose={view.onKeepRunning}
      dismissible={false}
      initialFocus={keepRef}
      title={CLOSE_NOTICE_TITLE}
      description={
        <div className="flex flex-col gap-[var(--spacing-sm)]">
          {closeNoticeBody(view.place).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      }
      footer={
        <>
          <Button variant="secondary" size="md" onClick={view.onQuit}>
            {QUIT}
          </Button>
          <Button ref={keepRef} variant="primary" size="md" onClick={view.onKeepRunning}>
            {KEEP_RUNNING}
          </Button>
        </>
      }
    />
  )
}

/** Mounted once, at the top of the app. Nothing outside the desktop app. */
export function CloseNotice() {
  const view = useCloseNotice()
  return view && <CloseNoticeDialog view={view} />
}
