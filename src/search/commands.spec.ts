// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GraphNode } from '../canvas/useGraphData'
import {
  CORE_COMMANDS,
  commandRegistry,
  commandWords,
  createCommandRegistry,
  matchCommands,
  noteCommandRun,
  parseCommandQuery,
  readCommandRecency,
  registerCommands,
  runCommand,
  suggestedCommands,
  type Command,
  type CommandContext,
} from './commands'

const node = (id: number, type: string, title: string): GraphNode => ({
  id,
  type,
  title,
  subtitle: null,
  canonical_duration_ms: null,
  mbid: null,
  seed_x: null,
  seed_y: null,
  user_x: null,
  user_y: null,
  settled_x: null,
  settled_y: null,
  cover_hash: null,
})

function context(overrides: Partial<CommandContext> = {}): CommandContext {
  return {
    viewMode: 'map',
    playingNode: null,
    selectedNode: null,
    topResult: null,
    theme: 'dark',
    layoutLocked: false,
    actions: {
      setViewMode: vi.fn(),
      openLeft: vi.fn(),
      shuffleLibrary: vi.fn(),
      fitMap: vi.fn(),
      openMapOptions: vi.fn(),
      setTheme: vi.fn(),
      setLayoutLocked: vi.fn(),
    },
    ...overrides,
  }
}

const titles = (rows: { title: string }[]) => rows.map((row) => row.title)

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('registering commands', () => {
  it('lists what was registered, in the order it was first registered', () => {
    const registry = createCommandRegistry()
    registry.register([{ id: 'a', title: 'Alpha', icon: 'map', run: () => undefined }])
    registry.register([{ id: 'b', title: 'Beta', icon: 'map', run: () => undefined }])
    expect(registry.all().map((c) => c.id)).toEqual(['a', 'b'])
  })

  it('replaces a command registered again under its id, in its place', () => {
    const registry = createCommandRegistry()
    registry.register([
      { id: 'a', title: 'Alpha', icon: 'map', run: () => undefined },
      { id: 'b', title: 'Beta', icon: 'map', run: () => undefined },
    ])
    registry.register([{ id: 'a', title: 'Alpha again', icon: 'map', run: () => undefined }])
    expect(registry.all().map((c) => c.title)).toEqual(['Alpha again', 'Beta'])
  })

  it('tells whoever is listening, with a new list each time', () => {
    const registry = createCommandRegistry()
    const listener = vi.fn()
    const unsubscribe = registry.subscribe(listener)
    const before = registry.all()
    registry.register([{ id: 'a', title: 'Alpha', icon: 'map', run: () => undefined }])
    expect(listener).toHaveBeenCalledTimes(1)
    expect(registry.all()).not.toBe(before)
    // The same list until the next register, as useSyncExternalStore needs.
    expect(registry.all()).toBe(registry.all())
    unsubscribe()
    registry.register([{ id: 'b', title: 'Beta', icon: 'map', run: () => undefined }])
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it("lets a feature add a command to the app's registry with one call", () => {
    const run = vi.fn()
    registerCommands([{ id: 'test.follow', title: 'Follow along', icon: 'location', shortcut: 'F', run }])
    const [row] = matchCommands('follow', context())
    expect(row?.title).toBe('Follow along')
    expect(commandRegistry.all().some((c) => c.id === 'open.settings')).toBe(true)
  })
})

describe('matching a query', () => {
  const commands: Command[] = [
    { id: 'map', title: 'Go to the map', keywords: ['view', 'switch'], icon: 'map', run: () => undefined },
    { id: 'shuffle', title: 'Shuffle library', keywords: ['random', 'play'], icon: 'arrow-swap', run: () => undefined },
    { id: 'lock', title: 'Lock layout', keywords: ['freeze'], icon: 'lock', run: () => undefined },
    { id: 'options', title: 'Map options', keywords: ['sliders', 'layout'], icon: 'sliders', run: () => undefined },
  ]
  const match = (text: string, recency = new Map<string, number>()) => titles(matchCommands(text, context(), { commands, recency }))

  it('matches when every word starts a word of the title', () => {
    expect(match('go ma')).toEqual(['Go to the map'])
    expect(match('lib shuf')).toEqual(['Shuffle library'])
    // Inside a word isn't the start of one.
    expect(match('ffle')).toEqual([])
    // Every word has to match, not any.
    expect(match('shuffle map')).toEqual([])
  })

  it('matches by keyword, below every title match', () => {
    expect(match('random')).toEqual(['Shuffle library'])
    // "layout" starts a word of "Lock layout"'s title, and is only a keyword
    // of "Map options".
    expect(match('layout')).toEqual(['Lock layout', 'Map options'])
  })

  it('takes a word from the title and another from a keyword', () => {
    expect(match('map sliders')).toEqual(['Map options'])
  })

  it('puts the one run most recently first among equals', () => {
    expect(match('map')).toEqual(['Go to the map', 'Map options'])
    expect(
      match(
        'map',
        new Map([
          ['options', 2],
          ['map', 1],
        ]),
      ),
    ).toEqual(['Map options', 'Go to the map'])
    // Recency never lifts a keyword match over a title match.
    expect(match('layout', new Map([['options', 5]]))).toEqual(['Lock layout', 'Map options'])
  })

  it('ignores case and accents', () => {
    expect(commandWords('Café  Lock-layout')).toEqual(['cafe', 'lock', 'layout'])
    expect(match('LOCK')).toEqual(['Lock layout'])
  })

  it('matches everything with no words at all', () => {
    expect(match('')).toEqual(['Go to the map', 'Shuffle library', 'Lock layout', 'Map options'])
  })
})

describe('a command in its context', () => {
  it('is hidden while `when` says it does not apply', () => {
    const inLibrary = context({ viewMode: 'library' })
    expect(titles(matchCommands('go to', inLibrary, { commands: CORE_COMMANDS }))).toEqual(['Go to the map'])
    expect(titles(matchCommands('go to', context(), { commands: CORE_COMMANDS }))).toEqual(['Go to the library'])
    // Fitting a map that isn't there does nothing, so it isn't offered.
    expect(titles(matchCommands('fit', inLibrary, { commands: CORE_COMMANDS }))).toEqual([])
  })

  it('takes its title from the context, so it can name the top result', () => {
    const outward: Command = {
      id: 'outward',
      title: (ctx) => `Play outward from ${ctx.topResult?.title}`,
      icon: 'pulse',
      when: (ctx) => ctx.topResult != null,
      run: () => undefined,
    }
    expect(matchCommands('tom', context(), { commands: [outward] })).toEqual([])
    const ctx = context({ topResult: node(7, 'artist', 'Tom Petty') })
    expect(titles(matchCommands('tom', ctx, { commands: [outward] }))).toEqual(['Play outward from Tom Petty'])
  })

  it("says a toggle's state and a detail", () => {
    const [lock] = matchCommands('lock', context({ layoutLocked: true }), { commands: CORE_COMMANDS })
    expect(lock?.state).toBe('on')
    expect(matchCommands('lock', context(), { commands: CORE_COMMANDS })[0]?.state).toBe('off')
    const path: Command = { id: 'path', title: 'Path', icon: 'branch', detail: () => '3 links', run: () => undefined }
    expect(matchCommands('path', context(), { commands: [path] })[0]?.detail).toBe('3 links')
  })

  it('leaves out a command that throws rather than the whole list', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const broken: Command = {
      id: 'broken',
      title: () => {
        throw new Error('no')
      },
      icon: 'map',
      run: () => undefined,
    }
    const fine: Command = { id: 'fine', title: 'Fine', icon: 'map', run: () => undefined }
    expect(titles(matchCommands('', context(), { commands: [broken, fine] }))).toEqual(['Fine'])
  })
})

describe('">" first', () => {
  it('asks for commands alone, all of them when nothing follows', () => {
    expect(parseCommandQuery('>')).toEqual({ commandsOnly: true, text: '' })
    expect(parseCommandQuery('  > lock ')).toEqual({ commandsOnly: true, text: 'lock' })
    expect(parseCommandQuery('>lock')).toEqual({ commandsOnly: true, text: 'lock' })
  })

  it('is only a ">" at the start', () => {
    expect(parseCommandQuery('a > b')).toEqual({ commandsOnly: false, text: 'a > b' })
    expect(parseCommandQuery(' tom ')).toEqual({ commandsOnly: false, text: 'tom' })
  })

  it('lists every command that applies for an empty ">"', () => {
    const applying = CORE_COMMANDS.filter((c) => !c.when || c.when(context()))
    expect(matchCommands(parseCommandQuery('>').text, context(), { commands: CORE_COMMANDS })).toHaveLength(applying.length)
  })
})

describe('running a command', () => {
  it('runs it in its context and remembers it ran on this device', () => {
    const ctx = context()
    const settings = CORE_COMMANDS.find((c) => c.id === 'open.settings')!
    expect(runCommand(settings, ctx)).toBe('closes')
    expect(ctx.actions.openLeft).toHaveBeenCalledWith('settings')
    expect(readCommandRecency().has('open.settings')).toBe(true)
  })

  it('leaves the list open for a toggle, which flips', () => {
    const ctx = context({ layoutLocked: true })
    const lock = CORE_COMMANDS.find((c) => c.id === 'map.lock')!
    expect(runCommand(lock, ctx)).toBe('stays')
    expect(ctx.actions.setLayoutLocked).toHaveBeenCalledWith(false)
  })

  it.each([
    ['view.library', 'setViewMode', 'library'],
    ['open.collections', 'openLeft', 'collections'],
    ['open.history', 'openLeft', 'history'],
    ['open.health', 'openLeft', 'health'],
    ['open.insights', 'openLeft', 'insights'],
    ['open.account', 'openLeft', 'account'],
    ['library.shuffle', 'shuffleLibrary', undefined],
    ['map.fit', 'fitMap', undefined],
    ['map.options', 'openMapOptions', undefined],
    ['theme.paper', 'setTheme', 'light'],
  ] as const)('%s calls %s', (id, action, argument) => {
    const ctx = context()
    runCommand(
      CORE_COMMANDS.find((c) => c.id === id)!,
      ctx,
    )
    if (argument === undefined) expect(ctx.actions[action]).toHaveBeenCalledWith()
    else expect(ctx.actions[action]).toHaveBeenCalledWith(argument)
  })

  // #670: the player's stop button from the palette, only while it has
  // something loaded (App.tsx hands the action over only then).
  it('stops playback, while something is loaded', () => {
    expect(titles(matchCommands('stop', context(), { commands: CORE_COMMANDS }))).toEqual([])
    const stop = vi.fn()
    const ctx = context()
    ctx.actions.stop = stop
    const [row] = matchCommands('stop', ctx, { commands: CORE_COMMANDS })
    expect(row?.title).toBe('Stop')
    expect(row?.command.icon).toBe('square')
    expect(titles(matchCommands('clear queue', ctx, { commands: CORE_COMMANDS }))).toEqual(['Stop'])
    expect(runCommand(row!.command, ctx)).toBe('closes')
    expect(stop).toHaveBeenCalledWith()
  })

  it('switches back to ink from paper', () => {
    const ctx = context({ theme: 'light' })
    const [ink] = matchCommands('ink', ctx, { commands: CORE_COMMANDS })
    expect(ink?.title).toBe('Switch to ink')
    runCommand(ink!.command, ctx)
    expect(ctx.actions.setTheme).toHaveBeenCalledWith('dark')
  })

  it('keeps no more than fifty, the newest', () => {
    for (let i = 0; i < 60; i++) noteCommandRun(`c${i}`, i)
    const recency = readCommandRecency()
    expect(recency.size).toBe(50)
    expect(recency.has('c59')).toBe(true)
    expect(recency.has('c9')).toBe(false)
  })

  it('reads a damaged store as nothing run', () => {
    localStorage.setItem('legato:recent-commands', 'not json')
    expect(readCommandRecency().size).toBe(0)
    localStorage.setItem('legato:recent-commands', '["a"]')
    expect(readCommandRecency().size).toBe(0)
  })
})

describe('an empty query', () => {
  it('suggests four, the toggles first until something has run', () => {
    const rows = suggestedCommands(context(), { commands: CORE_COMMANDS, recency: new Map() })
    expect(titles(rows)).toEqual(['Lock layout', 'Go to the library', 'Open Collections', 'Open History'])
  })

  it('suggests what ran most recently first', () => {
    const recency = new Map([
      ['open.insights', 3],
      ['library.shuffle', 2],
    ])
    expect(titles(suggestedCommands(context(), { commands: CORE_COMMANDS, recency }))).toEqual([
      'Open Insights',
      'Shuffle library',
      'Lock layout',
      'Go to the library',
    ])
  })
})
