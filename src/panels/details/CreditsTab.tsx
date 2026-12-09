import { useEffect, useState } from 'react'
import { Button } from '../../ui/Button'
import { CoverArt } from '../../ui/CoverArt'
import { IconButton } from '../../ui/IconButton'
import { SectionLabel } from '../../ui/SectionLabel'
import { TextField } from '../../ui/TextField'
import { NO_VALUE, plural } from '../../ui/format'
import { useGraph } from '../../canvas/graphContext'
import { API, type NodeDetail } from '../useNodeDetail'
import { TYPE_WORD, type CreditedPerson } from '../nodeDetailsData'
import { Section } from './Section'

/* The credits tab: who made a node, by role ("produced by", "performed
 * by"), each a 48px row with the name over the role, how many of the node's
 * tracks they're on, and a 28px picture only when there is one (Legato v4,
 * #633). Then the connections the listener made by hand. A row opens its
 * person, in the panel as every link there does, or on the phone's details
 * page, which draws this with `sheet` set: two-line touch rows, 52px, the
 * name at 16px over the role at 13 (#644). */

const ROLE_GROUP: Record<string, string> = {
  producer: 'produced by',
  engineer: 'engineered by',
  mixing: 'mixed by',
  artist: 'performed by',
  featured: 'performed by',
  performer: 'performed by',
}

export function CreditsTab({
  node,
  people,
  reload,
  onFocusNode,
  sheet = false,
}: {
  node: NodeDetail
  people: CreditedPerson[]
  reload: () => void
  onFocusNode: (id: number) => void
  sheet?: boolean
}) {
  const groups = new Map<string, typeof people>()
  for (const person of people) {
    const group = ROLE_GROUP[person.role] ?? person.role
    groups.set(group, [...(groups.get(group) ?? []), person])
  }
  const personal = node.edges.filter((e) => e.type === 'personal')
  const [adding, setAdding] = useState(false)
  // The panel's groups sit 8px in, their labels 14px under the last row and
  // 4px over the first, each row 8px in with the hover the other lists have
  // (Legato v4, #635). The sheet keeps v2's.
  const groupProps = sheet ? {} : { className: '', labelClassName: 'px-[8px] pt-[14px] pb-[4px]' }
  const row = sheet
    ? 'flex min-h-[52px] w-full items-center gap-[12px] text-left'
    : 'flex min-h-[48px] w-full items-center gap-[10px] rounded-[var(--radius-control)] px-[8px] text-left transition-colors duration-[var(--motion-fast)] hover:bg-[var(--color-wash)]'

  return (
    <>
      {[...groups.entries()].map(([group, members]) => (
        <Section key={group} label={group} {...groupProps}>
          <ul>
            {members.map((person) => {
              // Legato v4 (#633): the name leads the row, so names line up
              // whether or not there's a picture, and nobody gets an empty
              // circle. A picture, when there is one, is 28px at the end.
              return (
                <li key={`${person.id}-${person.role}`}>
                  <button type="button" onClick={() => onFocusNode(person.id)} className={row}>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span
                        className={`truncate text-[var(--color-ink)] ${sheet ? 'text-[16px] leading-[22px]' : 'text-[length:var(--text-body)] leading-[20px]'}`}
                      >
                        {person.title || NO_VALUE}
                      </span>
                      <span className={`truncate text-[var(--color-ink-2)] ${sheet ? 'text-secondary' : 'text-small'}`}>{person.role}</span>
                    </span>
                    {node.type !== 'recording' && (
                      <span className="mono text-[length:var(--text-mono)] text-[var(--color-ink-3)]">{plural(person.count, 'track')}</span>
                    )}
                    <CoverArt nodeId={person.id} size="thumb" radius="round" absent="none" className="size-[28px]" />
                  </button>
                </li>
              )
            })}
          </ul>
        </Section>
      ))}
      {groups.size === 0 && (
        <p className={`mt-[16px] text-[length:var(--text-secondary)] text-[var(--color-ink-2)]${sheet ? '' : ' px-[8px]'}`}>
          No credits in the tags for this one.
        </p>
      )}

      <Section
        label="your connections"
        action={!adding ? <Button onClick={() => setAdding(true)}>+ add</Button> : undefined}
        {...(sheet ? {} : { className: 'mt-[10px] px-[8px]' })}
      >
        {personal.length === 0 && !adding && (
          <p className="mt-[4px] text-small text-[var(--color-ink-3)]">Links you make between music show up here and on the map.</p>
        )}
        <ul className="mt-[4px] flex flex-col gap-[8px]">
          {personal.map((edge) => (
            <li key={edge.id} className="group flex items-start gap-[8px]">
              <button type="button" onClick={() => onFocusNode(edge.other_id)} className="flex min-w-0 flex-1 flex-col text-left">
                <span className="text-small text-[var(--color-ink-2)]">
                  {edge.direction === 'out' ? (edge.label ?? 'connected to') : `${edge.label ?? 'connected'} from`}
                </span>
                <span className="truncate text-[length:var(--text-body)] leading-[20px] font-medium text-[var(--color-ink)]">
                  {edge.other_title}
                </span>
                {edge.note && <span className="text-small text-[var(--color-ink-3)]">{edge.note}</span>}
              </button>
              <IconButton
                icon="cancel"
                label="Remove connection"
                // A touch has no hover to reveal it: in the sheet it's
                // always there, at 44px.
                size={sheet ? 44 : 26}
                iconSize={sheet ? 18 : undefined}
                tooltip={!sheet}
                tone="ink-3"
                className={sheet ? '' : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'}
                onClick={async () => {
                  await fetch(`${API}/edges/${edge.id}`, { method: 'DELETE' })
                  reload()
                }}
              />
            </li>
          ))}
        </ul>
        {adding && (
          <NewConnection
            sheet={sheet}
            fromId={node.id}
            onDone={() => {
              setAdding(false)
              reload()
            }}
            onCancel={() => setAdding(false)}
          />
        )}
      </Section>
    </>
  )
}

/* A connection the listener makes: pick what this led to, say how, and
 * optionally why. Stored as a 'personal' edge (routes/edges.ts). */
function NewConnection({
  fromId,
  onDone,
  onCancel,
  sheet = false,
}: {
  fromId: number
  onDone: () => void
  onCancel: () => void
  sheet?: boolean
}) {
  const graph = useGraph()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<{ id: number; type: string; title: string }[]>([])
  const [target, setTarget] = useState<{ id: number; type: string; title: string } | null>(null)
  const [relation, setRelation] = useState('led me to')
  const [note, setNote] = useState('')

  useEffect(() => {
    const q = query.trim()
    if (!q || target) return
    let cancelled = false
    const timer = setTimeout(() => {
      fetch(`${API}/search?${new URLSearchParams({ q, limit: '6' })}`)
        .then((r) => r.json())
        .then((hits: { id: number; type: string; title: string }[]) => !cancelled && setResults(hits.filter((h) => h.id !== fromId)))
        .catch(() => undefined)
    }, 150)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [query, target, fromId])

  const add = async () => {
    if (!target || !relation.trim()) return
    await fetch(`${API}/edges`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fromNode: fromId,
        toNode: target.id,
        type: 'personal',
        label: relation.trim(),
        note: note.trim() || undefined,
      }),
    })
    onDone()
  }

  return (
    <div className="mt-[10px] flex flex-col gap-[10px] rounded-[var(--radius-card)] bg-[var(--color-wash)] p-[12px]">
      <SectionLabel>new connection</SectionLabel>
      {target ? (
        <div className="flex items-center gap-[10px]">
          <CoverArt nodeId={target.id} size="thumb" radius={target.type === 'artist' ? 'round' : 'sm'} className="size-[32px]" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[length:var(--text-body)] leading-[20px] font-medium text-[var(--color-ink)]">
              {target.title}
            </span>
            <span className="truncate text-small text-[var(--color-ink-2)]">
              {[TYPE_WORD[target.type] ?? target.type, graph.byId.get(target.id)?.subtitle].filter(Boolean).join(' · ')}
            </span>
          </span>
          <Button onClick={() => setTarget(null)}>change</Button>
        </div>
      ) : (
        <>
          <TextField
            prose
            autoFocus
            size={sheet ? 'lg' : 'md'}
            label="Connect to"
            placeholder="Search for an artist, album or track"
            value={query}
            onChange={setQuery}
          />
          {results.length > 0 && (
            <ul className="flex flex-col">
              {results.map((hit) => (
                <li key={hit.id}>
                  <button
                    type="button"
                    onClick={() => setTarget(hit)}
                    className={`flex w-full items-center gap-[8px] rounded-[8px] px-[6px] text-left hover:bg-[var(--color-wash)] ${
                      sheet ? 'h-[44px]' : 'h-[36px]'
                    }`}
                  >
                    <span className="min-w-0 flex-1 truncate text-[length:var(--text-secondary)] text-[var(--color-ink)]">{hit.title}</span>
                    <span className="text-small text-[var(--color-ink-3)]">{TYPE_WORD[hit.type] ?? hit.type}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <TextField prose size={sheet ? 'lg' : 'md'} label="Relation" placeholder="led me to" value={relation} onChange={setRelation} />
      <TextField prose size={sheet ? 'lg' : 'md'} label="Note" placeholder="note (optional)" value={note} onChange={setNote} />
      <div className="flex gap-[8px]">
        <Button variant="primary" disabled={!target || !relation.trim()} onClick={() => void add()}>
          Add connection
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          cancel
        </Button>
      </div>
    </div>
  )
}
