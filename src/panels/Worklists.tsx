import { useEffect, useState } from 'react'
import { useAccount } from '../auth/accountContext'
import { useWsEvent } from '../hooks/useWs'
import { Button } from '../ui/Button'
import { CoverArt } from '../ui/CoverArt'
import { AlertDialog } from '../ui/Dialog'
import { StatusDot, type Status } from '../ui/StatusDot'
import { useTouchLayout } from '../ui/touchLayout'
import { formatCount, formatDuration, NO_VALUE, plural } from '../ui/format'
import { useToast } from '../ui/toastContext'
import { BackRow } from '../shell/SidePanel'
import type { WorklistKind } from '../shell/panels'
import { useGraph } from '../canvas/graphContext'
import { API_BASE as API } from '../config/serverHost'
import { useReconnectEpoch } from '../connect/reconnect'
import { fileFactList, playsAfterMergeLine, type DuplicateFile, type DuplicatePair } from './duplicates'
import { decisionLine } from './artistLineWords'
import { recordingPage, recordingSearch } from './gapLinks'
import {
  forgetAllQuestion,
  forgetMissingCopies,
  forgetMissingFile,
  forgotWords,
  formatDiffValue,
  formatWhen,
  libraryFolderOf,
  parseDiff,
  useArtistLineDecisions,
  useTagWriteCounts,
  useTagWrites,
  useWorklist,
  type GapView,
  type TagWrite,
  type WorklistItem,
} from './healthData'
import { ManualMatch, OutLink } from './ManualMatch'
import { MetadataGaps } from './MetadataGaps'
import { TitledContext } from './titledContext'
import {
  cardByline,
  cardHeading,
  cardStatusLine,
  oneStatus,
  sharedChanges,
  STATUS_WORDS,
  tagWriteCards,
  writesIn,
  writeTitle,
  type TagWriteCard,
} from './tagWriteCards'
import { requestDelete } from './trashApi'
import { Card, Heading, Quiet } from './worklistParts'

/* The worklists Library health opens: each a page with a way back, a title
 * and count, one line on what it is, then the items with the action each
 * one needs. Nothing here writes to a file without an explicit "Write":
 * metadata added in the gaps list becomes a tag write to review, the same
 * path the details panel's edit takes. */

type WorklistProps = {
  kind: WorklistKind
  /** The gaps list's filter and order, kept by whoever shows it. */
  gapView: GapView
  onGapViewChange: (view: GapView) => void
  /** Omitted on the phone (#389), where a worklist is a pushed page whose
   * top bar carries the way back and the title, so neither is drawn here. */
  onBack?: () => void
  onFocusNode: (id: number) => void
}

export function Worklist({ kind, gapView, onGapViewChange, onBack, onFocusNode }: WorklistProps) {
  return (
    <TitledContext.Provider value={onBack != null}>
      <div className="flex flex-col">
        {onBack && <BackRow label="Library health" onBack={onBack} />}
        {kind === 'duplicates' && <Duplicates onFocusNode={onFocusNode} />}
        {kind === 'missing' && <MissingFiles onFocusNode={onFocusNode} />}
        {kind === 'enrichment' && <EnrichmentToConfirm onFocusNode={onFocusNode} />}
        {kind === 'tag-writes' && <TagWrites onFocusNode={onFocusNode} />}
        {kind === 'gaps' && <MetadataGaps view={gapView} onViewChange={onGapViewChange} onFocusNode={onFocusNode} />}
        {kind === 'artist-lines' && <ArtistLineDecisions />}
      </div>
    </TitledContext.Provider>
  )
}

/* ---- Possible duplicates --------------------------------------------------- */

/* The two sides' files and which one a merge would play, asked once per
 * card (bit depth means the server reads each file's header), and again
 * after an outage (#119). */
function useDuplicatePair(fileId: number): DuplicatePair | null {
  const [pair, setPair] = useState<DuplicatePair | null>(null)
  const reconnects = useReconnectEpoch()
  useEffect(() => {
    let cancelled = false
    fetch(`${API}/hygiene/duplicates/${fileId}`)
      .then((r) => (r.ok ? (r.json() as Promise<DuplicatePair>) : null))
      .then((value) => !cancelled && value && setPair(value))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [fileId, reconnects])
  return pair
}

function DuplicateSide({
  nodeId,
  title,
  file,
  others,
  plays,
  onFocusNode,
}: {
  nodeId: number
  title: string
  file: DuplicateFile | null
  /** More files the track already has, beyond `file`. */
  others: number
  plays: boolean
  onFocusNode: (id: number) => void
}) {
  const graph = useGraph()
  const releaseId = graph.edges.find((e) => e.type === 'appears_on' && e.from_node === nodeId)?.to_node
  const album = releaseId != null ? graph.byId.get(releaseId)?.title : null
  const duration = formatDuration(graph.byId.get(nodeId)?.canonical_duration_ms)
  return (
    <div className="flex min-w-0 flex-col gap-[8px]">
      <button type="button" onClick={() => onFocusNode(nodeId)} className="flex min-w-0 flex-col gap-[8px] text-left">
        <CoverArt nodeId={nodeId} size="thumb" className="aspect-square w-full" />
        <span className="flex min-w-0 flex-col">
          <span title={title} className="truncate text-[length:var(--text-body)] leading-[20px] font-medium text-[var(--color-ink)]">
            {title}
          </span>
          <span title={album ?? undefined} className="truncate text-small text-[var(--color-ink-2)]">
            {album ?? NO_VALUE}
          </span>
        </span>
      </button>
      {file && (
        <span className="flex min-w-0 flex-col gap-[4px]">
          {/* Each fact whole, so a narrow side wraps between them. */}
          <span className="mono flex flex-wrap gap-x-[8px] text-[11px] leading-[15px] text-[var(--color-ink)]">
            {[duration, ...fileFactList(file)].filter(Boolean).map((fact) => (
              <span key={fact} className="whitespace-nowrap">
                {fact}
              </span>
            ))}
          </span>
          <span data-selectable className="mono text-[11px] leading-[15px] break-all text-[var(--color-ink-3)]">
            {file.path}
          </span>
          {file.missing && <span className="text-small text-[var(--color-bad)]">not on disk</span>}
          {others > 0 && (
            <span className="text-small text-[var(--color-ink-2)]">
              and {others} more {others === 1 ? 'file' : 'files'} on this track
            </span>
          )}
          {plays && (
            <span className="flex items-center gap-[6px] text-small text-[var(--color-ink)]">
              <StatusDot status="accent" />
              plays after a merge
            </span>
          )}
        </span>
      )}
    </div>
  )
}

function DuplicateCard({
  item,
  onResolve,
  onFocusNode,
}: {
  item: Extract<WorklistItem, { type: 'fuzzy_pending' }>
  onResolve: (forcedRecordingNodeId: number | null) => void
  onFocusNode: (id: number) => void
}) {
  const pair = useDuplicatePair(item.fileId)
  // The track it would join plays its best file today: the first of the
  // candidate list, which the server orders by the playback rule.
  const theirs = pair?.candidate[0] ?? null
  const winner = pair?.playsAfterMerge
  return (
    <Card>
      <div className="grid grid-cols-2 gap-[10px]">
        <DuplicateSide
          nodeId={item.nodeId}
          title={item.nodeTitle}
          file={pair?.file ?? null}
          others={0}
          plays={pair != null && winner === pair.file.id}
          onFocusNode={onFocusNode}
        />
        <DuplicateSide
          nodeId={item.candidateNodeId}
          title={item.candidateTitle}
          file={theirs}
          others={Math.max(0, (pair?.candidate.length ?? 0) - 1)}
          plays={pair != null && winner != null && winner !== pair.file.id}
          onFocusNode={onFocusNode}
        />
      </div>
      {pair && <p className="text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink-2)]">{playsAfterMergeLine(pair)}</p>}
      <div className="flex gap-[8px]">
        <Button variant="primary" onClick={() => onResolve(item.candidateNodeId)}>
          Merge
        </Button>
        <Button variant="secondary" onClick={() => onResolve(null)}>
          Keep both
        </Button>
      </div>
    </Card>
  )
}

function Duplicates({ onFocusNode }: { onFocusNode: (id: number) => void }) {
  const { data, reload } = useWorklist()
  const items = (data ?? []).filter((i): i is Extract<WorklistItem, { type: 'fuzzy_pending' }> => i.type === 'fuzzy_pending')
  const resolve = async (fileId: number, forcedRecordingNodeId: number | null) => {
    await fetch(`${API}/merge-overrides`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId, forcedRecordingNodeId }),
    })
    reload()
  }
  return (
    <>
      <Heading title="Possible duplicates" count={data ? items.length : null}>
        These files look like the same recording. Merge puts them under one track and deletes no file: both stay on disk, and the track
        plays the one with the higher bitrate. Keep both leaves them as two tracks.
      </Heading>
      <div className="flex flex-col gap-[10px]">
        {items.map((item) => (
          <DuplicateCard
            key={item.fileId}
            item={item}
            onResolve={(forced) => void resolve(item.fileId, forced)}
            onFocusNode={onFocusNode}
          />
        ))}
        {data && items.length === 0 && <Quiet>No possible duplicates.</Quiet>}
      </div>
    </>
  )
}

/* ---- Missing files ----------------------------------------------------------- */

type LibraryRoot = { id: number; path: string }

type MissingItem = Extract<WorklistItem, { type: 'missing_file' | 'wont_decode' }>

/* A rescan of a library folder, from when it's asked until the scan says
 * it's over: running, or what went wrong. `epoch` is the reconnect epoch it
 * was asked in: after an outage its end may never have arrived, so it's
 * forgotten rather than left on "Rescanning…". */
type Rescan = { epoch: number; failed: string | null }

/* Missing files (#666). A rescan reads a folder again: a file back where it
 * was leaves the list, and one that's gone for good stays, because a file
 * that's only away (an unplugged drive) has to keep its plays for when it's
 * back. So the owner gets a way out for each: a missing copy whose track
 * still has another on the disk is forgotten (its plays move to that copy),
 * and the track's last copy offers the track's own delete, which lists the
 * file as already gone. After a duplicate clean-up, one button forgets
 * every missing copy at once, after a question that names the count. */
function MissingFiles({ onFocusNode }: { onFocusNode: (id: number) => void }) {
  const touch = useTouchLayout()
  const toast = useToast()
  const owner = useAccount()?.role === 'owner'
  const { data, reload } = useWorklist()
  const [roots, setRoots] = useState<LibraryRoot[]>([])
  const [rescans, setRescans] = useState<Record<number, Rescan>>({})
  const [forgetting, setForgetting] = useState<ReadonlySet<number>>(new Set())
  const [problems, setProblems] = useState<Record<number, string>>({})
  const [asking, setAsking] = useState(false)
  const [forgettingAll, setForgettingAll] = useState(false)
  // Again after an outage (#119), when folders may have been added or
  // removed elsewhere.
  const reconnects = useReconnectEpoch()
  useEffect(() => {
    fetch(`${API}/library-roots`)
      .then((r) => r.json())
      .then(setRoots)
      .catch(() => undefined)
  }, [reconnects])

  const rescanEnded = (payload: unknown, failed: string | null) => {
    const { libraryRootId, error } = (payload ?? {}) as { libraryRootId?: number | null; error?: string }
    if (libraryRootId == null) return
    setRescans((current) => {
      if (!(libraryRootId in current)) return current
      const next = { ...current }
      if (failed == null) delete next[libraryRootId]
      else next[libraryRootId] = { epoch: reconnects, failed: error || failed }
      return next
    })
  }
  useWsEvent(['scan:done', 'scan:canceled', 'scan:paused'], (payload) => rescanEnded(payload, null))
  useWsEvent(['scan:error'], (payload) => rescanEnded(payload, 'The scan stopped.'))

  const items = (data ?? []).filter((i): i is MissingItem => i.type === 'missing_file' || i.type === 'wont_decode')
  const forgettable = items.filter((i) => i.type === 'missing_file' && (i.copiesOnDisk ?? 0) > 0)
  // The folders the listed files live under, each the deepest library
  // folder that holds one.
  const affected = roots.filter((root) => items.some((item) => libraryFolderOf(item.filePath, roots)?.id === root.id))

  const rescan = async (root: LibraryRoot) => {
    setRescans((current) => ({ ...current, [root.id]: { epoch: reconnects, failed: null } }))
    let failed: string | null = null
    try {
      const response = await fetch(`${API}/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ libraryRootId: root.id }),
      })
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null
        failed = body?.error ?? `Legato answered ${response.status}.`
      }
    } catch {
      failed = "Couldn't reach Legato."
    }
    if (failed != null) setRescans((current) => ({ ...current, [root.id]: { epoch: reconnects, failed } }))
  }

  const forget = async (item: MissingItem) => {
    setForgetting((ids) => new Set(ids).add(item.fileId))
    setProblems((current) => {
      const next = { ...current }
      delete next[item.fileId]
      return next
    })
    const result = await forgetMissingFile(item.fileId)
    setForgetting((ids) => {
      const next = new Set(ids)
      next.delete(item.fileId)
      return next
    })
    if (!result.ok) setProblems((current) => ({ ...current, [item.fileId]: result.error }))
    reload()
  }

  const forgetAll = async () => {
    setForgettingAll(true)
    const result = await forgetMissingCopies()
    setForgettingAll(false)
    setAsking(false)
    toast.show(result.ok ? forgotWords(result.value) : { title: "couldn't forget them", description: result.error })
    reload()
  }

  const question = forgetAllQuestion(forgettable.length)
  return (
    <>
      <Heading title="Missing files" count={data ? items.length : null}>
        Legato can't find or read these files where it last saw them. A drive that's unplugged shows up here too.
      </Heading>
      {owner && forgettable.length > 1 && (
        <Button variant="secondary" className="mb-[10px] self-start" onClick={() => setAsking(true)}>
          {`Forget ${plural(forgettable.length, 'missing copy', 'missing copies')}`}
        </Button>
      )}
      <div className="flex flex-col gap-[10px]">
        {items.map((item) => (
          <Card key={item.fileId} className="gap-[4px]">
            <div className="flex items-center gap-[8px]">
              <StatusDot status="bad" />
              <button
                type="button"
                onClick={() => onFocusNode(item.nodeId)}
                className={`min-w-0 flex-1 text-left text-[length:var(--text-body)] leading-[20px] font-medium text-[var(--color-ink)] ${touch ? 'touch-target' : ''}`}
              >
                {/* Truncated inside, so the touch target isn't clipped. */}
                <span className="block truncate">{item.nodeTitle}</span>
              </button>
              <span className="shrink-0 text-small text-[var(--color-ink-2)]">
                {item.type === 'missing_file' ? `since ${formatWhen(item.missingSince) ?? NO_VALUE}` : "won't decode"}
              </span>
            </div>
            <span data-selectable className="mono text-[11px] leading-[15px] break-all text-[var(--color-ink-3)]">
              {item.filePath}
            </span>
            {item.type === 'wont_decode' && (
              <span className="text-small [overflow-wrap:anywhere] text-[var(--color-ink-2)]">{item.error}</span>
            )}
            {item.type === 'missing_file' && item.copiesOnDisk != null && (
              <MissingCopyAction
                item={item}
                owner={owner}
                busy={forgetting.has(item.fileId)}
                problem={problems[item.fileId] ?? null}
                onForget={() => void forget(item)}
              />
            )}
          </Card>
        ))}
        {data && items.length === 0 && <Quiet>Every file is where Legato expects it.</Quiet>}
      </div>
      {affected.length > 0 && (
        <div className="mt-[14px] flex flex-col gap-[8px]">
          <div className="flex flex-wrap gap-[8px]">
            {affected.map((root) => {
              const running = rescans[root.id]?.epoch === reconnects && rescans[root.id]?.failed == null
              return (
                // A long folder path truncates inside the list's width; each
                // row above shows its whole path.
                <Button key={root.id} variant="secondary" className="max-w-full" disabled={running} onClick={() => void rescan(root)}>
                  <span className="min-w-0 truncate">{running ? 'Rescanning…' : `Rescan ${root.path}`}</span>
                </Button>
              )
            })}
          </div>
          {affected.map((root) => {
            const failed = rescans[root.id]?.epoch === reconnects ? rescans[root.id]?.failed : null
            return (
              failed && (
                <p key={root.id} role="alert" className="text-small [overflow-wrap:anywhere] text-[var(--color-bad)]">
                  Couldn't rescan {root.path}. {failed}
                </p>
              )
            )
          })}
        </div>
      )}
      <AlertDialog
        open={asking}
        onCancel={() => setAsking(false)}
        onConfirm={() => void forgetAll()}
        title={question.title}
        description={question.description}
        confirmLabel={forgettingAll ? 'Forgetting…' : `Forget ${formatCount(forgettable.length)}`}
        destructive
        busy={forgettingAll}
        className="w-[min(420px,calc(100vw-32px))]"
      />
    </>
  )
}

/* Under a missing file: whether its track has another copy on the disk,
 * and for the owner, the way out that follows from it. */
function MissingCopyAction({
  item,
  owner,
  busy,
  problem,
  onForget,
}: {
  item: Extract<WorklistItem, { type: 'missing_file' }>
  owner: boolean
  busy: boolean
  problem: string | null
  onForget: () => void
}) {
  const another = (item.copiesOnDisk ?? 0) > 0
  return (
    <>
      <div className="flex items-center justify-between gap-[8px]">
        <span className="text-small text-[var(--color-ink-2)]">
          {another ? 'The track plays another copy.' : "The track's only copy."}
        </span>
        {owner &&
          (another ? (
            <Button variant="secondary" size="sm" disabled={busy} onClick={onForget}>
              {busy ? 'Forgetting…' : 'Forget'}
            </Button>
          ) : (
            <Button variant="secondary" size="sm" onClick={() => requestDelete({ kind: 'track', id: item.nodeId, title: item.nodeTitle })}>
              Delete track
            </Button>
          ))}
      </div>
      {problem && (
        <p role="alert" className="text-small [overflow-wrap:anywhere] text-[var(--color-bad)]">
          {problem}
        </p>
      )}
    </>
  )
}

/* ---- Enrichment to confirm ------------------------------------------------------ */

type Candidate = {
  id: number
  mbid: string
  release_title: string | null
  release_date: string | null
  score: number
  duration_delta_ms: number | null
}

function formatDelta(ms: number | null): string | null {
  if (ms == null) return null
  const sign = ms < 0 ? '−' : '+'
  return `${sign}${formatDuration(Math.abs(ms))}`
}

function EnrichmentItem({
  item,
  onDone,
  onFocusNode,
}: {
  item: Extract<WorklistItem, { type: 'enrichment_flag' }>
  onDone: () => void
  onFocusNode: (id: number) => void
}) {
  const touch = useTouchLayout()
  const graph = useGraph()
  const [candidates, setCandidates] = useState<Candidate[] | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  // None of the candidates is it: the paste box, as a row without any has.
  const [pasting, setPasting] = useState(false)
  // Again after an outage (#119), keeping the pick if it's still there.
  const reconnects = useReconnectEpoch()
  useEffect(() => {
    fetch(`${API}/hygiene/match-candidates/${item.nodeId}`)
      .then((r) => r.json())
      .then((list: Candidate[]) => {
        setCandidates(list)
        setChosen((prev) => (prev != null && list.some((c) => c.mbid === prev) ? prev : (list[0]?.mbid ?? null)))
      })
      .catch(() => setCandidates([]))
  }, [item.nodeId, reconnects])
  const use = async () => {
    if (!chosen) return
    await fetch(`${API}/hygiene/match-candidates/${item.nodeId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mbid: chosen }),
    })
    onDone()
  }
  // The server names the track's artist and album (#667); one from before
  // then leaves the map's own line for it.
  const named = item.artist !== undefined || item.album !== undefined
  const artist = named ? (item.artist ?? null) : (graph.byId.get(item.nodeId)?.subtitle ?? null)
  const byline = named ? [item.artist, item.album].filter(Boolean).join(' · ') : artist
  return (
    <Card>
      <div className="flex flex-col">
        <button
          type="button"
          onClick={() => onFocusNode(item.nodeId)}
          className={`flex min-w-0 flex-col text-left ${touch ? 'touch-target' : ''}`}
        >
          <span className="truncate text-[length:var(--text-body)] leading-[20px] font-medium text-[var(--color-ink)]">{item.nodeTitle}</span>
          {(byline || item.note) && (
            <span className="text-small [overflow-wrap:anywhere] text-[var(--color-ink-2)]">{byline || item.note}</span>
          )}
        </button>
        <OutLink href={recordingSearch({ title: item.nodeTitle, artist })} className="self-start">
          Search MusicBrainz
        </OutLink>
      </div>
      {candidates && candidates.length > 0 && !pasting ? (
        <>
          <div role="radiogroup" aria-label={`Releases for ${item.nodeTitle}`} className="flex flex-col gap-[6px]">
            {candidates.map((c) => {
              const selected = c.mbid === chosen
              const page = recordingPage(c.mbid)
              return (
                // The recording's link sits on the row, over the facts
                // line's end, but outside the radio: a link can't be inside
                // a button.
                <div
                  key={c.mbid}
                  className={`relative overflow-hidden rounded-[var(--radius-control)] border transition-colors duration-[var(--motion-fast)] ${
                    selected
                      ? 'border-[var(--color-accent)] bg-[color-mix(in_srgb,var(--color-accent)_10%,transparent)]'
                      : 'border-[var(--color-line)]'
                  }`}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setChosen(c.mbid)}
                    className={`flex w-full flex-col px-[10px] py-[8px] text-left ${selected ? '' : 'hover:bg-[var(--color-wash)]'}`}
                  >
                    <span className="text-[length:var(--text-body)] leading-[20px] font-medium [overflow-wrap:anywhere] text-[var(--color-ink)]">
                      {c.release_title ?? c.mbid}
                    </span>
                    <span className={`mono text-[11px] text-[var(--color-ink-2)] ${page ? 'pr-[84px]' : ''}`}>
                      {[c.release_date?.slice(0, 4), `${Math.round(c.score * 100)}% match`, formatDelta(c.duration_delta_ms)]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </button>
                  {page && (
                    <span className="absolute right-[10px] bottom-[7px] flex">
                      <OutLink
                        href={page}
                        label={`Open ${c.release_title ?? 'this recording'} on MusicBrainz`}
                        className={touch ? 'touch-target' : ''}
                        compact
                      >
                        MusicBrainz
                      </OutLink>
                    </span>
                  )}
                </div>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center gap-[8px]">
            <Button variant="primary" disabled={!chosen} onClick={() => void use()}>
              Use this release
            </Button>
            <Button variant="secondary" onClick={onDone}>
              Skip
            </Button>
          </div>
          <p className="flex flex-wrap items-baseline gap-x-[6px] text-small text-[var(--color-ink-2)]">
            None of these?
            <Button onClick={() => setPasting(true)}>paste its link</Button>
          </p>
        </>
      ) : (
        candidates && (
          <ManualMatch
            nodeId={item.nodeId}
            intro={
              pasting
                ? 'None of these? Paste the MusicBrainz link of the recording this track is.'
                : "Nothing to pick from. Paste the track's MusicBrainz recording link."
            }
            autoFocus={pasting}
            dismiss={pasting ? { label: 'Back', onClick: () => setPasting(false) } : { label: 'Skip', onClick: onDone }}
            onMatched={onDone}
          />
        )
      )}
    </Card>
  )
}

function EnrichmentToConfirm({ onFocusNode }: { onFocusNode: (id: number) => void }) {
  const { data, reload } = useWorklist()
  // Skip moves past an item for now without changing anything; it's back
  // the next time the panel opens.
  const [skipped, setSkipped] = useState<Set<number>>(new Set())
  const items = (data ?? []).filter(
    (i): i is Extract<WorklistItem, { type: 'enrichment_flag' }> => i.type === 'enrichment_flag' && !skipped.has(i.nodeId),
  )
  return (
    <>
      <Heading title="Lookups to confirm" count={data ? items.length : null}>
        Tracks MusicBrainz couldn't match on its own. Pick the release you own, or paste the track's MusicBrainz link.
      </Heading>
      <div className="flex flex-col gap-[10px]">
        {items.map((item) => (
          <EnrichmentItem
            key={item.nodeId}
            item={item}
            onFocusNode={onFocusNode}
            onDone={() => {
              setSkipped((prev) => new Set(prev).add(item.nodeId))
              reload()
            }}
          />
        ))}
        {data && items.length === 0 && <Quiet>Nothing left to confirm.</Quiet>}
      </div>
    </>
  )
}

/* ---- Tag writes ------------------------------------------------------------------ */

const STATUS_DOT: Record<TagWrite['status'], Status> = {
  pending_review: 'accent',
  approved: 'accent',
  written: 'ok',
  failed: 'bad',
  reverted: 'idle',
}

/* The fields a tag write names by their code, in words. Issue #594's IDs
 * are a match made by hand's; #667 words the ones whose code isn't a word
 * already. The rest read as they are. */
const FIELD_WORDS: Record<string, string> = {
  releaseDate: 'release date',
  releaseType: 'release type',
  albumArtist: 'album artist',
  trackNo: 'track number',
  discNo: 'disc number',
  mbRecordingId: 'MusicBrainz recording',
  mbReleaseId: 'MusicBrainz release',
  mbReleaseGroupId: 'MusicBrainz release group',
  mbArtistIds: 'MusicBrainz artists',
  mbAlbumArtistIds: 'MusicBrainz album artists',
}

type DiffValue = string | number | string[]

/** Each change, old struck through beside new. An old value of null is one
 * that differs from file to file, in a card's changes for all of them. */
export function DiffRows({ diff }: { diff: { field: string; oldValue: DiffValue | null; newValue: DiffValue }[] }) {
  return (
    <ul className="flex flex-col gap-[2px]">
      {diff.map((d) => (
        <li key={d.field} className="flex min-w-0 flex-wrap items-baseline gap-x-[6px] text-[length:var(--text-secondary)] leading-[18px]">
          <span className="text-[var(--color-ink-2)]">{FIELD_WORDS[d.field] ?? d.field}</span>
          {d.oldValue === null ? (
            <span className="text-small text-[var(--color-ink-3)]">differs by file</span>
          ) : (
            <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-3)] line-through">
              {formatDiffValue(d.oldValue) || NO_VALUE}
            </span>
          )}
          <span aria-hidden="true" className="text-[var(--color-ink-3)]">
            ›
          </span>
          <span className="mono text-[length:var(--text-mono)] [overflow-wrap:anywhere] text-[var(--color-ink)]">
            {formatDiffValue(d.newValue)}
          </span>
        </li>
      ))}
    </ul>
  )
}

// Cards a page, and the tracks an edit's card lists before "show all".
const TAG_WRITE_PAGE = 50
const EDIT_TRACKS_SHOWN = 8

function TagWrites({ onFocusNode }: { onFocusNode: (id: number) => void }) {
  const [shown, setShown] = useState(TAG_WRITE_PAGE)
  const { data, reload } = useTagWrites(shown)
  const { data: counts, reload: reloadCounts } = useTagWriteCounts()
  const cards = data ? tagWriteCards(data) : null
  const after = () => {
    reload()
    reloadCounts()
  }
  return (
    <>
      <Heading title="Tag writes" count={counts ? counts.statuses.pending_review : null}>
        Edits waiting to be written to your files, newest first. Anything written can be reverted here.
      </Heading>
      <div className="flex flex-col gap-[10px]">
        {(cards ?? []).map((card) => (
          <TagWriteCardView key={card.key} card={card} onFocusNode={onFocusNode} onChanged={after} />
        ))}
        {cards && cards.length === 0 && <Quiet>No tag writes yet. Edits from a track's details land here for review.</Quiet>}
      </div>
      {cards && counts && cards.length < counts.cards && (
        <div className="mt-[10px] flex items-center gap-[10px]">
          <Button variant="secondary" onClick={() => setShown((n) => n + TAG_WRITE_PAGE)}>
            Show more
          </Button>
          <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-2)]">
            {formatCount(cards.length)} of {formatCount(counts.cards)}
          </span>
        </div>
      )}
    </>
  )
}

/* One card: an edit and its files, or one write. The heading names the
 * album, track or artist and opens it; an edit lists its tracks, each opening
 * its own. The buttons act on the whole card. */
function TagWriteCardView({ card, onFocusNode, onChanged }: { card: TagWriteCard; onFocusNode: (id: number) => void; onChanged: () => void }) {
  const touch = useTouchLayout()
  const [busy, setBusy] = useState(false)
  const [all, setAll] = useState(false)
  const heading = cardHeading(card)
  const byline = cardByline(card)
  const status = oneStatus(card)
  const shared = sharedChanges(card)
  const lone = card.editId == null
  const single = card.writes[0]!
  const waiting = writesIn(card, 'pending_review')
  const written = writesIn(card, 'written')
  const failed = writesIn(card, 'failed')

  const act = async (requests: { path: string; method: 'POST' | 'DELETE' }[]) => {
    setBusy(true)
    try {
      // One at a time: each write and revert reads its file back.
      for (const r of requests) await fetch(`${API}${r.path}`, { method: r.method })
    } finally {
      setBusy(false)
      onChanged()
    }
  }
  const approve = () =>
    act(lone ? [{ path: `/tag-writes/${single.id}/approve`, method: 'POST' }] : [{ path: `/tag-writes/edits/${card.editId}/approve`, method: 'POST' }])
  const discardWaiting = () =>
    act(lone ? [{ path: `/tag-writes/${single.id}`, method: 'DELETE' }] : [{ path: `/tag-writes/edits/${card.editId}`, method: 'DELETE' }])
  const revert = () => act(written.map((w) => ({ path: `/tag-writes/${w.id}/revert`, method: 'POST' as const })))
  const discardFailed = () => act(failed.map((w) => ({ path: `/tag-writes/${w.id}`, method: 'DELETE' as const })))

  const titleClass = `min-w-0 flex-1 text-left text-[length:var(--text-body)] leading-[20px] font-medium text-[var(--color-ink)]`
  const tracks = lone ? [] : all ? card.writes : card.writes.slice(0, EDIT_TRACKS_SHOWN)
  return (
    <Card>
      <div className="flex flex-col">
        <div className="flex items-center gap-[8px]">
          <StatusDot status={STATUS_DOT[status ?? (failed.length > 0 ? 'failed' : single.status)]} />
          {heading.nodeId != null ? (
            <button type="button" onClick={() => onFocusNode(heading.nodeId!)} className={`${titleClass} ${touch ? 'touch-target' : ''}`}>
              <span className="block truncate">{heading.title}</span>
            </button>
          ) : (
            <span className={`${titleClass} truncate`}>{heading.title}</span>
          )}
          <span className="shrink-0 text-small text-[var(--color-ink-2)]">{cardStatusLine(card)}</span>
        </div>
        {byline && (
          <span title={byline} className="truncate pl-[16px] text-small text-[var(--color-ink-2)]">
            {byline}
          </span>
        )}
        {lone && single.file_path && (
          <span data-selectable title={single.file_path} className="mono truncate pl-[16px] text-[11px] leading-[15px] text-[var(--color-ink-3)]">
            {single.file_path.slice(Math.max(single.file_path.lastIndexOf('/'), single.file_path.lastIndexOf('\\')) + 1)}
          </span>
        )}
      </div>
      {shared && <DiffRows diff={shared} />}
      {tracks.length > 0 && (
        <ul className="flex flex-col">
          {tracks.map((w) => (
            <TagWriteTrack key={w.id} write={w} showDiff={!shared} showStatus={!status} showAlbum={single.edit_node_type !== 'release'} onFocusNode={onFocusNode} />
          ))}
          {!all && card.writes.length > EDIT_TRACKS_SHOWN && (
            <li>
              <Button onClick={() => setAll(true)}>{`show all ${formatCount(card.writes.length)}`}</Button>
            </li>
          )}
        </ul>
      )}
      {lone && single.error_message && <p className="mono text-[11px] [overflow-wrap:anywhere] text-[var(--color-bad)]">{single.error_message}</p>}
      {waiting.length > 0 ? (
        <div className="flex gap-[8px]">
          <Button variant="primary" disabled={busy} onClick={() => void approve()}>
            {busy ? 'Writing…' : lone ? 'Write to file' : `Write to ${plural(waiting.length, 'file')}`}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => void discardWaiting()}>
            Discard
          </Button>
        </div>
      ) : (
        (written.length > 0 || failed.length > 0) && (
          <div className="flex gap-[8px]">
            {written.length > 0 && (
              <Button variant="secondary" disabled={busy} onClick={() => void revert()}>
                {busy ? 'Reverting…' : written.length > 1 ? `Revert ${plural(written.length, 'file')}` : 'Revert'}
              </Button>
            )}
            {failed.length > 0 && (
              <Button variant="secondary" disabled={busy} onClick={() => void discardFailed()}>
                {failed.length === card.writes.length ? 'Discard' : `Discard ${formatCount(failed.length)} failed`}
              </Button>
            )}
          </div>
        )
      )}
    </Card>
  )
}

/* One of an edit's files: its track, opening it, and what the card's
 * heading doesn't already say. */
function TagWriteTrack({
  write,
  showDiff,
  showStatus,
  showAlbum,
  onFocusNode,
}: {
  write: TagWrite
  showDiff: boolean
  showStatus: boolean
  showAlbum: boolean
  onFocusNode: (id: number) => void
}) {
  const touch = useTouchLayout()
  const title = writeTitle(write)
  const detail = showAlbum ? write.album_title : null
  return (
    <li className={`flex flex-col gap-[2px] ${touch ? '' : 'py-[3px]'}`}>
      <div className={`flex ${touch ? 'min-h-[44px]' : 'min-h-[24px]'} items-center gap-[8px]`}>
        {write.track_id != null ? (
          <button
            type="button"
            onClick={() => onFocusNode(write.track_id!)}
            className={`min-w-0 flex-1 text-left text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink)] hover:underline ${touch ? 'touch-target' : ''}`}
          >
            <span className="block truncate" title={write.file_path ?? undefined}>
              {title}
              {detail && <span className="text-[var(--color-ink-2)]"> · {detail}</span>}
            </span>
          </button>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-secondary)] leading-[18px] text-[var(--color-ink-2)]">{title}</span>
        )}
        {showStatus && (
          <span className="flex shrink-0 items-center gap-[6px] text-small text-[var(--color-ink-2)]">
            <StatusDot status={STATUS_DOT[write.status]} size={6} />
            {STATUS_WORDS[write.status]}
          </span>
        )}
      </div>
      {showDiff && <DiffRows diff={parseDiff(write)} />}
      {write.error_message && <p className="mono text-[11px] [overflow-wrap:anywhere] text-[var(--color-bad)]">{write.error_message}</p>}
    </li>
  )
}

/* ---- Split and joined artists (#595) ---------------------------------------- */

/* Every artist line the owner decided by hand, split or kept whole, the
 * newest first. Undoing one lets the library's own rules decide the line
 * again. Neither the decision nor undoing it writes to the files. */
function ArtistLineDecisions() {
  const { data, reload } = useArtistLineDecisions()
  const [undoing, setUndoing] = useState<number | null>(null)
  const undo = async (id: number) => {
    setUndoing(id)
    try {
      await fetch(`${API}/hygiene/artist-lines/${id}`, { method: 'DELETE' })
    } finally {
      setUndoing(null)
      reload()
    }
  }
  return (
    <>
      <Heading title="Split and joined artists" count={data ? data.length : null}>
        Artist names joined by “,” or “&” that you split into several artists, or kept as one. Undo one and Legato decides it again. Nothing
        in your files changes either way.
      </Heading>
      <div className="flex flex-col gap-[10px]">
        {(data ?? []).map((decision) => (
          <Card key={decision.id}>
            <div className="flex items-start gap-[8px]">
              <StatusDot status="accent" className="mt-[6px]" />
              <span className="min-w-0 flex-1 text-[length:var(--text-body)] leading-[20px] [overflow-wrap:anywhere] text-[var(--color-ink)]">
                {decisionLine(decision)}
              </span>
            </div>
            <span className="text-small text-[var(--color-ink-2)]">decided {formatWhen(decision.decidedAt) ?? ''}</span>
            <Button variant="secondary" className="self-start" disabled={undoing === decision.id} onClick={() => void undo(decision.id)}>
              {undoing === decision.id ? 'Undoing…' : 'Undo'}
            </Button>
          </Card>
        ))}
        {data && data.length === 0 && <Quiet>Nothing decided by hand. A joined artist's details can split it, or keep it as one.</Quiet>}
      </div>
    </>
  )
}
