import { useState, useSyncExternalStore } from 'react'
import type { GraphNode } from '../canvas/useGraphData'
import type { ViewMode } from '../shell/Capsule'
import { MOD_KEY_LABEL } from '../shell/keys'
import type { MapMode, RailItem } from '../shell/panels'
import type { IconName } from '../ui/Icon'

/* Commands in search (Legato v4, #641). The palette finds music, and it runs
 * things too: every destination and every map mode is a few keys away.
 *
 * A feature adds its own commands with one registerCommands call, at its
 * module's top level, and the palette and the phone's search list them with
 * no change of their own. App.tsx builds the CommandContext a command reads
 * and runs against: what's on screen, what's playing, what's selected, the
 * palette's top result, and the actions it may take.
 *
 * A command matches a query when every word of the query starts a word of
 * its title or of a keyword. Title matches rank above keyword matches, then
 * whichever was run most recently on this device goes first. A query that
 * starts with ">" lists commands alone, every one of them when nothing
 * follows it. */

export type Theme = 'dark' | 'light'

/** What a command can do. App.tsx supplies them. */
export type CommandActions = {
  setViewMode: (mode: ViewMode) => void
  /** Opens one of the rail's panels, or leaves it open if it is. */
  openLeft: (item: RailItem) => void
  shuffleLibrary: () => void
  /** Stops playback and empties the queue (#670). Present only while the
   * player has something loaded, so "Stop" shows only then. */
  stop?: () => void
  /** The map toolbar's "fit the map". Only while the map is showing. */
  fitMap: () => void
  /** Opens the map toolbar's options. Only while the map is showing. */
  openMapOptions: () => void
  setTheme: (theme: Theme) => void
  /** Map options' "lock layout". */
  setLayoutLocked: (locked: boolean) => void
  /** The map's modes (W06). Absent until App.tsx holds them, so a command
   * that needs it says so in `when`. */
  setMapMode?: (mode: MapMode) => void
}

export type CommandContext = {
  viewMode: ViewMode
  playingNode: GraphNode | null
  selectedNode: GraphNode | null
  /** The palette's current top music result, for commands about "this".
   * Null on an empty query, a ">" query, and wherever there's no palette. */
  topResult: GraphNode | null
  /** What the map is doing (W06). Absent until App.tsx holds it. */
  mapMode?: MapMode
  theme: Theme
  /** Map options' "lock layout". */
  layoutLocked: boolean
  actions: CommandActions
}

export type Command = {
  /** Stable across runs: this device's recency is kept by it. */
  id: string
  title: string | ((ctx: CommandContext) => string)
  keywords?: string[]
  icon: IconName
  /** "on" / "off" at the row's right, for a toggle. A command with a state
   * is a toggle: running it from the palette leaves the palette open, so the
   * flip can be seen. */
  state?: (ctx: CommandContext) => 'on' | 'off' | null
  /** Something to say at the row's right in mono, such as a count that
   * arrives later: "3 links". Null until it's known. */
  detail?: (ctx: CommandContext) => string | null
  /** The key that runs it without the palette, as its keycap reads. The
   * feature that registers the command binds the key; this only shows it. */
  shortcut?: string
  /** Hides the command while it doesn't apply. */
  when?: (ctx: CommandContext) => boolean
  run: (ctx: CommandContext) => void
}

/** A command as one row draws it, in a given context. */
export type CommandRow = {
  command: Command
  title: string
  state: 'on' | 'off' | null
  detail: string | null
}

/** A command row's element id in a search list, for aria-activedescendant. */
export const commandOptionId = (row: CommandRow) => `search-command-${row.command.id}`

/* ---- The registry ---------------------------------------------------------- */

export type CommandRegistry = {
  register: (commands: Command[]) => void
  /** Every command, in the order they were first registered. The same array
   * until the next register, for useSyncExternalStore. */
  all: () => readonly Command[]
  subscribe: (listener: () => void) => () => void
}

export function createCommandRegistry(): CommandRegistry {
  const byId = new Map<string, Command>()
  let snapshot: readonly Command[] = []
  const listeners = new Set<() => void>()
  return {
    // A second registration of an id replaces the first in its place, so a
    // module that runs again (hot reload) doesn't list its commands twice.
    register(commands) {
      for (const command of commands) byId.set(command.id, command)
      snapshot = [...byId.values()]
      for (const listener of listeners) listener()
    },
    all: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/** The app's registry. Features register with registerCommands. */
export const commandRegistry = createCommandRegistry()

export function registerCommands(commands: Command[]): void {
  commandRegistry.register(commands)
}

/** Every registered command, kept current as features register more. */
export function useRegisteredCommands(registry: CommandRegistry = commandRegistry): readonly Command[] {
  return useSyncExternalStore(registry.subscribe, registry.all, registry.all)
}

/* ---- Recency, per device ----------------------------------------------------- */

const RECENCY_KEY = 'legato:recent-commands'

/** When each command was last run on this device, by id, in ms. */
export type CommandRecency = ReadonlyMap<string, number>

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function readCommandRecency(): CommandRecency {
  try {
    const parsed = JSON.parse(storage()?.getItem(RECENCY_KEY) ?? '{}') as unknown
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) return new Map()
    return new Map(Object.entries(parsed).filter((entry): entry is [string, number] => typeof entry[1] === 'number'))
  } catch {
    return new Map()
  }
}

/** Keeps the newest this many, so the list can't grow without end as
 * contextual commands come and go. */
const RECENCY_LIMIT = 50

export function noteCommandRun(id: string, at = Date.now()): void {
  const next = new Map(readCommandRecency())
  next.set(id, at)
  const kept = [...next].sort((a, b) => b[1] - a[1]).slice(0, RECENCY_LIMIT)
  try {
    storage()?.setItem(RECENCY_KEY, JSON.stringify(Object.fromEntries(kept)))
  } catch {
    // A full or refused store forgets the order, and nothing else.
  }
}

/** Runs a command from a list, and remembers it ran. "stays" for a toggle,
 * whose list stays open to show its new state; "closes" for anything else. */
export function runCommand(command: Command, ctx: CommandContext): 'stays' | 'closes' {
  noteCommandRun(command.id)
  command.run(ctx)
  return command.state ? 'stays' : 'closes'
}

/* ---- Matching ------------------------------------------------------------------ */

/** The query a search field holds, split into its parts: a leading ">"
 * asks for commands alone. */
export function parseCommandQuery(query: string): { commandsOnly: boolean; text: string } {
  const trimmed = query.trimStart()
  if (trimmed.startsWith('>')) return { commandsOnly: true, text: trimmed.slice(1).trim() }
  return { commandsOnly: false, text: query.trim() }
}

/** Words as matching sees them: lower case, accents off, split at anything
 * that isn't a letter or a digit. */
export function commandWords(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
}

/** 0 when every query word starts a word of the title, 1 when some need a
 * keyword, null when a word starts neither. */
function matchRank(query: string[], title: string[], keywords: string[]): 0 | 1 | null {
  if (query.every((q) => title.some((w) => w.startsWith(q)))) return 0
  if (query.every((q) => title.some((w) => w.startsWith(q)) || keywords.some((w) => w.startsWith(q)))) return 1
  return null
}

/** A command as a row, or null when it doesn't apply in this context. A
 * command that throws is left out rather than taking the list down. */
export function resolveCommand(command: Command, ctx: CommandContext): CommandRow | null {
  try {
    if (command.when && !command.when(ctx)) return null
    const title = typeof command.title === 'function' ? command.title(ctx) : command.title
    return { command, title, state: command.state?.(ctx) ?? null, detail: command.detail?.(ctx) ?? null }
  } catch (error) {
    console.warn(`[commands] ${command.id} left out:`, error)
    return null
  }
}

type MatchOptions = {
  registry?: CommandRegistry
  /** The commands to match; the registry's by default. */
  commands?: readonly Command[]
  recency?: CommandRecency
}

/** The commands that match `text` (a query without its ">") in `ctx`, best
 * first: title matches, then keyword matches, each most recently run first,
 * then in the order they were registered. An empty text matches all of
 * them. */
export function matchCommands(text: string, ctx: CommandContext, options: MatchOptions = {}): CommandRow[] {
  const commands = options.commands ?? (options.registry ?? commandRegistry).all()
  const recency = options.recency ?? readCommandRecency()
  const query = commandWords(text)
  const ranked: { row: CommandRow; rank: number; ranAt: number; order: number }[] = []
  commands.forEach((command, order) => {
    const row = resolveCommand(command, ctx)
    if (!row) return
    const rank = matchRank(query, commandWords(row.title), commandWords((command.keywords ?? []).join(' ')))
    if (rank == null) return
    ranked.push({ row, rank, ranAt: recency.get(command.id) ?? -Infinity, order })
  })
  ranked.sort((a, b) => a.rank - b.rank || b.ranAt - a.ranAt || a.order - b.order)
  return ranked.map((r) => r.row)
}

/** What an empty query lists: the commands run most recently on this
 * device first. Before any has run, the toggles lead, then the rest in the
 * order they were registered (destinations first, as CORE_COMMANDS lists
 * them). */
export function suggestedCommands(ctx: CommandContext, options: MatchOptions & { limit?: number } = {}): CommandRow[] {
  const commands = options.commands ?? (options.registry ?? commandRegistry).all()
  const recency = options.recency ?? readCommandRecency()
  return commands
    .map((command, order) => ({ row: resolveCommand(command, ctx), ranAt: recency.get(command.id) ?? -Infinity, order }))
    .filter((r): r is { row: CommandRow; ranAt: number; order: number } => r.row != null)
    .sort((a, b) => b.ranAt - a.ranAt || Number(b.row.command.state != null) - Number(a.row.command.state != null) || a.order - b.order)
    .slice(0, options.limit ?? SUGGESTED_LIMIT)
    .map((r) => r.row)
}

/** How many commands an empty query lists, and a query's group shows
 * before "all commands". */
export const SUGGESTED_LIMIT = 4

/** What a search surface lists for a query: every command that matches a
 * query with words in it, or with ">" first; the suggestions for an empty
 * one. Recency is read once per query, so a toggle run from the list
 * doesn't move under the cursor; the rows themselves follow the context, so
 * its state does change. */
export function useCommandRows(query: string, ctx: CommandContext): { commandsOnly: boolean; text: string; rows: CommandRow[] } {
  const commands = useRegisteredCommands()
  const { commandsOnly, text } = parseCommandQuery(query)
  const [read, setRead] = useState(() => ({ query, recency: readCommandRecency() }))
  if (read.query !== query) setRead({ query, recency: readCommandRecency() })
  const recency = read.recency
  const rows = commandsOnly || text ? matchCommands(text, ctx, { commands, recency }) : suggestedCommands(ctx, { commands, recency })
  return { commandsOnly, text, rows }
}

/* ---- The commands that need nothing from other features ---------------------------- */

const openPanel = (id: string, item: RailItem, title: string, icon: IconName, extra: Partial<Command> = {}): Command => ({
  id,
  title,
  icon,
  run: (ctx) => ctx.actions.openLeft(item),
  ...extra,
})

export const CORE_COMMANDS: Command[] = [
  {
    id: 'view.map',
    title: 'Go to the map',
    keywords: ['view', 'switch'],
    icon: 'map',
    when: (ctx) => ctx.viewMode !== 'map',
    run: (ctx) => ctx.actions.setViewMode('map'),
  },
  {
    id: 'view.library',
    title: 'Go to the library',
    keywords: ['view', 'switch'],
    icon: 'library',
    when: (ctx) => ctx.viewMode !== 'library',
    run: (ctx) => ctx.actions.setViewMode('library'),
  },
  openPanel('open.collections', 'collections', 'Open Collections', 'list', { keywords: ['playlists', 'favourites'] }),
  openPanel('open.history', 'history', 'Open History', 'history', { keywords: ['plays', 'played', 'sessions'] }),
  openPanel('open.health', 'health', 'Open Library health', 'database'),
  openPanel('open.insights', 'insights', 'Open Insights', 'lightbulb'),
  {
    id: 'open.settings',
    title: 'Open Settings',
    keywords: ['preferences'],
    icon: 'settings',
    shortcut: `${MOD_KEY_LABEL},`,
    run: (ctx) => ctx.actions.openLeft('settings'),
  },
  openPanel('open.account', 'account', 'Open Account', 'person'),
  {
    id: 'library.shuffle',
    title: 'Shuffle library',
    keywords: ['random', 'play'],
    icon: 'arrow-swap',
    run: (ctx) => ctx.actions.shuffleLibrary(),
  },
  {
    // #670: the player's stop button, from the keyboard.
    id: 'playback.stop',
    title: 'Stop',
    keywords: ['playback', 'music', 'clear', 'queue'],
    icon: 'square',
    when: (ctx) => ctx.actions.stop != null,
    run: (ctx) => ctx.actions.stop?.(),
  },
  {
    id: 'map.fit',
    title: 'Fit the map',
    keywords: ['zoom', 'everything'],
    icon: 'eye',
    when: (ctx) => ctx.viewMode === 'map',
    run: (ctx) => ctx.actions.fitMap(),
  },
  {
    id: 'map.options',
    title: 'Map options',
    keywords: ['sliders', 'layout'],
    icon: 'sliders',
    when: (ctx) => ctx.viewMode === 'map',
    run: (ctx) => ctx.actions.openMapOptions(),
  },
  {
    id: 'theme.paper',
    title: 'Switch to paper',
    keywords: ['theme', 'light', 'dark'],
    icon: 'brightness',
    when: (ctx) => ctx.theme !== 'light',
    run: (ctx) => ctx.actions.setTheme('light'),
  },
  {
    id: 'theme.ink',
    title: 'Switch to ink',
    keywords: ['theme', 'light', 'dark'],
    icon: 'moon',
    when: (ctx) => ctx.theme !== 'dark',
    run: (ctx) => ctx.actions.setTheme('dark'),
  },
  {
    id: 'map.lock',
    title: 'Lock layout',
    keywords: ['freeze'],
    icon: 'lock',
    state: (ctx) => (ctx.layoutLocked ? 'on' : 'off'),
    run: (ctx) => ctx.actions.setLayoutLocked(!ctx.layoutLocked),
  },
]

registerCommands(CORE_COMMANDS)
