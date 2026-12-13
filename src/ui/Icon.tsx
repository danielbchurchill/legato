import add from '../assets/icons/add.svg?raw'
import arrowLeft from '../assets/icons/arrow-left.svg?raw'
import arrowSwap from '../assets/icons/arrow-swap.svg?raw'
import branch from '../assets/icons/branch.svg?raw'
import brightness from '../assets/icons/brightness.svg?raw'
import cancel from '../assets/icons/cancel.svg?raw'
import checkmark from '../assets/icons/checkmark.svg?raw'
import chevronDown from '../assets/icons/chevron-down.svg?raw'
import chevronLeft from '../assets/icons/chevron-left.svg?raw'
import chevronRight from '../assets/icons/chevron-right.svg?raw'
import chevronUp from '../assets/icons/chevron-up.svg?raw'
import cloud from '../assets/icons/cloud.svg?raw'
import computer from '../assets/icons/computer.svg?raw'
import copy from '../assets/icons/copy.svg?raw'
import database from '../assets/icons/database.svg?raw'
import deleteGlyph from '../assets/icons/delete.svg?raw'
import directions from '../assets/icons/directions.svg?raw'
import eye from '../assets/icons/eye.svg?raw'
import fastForward from '../assets/icons/fast-forward.svg?raw'
import filter from '../assets/icons/filter.svg?raw'
import globe from '../assets/icons/globe.svg?raw'
import heart from '../assets/icons/heart.svg?raw'
import history from '../assets/icons/history.svg?raw'
import home from '../assets/icons/home.svg?raw'
import info from '../assets/icons/info.svg?raw'
import library from '../assets/icons/library.svg?raw'
import lightbulb from '../assets/icons/lightbulb.svg?raw'
import list from '../assets/icons/list.svg?raw'
import location from '../assets/icons/location.svg?raw'
import lock from '../assets/icons/lock.svg?raw'
import map from '../assets/icons/map.svg?raw'
import moon from '../assets/icons/moon.svg?raw'
import more from '../assets/icons/more.svg?raw'
import panelLeftCollapse from '../assets/icons/panel-left-collapse.svg?raw'
import panelRightContract from '../assets/icons/panel-right-contract.svg?raw'
import pause from '../assets/icons/pause.svg?raw'
import pencil from '../assets/icons/pencil.svg?raw'
import person from '../assets/icons/person.svg?raw'
import pin from '../assets/icons/pin.svg?raw'
import play from '../assets/icons/play.svg?raw'
import pulse from '../assets/icons/pulse.svg?raw'
import repeat from '../assets/icons/repeat.svg?raw'
import reverse from '../assets/icons/reverse.svg?raw'
import search from '../assets/icons/search.svg?raw'
import settings from '../assets/icons/settings.svg?raw'
import sliders from '../assets/icons/sliders.svg?raw'
import spinner from '../assets/icons/spinner.svg?raw'
import square from '../assets/icons/square.svg?raw'
import squareDrag from '../assets/icons/square-drag.svg?raw'
import subtract from '../assets/icons/subtract.svg?raw'
import tag from '../assets/icons/tag.svg?raw'
import target from '../assets/icons/target.svg?raw'
import volume from '../assets/icons/volume.svg?raw'
import volumeMute from '../assets/icons/volume-mute.svg?raw'

/* Icons are proicons (github.com/ProCode-Software/proicons), vendored as real
 * SVG rather than redrawn. Every glyph is a 24x24 currentColor stroke at 1.5
 * with round caps, so they inherit text color and size from their box.
 *
 * `settings` is proicons' gear, the rail's Settings. `sliders` is the map
 * toolbar's map options. Both used `sliders` until #285, so two different
 * destinations looked like one. The gear was vendored once before, for
 * CollectionPanel's old settings button (the SettingsView modal), and went
 * with that button.
 *
 * `arrow-minimize` and `spacebar` (the minimize/maximize glyphs) went the
 * same way once the window went back to native OS decorations
 * (tauri.conf.json's `decorations: true`) and WindowControls.tsx, their one
 * caller, was removed.
 *
 * `list` (proicons "Bullet List") is Collections: its rail item and the
 * places a playlist shows up. `library` (proicons "Library", books on a
 * shelf) is the map/library switch's library tab, and `info` is the
 * player's queue toggle, which opens Now Playing on the track's details and
 * up next. All three used `list` until #289.
 *
 * `chevron-up` pairs with the existing `chevron-down` for the up-next/
 * playlist-track reorder buttons — real vendored SVGs rather than one glyph
 * CSS-rotated, matching how every other pair here (play/pause) gets its own
 * file. `add` (a plain plus) is the "add to playlist" affordance.
 *
 * `fast-forward`/`reverse` are proicons' actual double-chevron transport
 * glyphs (⏩/⏪) — used for TransportDock's next/previous track buttons.
 * proicons has no shuffle/random glyph anywhere in its set (checked the full
 * 544-icon list); `arrow-swap` — its closest available crossing-arrows
 * glyph — stands in for the shuffle toggle until a purpose-built one turns
 * up. Flagged, not a clean match.
 *
 * `eye` is proicons' actual "Eye" glyph — the selected-node card's "open
 * full details" button (NodeCard.tsx) used `pencil` for this, which reads
 * as edit rather than view; the click only opens the read-only Inspector
 * Panel, never an edit form (that's MetadataFields.tsx's `onEdit`, a
 * genuinely separate action that keeps `pencil`).
 *
 * `repeat` is proicons' "Arrow Sync" glyph (two arced arrows forming a
 * loop) — same situation as `arrow-swap` above: proicons has no dedicated
 * repeat/loop glyph in its 544-icon set either (checked the manifest), so
 * this is the closest available stand-in, flagged rather than a clean
 * match. TransportDock distinguishes repeat-one from repeat-all with a
 * small "1" badge over the glyph rather than a second vendored icon,
 * since proicons has nothing closer for that state either.
 *
 * `checkmark`, `subtract`, `spinner` and `volume-mute` arrived with the
 * gpui-kit controls port (DESIGN.md "Controls"): the checkbox's checked and
 * indeterminate marks, Select's selected-option mark, NumberInput's
 * decrement (its increment reuses `add`), the Spinner's quarter-open arc
 * (proicons' own "Spinner" glyph, rotated by Spinner.tsx, never redrawn),
 * and the transport's muted-volume state.
 *
 * `computer`, `home`, `cloud` and `globe` are the rail's connection
 * indicator (#118), one per path: this computer, the home network, through
 * legato.fm, and a custom address. `globe` is also away from home (#495).
 *
 * `arrow-left` is Android's back, in the top app bar of a pushed page on
 * the phone (#389). iOS's back is the chevron, as each platform draws it.
 *
 * `filter` (proicons "Filter", three narrowing lines) is the phone
 * library's sort line (#389), the glyph Legato Mobile v2 draws there.
 *
 * `more` (proicons "More", three dots) and `target` (proicons "Target")
 * arrived with the phone's node detail (#389): its "more" menu, and the
 * "centre on map" pill over the map. Both are drawn with filled dots, so
 * they're whole as they are, and not FILLABLE.
 *
 * `lightbulb` (proicons "Lightbulb") is Insights (#468): its rail item, under
 * Library health, and its row in the phone's Settings.
 *
 * `copy` (proicons "Copy", two stacked sheets) copies a MusicBrainz ID from
 * the details panel's metadata tab (#589).
 *
 * `delete` (proicons "Delete", a bin) deletes a track or an album from its
 * details, into the trash (#593).
 *
 * Legato v4 (#633) adds eleven, taken from the proicons 4.13.7 package's
 * own `dist/esm/icons/<Name>Icon.js` rather than redrawn: `history`
 * (History: the rail's History and the listening trail), `location`
 * (Location: follow along), `directions` (Directions: the queue as a route),
 * `pulse` (Pulse: play outward), `branch` (Branch: the path between two),
 * `square-drag` (SquareDrag: select several), `pin` (Pin: a node you
 * placed), `chevron-left` and `chevron-right` (ChevronLeft, ChevronRight:
 * back and forward, siblings, breadcrumb separators), `panel-right-contract`
 * (PanelRightContract: close the details panel) and `person` (Person:
 * people, where a glyph has to say it). New code uses the real chevrons;
 * the places that rotate `chevron-down` today keep doing so.
 *
 * Commands in search (#641) add three more from the same package: `lock`
 * (Lock: map options' "lock layout"), `moon` (Moon: switch to ink) and
 * `brightness` (Brightness, a sun: switch to paper). Lock's keyhole is a
 * filled dot, as the package draws it.
 *
 * `square` (Square, from the same package) is stop (#670): the player's
 * stop button and the palette's "Stop". proicons has no stop glyph of its
 * own (its Pause is tagged "stop"; Record Stop is a square in a circle,
 * which reads as recording), and a square is what every player draws. It's
 * drawn outlined, as the package has it, like next and repeat beside it. */
const GLYPHS = {
  add,
  'arrow-left': arrowLeft,
  'arrow-swap': arrowSwap,
  branch,
  brightness,
  cancel,
  checkmark,
  'chevron-down': chevronDown,
  'chevron-left': chevronLeft,
  'chevron-right': chevronRight,
  'chevron-up': chevronUp,
  cloud,
  computer,
  copy,
  database,
  delete: deleteGlyph,
  directions,
  eye,
  'fast-forward': fastForward,
  filter,
  globe,
  heart,
  history,
  home,
  info,
  library,
  lightbulb,
  list,
  location,
  lock,
  map,
  moon,
  more,
  'panel-left-collapse': panelLeftCollapse,
  'panel-right-contract': panelRightContract,
  pause,
  pencil,
  person,
  pin,
  play,
  pulse,
  repeat,
  reverse,
  search,
  settings,
  sliders,
  spinner,
  square,
  'square-drag': squareDrag,
  subtract,
  tag,
  target,
  volume,
  'volume-mute': volumeMute,
} as const

export type IconName = keyof typeof GLYPHS

/* Glyphs whose outline is a closed shape, so filling it draws a solid version
 * of the same glyph. Filling an open path (arrow-swap's arrows, add's cross)
 * would flood the space between strokes instead, so `filled` is a no-op for
 * everything else and callers can pass it without checking. */
const FILLABLE = new Set<IconName>(['play', 'pause', 'heart'])

type IconProps = {
  name: IconName
  /** Rendered box in px. The source SVGs are sized in em, so this drives
   * both. A CSS length string (e.g. a `var(--some-token)` scaling with the
   * viewport) works too — React writes a string style value verbatim — for
   * icons that need to track a token rather than a fixed number. */
  size?: number | string
  className?: string
  /** Omit for icons that sit inside an already-labelled control. */
  title?: string
  /** Renders the glyph as a solid `currentColor` fill instead of an outline
   * stroke — the "on" state for a toggle like the favourites heart.
   * proicons has no filled counterpart for any glyph in its 544-icon set
   * (checked, same as the arrow-swap note above), so this swaps the vendored
   * path's own `fill="none"` at render time rather than hand-drawing a
   * second one, which DESIGN.md's Iconography section rules out. */
  filled?: boolean
}

export function Icon({ name, size = 24, className, title, filled }: IconProps) {
  const markup = filled && FILLABLE.has(name) ? GLYPHS[name].replaceAll('fill="none"', 'fill="currentColor"') : GLYPHS[name]
  return (
    <span
      className={className}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      aria-label={title}
      style={{
        fontSize: size,
        width: size,
        height: size,
        display: 'inline-flex',
        flex: 'none',
      }}
      // The markup is a build-time constant from our own assets directory,
      // never user input.
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  )
}
