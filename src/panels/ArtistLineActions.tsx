import { useRef, useState } from 'react'
import { Button } from '../ui/Button'
import { Icon } from '../ui/Icon'
import { IconButton } from '../ui/IconButton'
import { SectionLabel } from '../ui/SectionLabel'
import { StatusDot } from '../ui/StatusDot'
import { TextField } from '../ui/TextField'
import { plural } from '../ui/format'
import { useJson } from './nodeDetailsData'
import { API } from './useNodeDetail'
import { listNames, tracksAndAlbums, usableNames, type ArtistLines, type LineChoice, type LineReview } from './artistLineWords'
import { focusedElement, useFocusNext } from './useFocusNext'

/* Issue #595, on an artist's metadata tab, on the desktop and in the
 * phone's sheet. An artist named after a line joined by "," or "&" offers
 * "split into…", with the names at each joiner proposed and editable. An
 * artist an automatic split made offers "this is one artist: <the line>".
 * Either shows a review first, and is kept as the owner's decision, which
 * every later scan and lookup honours and Library health can undo. Nothing
 * is written to the files.
 *
 * Applying a split retires the joined artist, so the panel moves to the
 * line's first artist (or, kept whole, to the line's) when it's done.
 *
 * Each step takes the place of the button that opened it, so focus moves
 * with it (#616): to the first name as the editor opens, to the review's
 * heading as a review does, and back to "split into…" or "this is one
 * artist" when either is cancelled. */

type Phase = { kind: 'idle' } | { kind: 'edit'; line: string; names: string[] } | { kind: 'review'; choice: LineChoice; review: LineReview }

async function send<T>(path: string, body: unknown): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  try {
    const res = await fetch(`${API}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const value = (await res.json().catch(() => null)) as (T & { error?: string }) | null
    if (res.ok && value) return { ok: true, value }
    return { ok: false, error: value?.error ?? 'Something went wrong. Try again.' }
  } catch {
    return { ok: false, error: "Couldn't reach the Legato server." }
  }
}

export function ArtistLineActions({
  artistId,
  sheet = false,
  onOpenNode,
  onChanged,
}: {
  artistId: number
  sheet?: boolean
  /** Opens the artist the line now credits. */
  onOpenNode?: (id: number) => void
  /** Reloads this artist, when the panel stays on it. */
  onChanged: () => void
}) {
  const [version, setVersion] = useState(0)
  const lines = useJson<ArtistLines>(`/hygiene/artist-lines/artist/${artistId}`, version)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const splitRef = useRef<HTMLButtonElement>(null)
  const wholeRefs = useRef(new Map<string, HTMLButtonElement>())
  const firstNameRef = useRef<HTMLInputElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const focusNext = useFocusNext()

  // An older server, without these routes, answers nothing this can use.
  const joined = lines?.joined ?? null
  const splitFrom = Array.isArray(lines?.splitFrom) ? lines.splitFrom : []
  const splitByHand = Array.isArray(lines?.splitByHand) ? lines.splitByHand : []
  if (!joined && splitFrom.length === 0 && splitByHand.length === 0) return null
  const size = sheet ? 'sheet' : 'md'

  const review = async (choice: LineChoice) => {
    // The button that asked is disabled while it asks, which drops its focus.
    const from = focusedElement()
    setBusy(true)
    setProblem(null)
    const result = await send<LineReview>('/hygiene/artist-lines/review', choice)
    setBusy(false)
    if (result.ok) {
      focusNext(() => headingRef.current)
      setPhase({ kind: 'review', choice, review: result.value })
    } else {
      focusNext(() => from)
      setProblem(result.error)
    }
  }

  const apply = async (choice: LineChoice) => {
    const from = focusedElement()
    setBusy(true)
    setProblem(null)
    const result = await send<{ nodeId: number | null }>('/hygiene/artist-lines', choice)
    setBusy(false)
    if (!result.ok) {
      focusNext(() => from)
      setProblem(result.error)
      return
    }
    setPhase({ kind: 'idle' })
    setVersion((v) => v + 1)
    if (result.value.nodeId != null && result.value.nodeId !== artistId && onOpenNode) onOpenNode(result.value.nodeId)
    else onChanged()
  }

  const edit = (line: string, names: string[]) => {
    focusNext(() => firstNameRef.current)
    setPhase({ kind: 'edit', line, names })
  }

  const cancel = () => {
    // A split, whether in its editor or its review, was opened by "split
    // into…"; keeping a line whole, by that line's own button.
    const line = phase.kind === 'review' && phase.choice.kind === 'whole' ? phase.choice.line : null
    focusNext(() => (line == null ? splitRef.current : wholeRefs.current.get(line)))
    setPhase({ kind: 'idle' })
    setProblem(null)
  }

  const problemLine = problem && <p className="text-small [overflow-wrap:anywhere] text-[var(--color-bad)]">{problem}</p>

  if (phase.kind === 'edit') {
    const names = usableNames(phase.names)
    const setName = (i: number, value: string) => setPhase({ ...phase, names: phase.names.map((n, j) => (j === i ? value : n)) })
    return (
      <section className="mt-[20px] flex flex-col gap-[8px]" aria-label="Split into artists">
        <SectionLabel>split into artists</SectionLabel>
        <p className="text-small text-[var(--color-ink-2)]">
          Each name becomes an artist on every track that credits “{phase.line}”. Change a name, or remove one that belongs with the name
          before it.
        </p>
        <ul className="flex flex-col gap-[6px]">
          {phase.names.map((name, i) => (
            <li key={i} className="flex items-center gap-[6px]">
              <TextField
                size={sheet ? 'lg' : 'md'}
                className="flex-1"
                label={`Artist ${i + 1}`}
                ref={i === 0 ? firstNameRef : undefined}
                value={name}
                onChange={(value) => setName(i, value)}
                onEnter={() => names && void review({ line: phase.line, kind: 'split', names })}
                onEscape={cancel}
              />
              <IconButton
                icon="cancel"
                label={`Remove ${name || `artist ${i + 1}`}`}
                size={sheet ? 32 : 26}
                className={sheet ? 'touch-target' : ''}
                disabled={phase.names.length <= 2}
                onClick={() => setPhase({ ...phase, names: phase.names.filter((_, j) => j !== i) })}
              />
            </li>
          ))}
        </ul>
        <Button className="self-start text-small" icon="add" onClick={() => setPhase({ ...phase, names: [...phase.names, ''] })}>
          add a name
        </Button>
        {problemLine}
        <div className="flex gap-[8px]">
          <Button
            variant="primary"
            size={size}
            disabled={!names || busy}
            onClick={() => names && void review({ line: phase.line, kind: 'split', names })}
          >
            {busy ? 'Reviewing…' : 'Review split'}
          </Button>
          <Button variant="secondary" size={size} onClick={cancel}>
            cancel
          </Button>
        </div>
      </section>
    )
  }

  if (phase.kind === 'review') {
    const { choice, review: r } = phase
    const split = choice.kind === 'split'
    return (
      <section className="mt-[20px] flex flex-col gap-[10px]" aria-label="Review the artists">
        <SectionLabel headingRef={headingRef}>{split ? 'review before splitting' : 'review before joining'}</SectionLabel>
        <p className="text-[length:var(--text-secondary)] text-[var(--color-ink)]">
          {tracksAndAlbums(r.tracks, r.albums)} credit “{r.line}”.{' '}
          {split ? 'After the split, each credits:' : 'Afterwards, they credit one artist:'}
        </p>
        <ul className="flex flex-col gap-[6px]">
          {r.artists.map((a) => (
            <li key={a.name} className="flex flex-col rounded-[var(--radius-card)] bg-[var(--color-wash)] px-[12px] py-[8px]">
              <span className="text-[length:var(--text-body)] leading-[20px] font-medium [overflow-wrap:anywhere] text-[var(--color-ink)]">
                {a.name}
              </span>
              <span className="text-small text-[var(--color-ink-2)]">
                {a.existing ? 'already in your library' : 'a new artist'} · {tracksAndAlbums(a.tracks, a.albums)}
              </span>
            </li>
          ))}
        </ul>
        {r.replaces && (
          <p className="flex items-start gap-[8px] text-[length:var(--text-secondary)] text-[var(--color-ink)]">
            <StatusDot status="accent" size={6} className="mt-[6px]" />
            {r.replaces.kind === 'whole'
              ? 'Replaces your decision to keep it as one artist.'
              : `Replaces your split into ${listNames(r.replaces.names ?? [])}.`}
          </p>
        )}
        <p className="flex items-start gap-[8px] text-small text-[var(--color-ink-2)]">
          <Icon name="info" size={14} className="mt-[1px] shrink-0" />
          <span>Nothing is written to your files. Later scans and lookups keep it this way, and you can undo it from Library health.</span>
        </p>
        {problemLine}
        <div className="flex gap-[8px]">
          <Button variant="primary" size={size} disabled={busy || r.tracks === 0} onClick={() => void apply(choice)}>
            {busy ? 'Saving…' : split ? `Split into ${plural(r.artists.length, 'artist')}` : 'Keep as one artist'}
          </Button>
          <Button variant="secondary" size={size} disabled={busy} onClick={cancel}>
            cancel
          </Button>
        </div>
      </section>
    )
  }

  return (
    <section className="mt-[20px] flex flex-col gap-[10px]">
      <SectionLabel>one artist or several</SectionLabel>
      {joined && (
        <div className="flex flex-col items-start gap-[8px]">
          <p className="text-small text-[var(--color-ink-2)]">
            {joined.decision?.kind === 'whole'
              ? `You kept “${joined.line}” as one artist. You can undo that from Library health.`
              : `Legato reads “${joined.line}” as one artist. If it's several, split it.`}
          </p>
          <Button ref={splitRef} variant="secondary" size={size} onClick={() => edit(joined.line, joined.names)}>
            Split into…
          </Button>
        </div>
      )}
      {splitFrom.map(({ line }) => (
        <div key={line} className="flex flex-col items-start gap-[8px]">
          <p className="text-small text-[var(--color-ink-2)]">Legato split “{line}” into separate artists.</p>
          {/* A long line truncates in the pill; the sentence above has it whole. */}
          <Button
            ref={(button) => {
              if (!button) return
              wholeRefs.current.set(line, button)
              return () => {
                if (wholeRefs.current.get(line) === button) wholeRefs.current.delete(line)
              }
            }}
            variant="secondary"
            size={size}
            className="max-w-full"
            disabled={busy}
            onClick={() => void review({ line, kind: 'whole', names: null })}
          >
            <span className="min-w-0 truncate">This is one artist: {line}</span>
          </Button>
        </div>
      ))}
      {splitByHand.map(({ line }) => (
        <p key={line} className="text-small text-[var(--color-ink-2)]">
          You split “{line}” by hand. You can undo that from Library health.
        </p>
      ))}
      {problemLine}
    </section>
  )
}
