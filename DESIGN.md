# Legato — Design System

**This file is ground truth for how Legato looks and why.** [AGENTS.md](AGENTS.md) owns how to work in this repo. This file owns the visual language, and `src/styles/tokens.css` is its machine-readable half — when the two disagree, this file explains the intent and the token file wins on values.

Source of truth for the design itself: Figma file `NSaK1N64NwcKzlKpqaYs49`. The original **Desktop - 1** frame (1440 × 1024) is still ground truth for anything not called out below. **Design v2** (canvas "version 2", frames **Search**, **Music Map**, **Panel Collapse**) is a new direction, still WIP as of 2026-08-27 — sections below marked *v2* reflect decisions confirmed against it so far. A full survey of the "version 2" canvas on 2026-08-30 confirmed those three frames are the entirety of it — there is no fourth v2 frame waiting to be found, and every rail icon and shell measurement in it has now been checked. What's still open: the transport dock's v2 redesign, and the Search panel's populated-query state — both flagged where they're discussed below, not resolved.

The library view is the exception. Its frame was designed in Claude Design rather than Figma (issue #263), and it arrived as part of the "Legato v2" handoff described just below, which is now ground truth for it. "The library", in that section, is where it's written down.

Every value below was measured from the relevant frame and then cross-checked against the exported render by sampling pixels, where a render exists to sample. v2 values are measured from Figma's own dev-mode output instead — no exported render to verify against yet, so treat those as provisional until one exists. Where a value disagreed with its render, the note says so.

**Legato v2 supersedes much of what follows.** The Claude Design handoff "Legato v2" (October 2026; the brief lives in legato-plans/design/) redesigned every surface, and the app now follows it. Where the sections below disagree with "Legato v2" directly under this paragraph, v2 wins; the older sections stay for the reasoning that still holds (glass over a live graph, hairlines with alpha, reduced motion, the progress exceptions) and as a record of how the app got here.

**Legato v4 supersedes v2 where they disagree.** The Claude Design handoff "Legato v4" (December 2026, design/v4/) changes how the panels, the map and the phone relate; v2's tokens, type, glass and motion stand.

---

## Legato v4

The idea is still the one at the top of this file: the graph runs edge to edge and everything floats over it in glass. v2 gave the app a hierarchy. v4 is about how its parts relate: one panel for whatever you're looking at, a map that knows what you're listening to, and a phone that is the same app rather than a map with a drawer. No colour, type, radius or motion token changes.

### Tokens

Layout only, beside the shell's other measurements in `src/styles/tokens.css`:

- `--left-panel-min` 280, `--left-panel-max` 480; `--left-panel-width` (320) is now the default, not the width.
- `--right-panel-min` 320, `--right-panel-max` 560; `--right-panel-width` (360) likewise.
- `--stage-min` 420: the least free space a drag may leave between the panels.
- `--details-wide` 440: from here the details panel takes its wide layout.
- `--grip-width` 12, `--minimap-width` 176, `--minimap-height` 124, `--dock-radius` 26.

### Icons

Eleven more proicons glyphs, vendored like the rest: `history` (History, the listening trail), `location` (follow along), `directions` (the queue as a route), `pulse` (play outward), `branch` (path between two), `square-drag` (select several), `pin` (a node you placed), `chevron-left` and `chevron-right` (back and forward, siblings, breadcrumb separators), `panel-right-contract` (close the details panel), `person` (people, where a glyph has to say it). New code uses the real chevrons rather than rotating `chevron-down`.

### Panels

Both side panels resize by their inner edge.

| Panel | Narrowest | Default | Widest |
|---|---|---|---|
| Left | 280 | 320 | 480 |
| Details | 320 | 360 | 560 |

- **The grip** is a 12px strip centred on the 8px gap beside a panel's inner edge, the panel's full height. At rest it draws nothing. Under the pointer a 3 × 44px `ink-2` pill fades in over `--motion-fast` and the cursor is `col-resize`. While dragging the pill is accent and 3 × 64, and the width reads out in mono 12 on `--color-solid` with a hairline and `--shadow-sm`, 12px to the stage side of the panel's edge and 60px above the middle, in whole pixels with no unit. Focused from the keyboard the pill is ink inside the focus ring. It's drawn over its panel and the stage but under the player, which in a browser too narrow for the transport floats over the panels' edges (#293) and keeps its buttons.
- **It is a separator,** named "Resize the left panel" or "Resize the details panel", with its width as its value and the narrowest and widest a drag can reach now as its limits. Left and Right move the edge 16px that way (Shift, 64), so Right widens the left panel and narrows the details panel. Home and End go to the limits; Enter and a double-click reset it to its default.
- **A drag can't leave the stage under 420px.** The widest a drag reaches is the panel's max, or the window less the other side as it's drawn, the panel's own inset, rail and gap, and 420, whichever is less, but never less than its default. So at 1100px with both panels open each grip can narrow its panel and take it back to its default, and nothing wider.
- **Narrowing the window never changes a stored width.** A panel that no longer fits draws at the widest width that does, never under its default (or under its stored width, where that's narrower), and returns when there's room. Of two widened panels, the wider gives back everything over its default before the other gives anything; a tie gives way on the left, so the details panel keeps its wide layout. At 1100px with both panels open, both are at their defaults, as before v4.
- **A drag or a key on one panel stores the other at the width it's drawn at,** when the other is open and a narrow window is holding it under its stored width. Otherwise the room the drag frees would let the other grow back while the drag went on, and the panel being dragged couldn't be dragged back. What's seen is what's stored, and nothing jumps on release. A window resize alone never does this.
- **The capsule, the player and the palette recentre with the pointer,** never eased, and give way by the stages they always had. The map's camera holds still through the drag (the node card stays inside the free space, over its node if it must). Once the drag lets go, or a key or a reset lands, it flies once, as a selection does, if the selected node or the card that opens to its right is under a panel. A node off the screen isn't chased: that was the person's own pan.
- **Widths are the device's,** kept in `localStorage` as `legato.panelWidths` beside the theme, read clamped to the limits and with anything unreadable taken as the default. The defaults are stored as nothing, so someone who never drags has no key. Another tab's change arrives as it's made. Settings ends with a "panels" group: each panel's stored width in mono and a "Reset widths" link, which does nothing at the defaults.
- **From 440px the details panel is wide:** a 120px cover, 20/30 lyrics and a plays column in tracklists (#635 draws it; the layout says when, as `wide`).

`src/shell/layout.ts` still does the arithmetic once; it takes the drawn widths where it took two constants, and hands them on as `leftPanelWidth`, `rightPanelWidth` and `wide`. `src/shell/panelWidths.ts` keeps what's stored, and `src/shell/PanelGrip.tsx` is the grip.

### One details panel

The right panel is **Details**: one node, whichever one. v2 had it show either now playing or a node's details, so selecting anything hid what was playing, and the same track looked different depending on how you reached it. As built (#635), in `src/panels/details/`: `useDetailsPanel.ts` holds what's open and on what, `useDetailsHistory.ts` its history, `DetailsPanel.tsx` draws it.

- **The panel has a focus:** the playing track, or a node. On the playing track it follows playback, keeping its tab as the track changes. On a node it's pinned there while the music moves on. With the focus on the playing track and nothing playing (the player itself gone, not a moment between tracks), there's nothing to show and it closes.
- **The player's cover, title and `info` button** open it on the playing track, close it from there, and switch to the playing track from a node. `info` is lit while the panel is on the playing track; the cover is "Show the playing track's details". There's no queue button: up next is the playing track's first tab.
- **Selecting a node with it open shows that node.** With it closed, the node card opens as before, and its "details" opens the panel. While the panel is open the map draws no card at all, since a selection shows in the panel. Clearing the selection leaves a pinned panel where it is.
- **A link inside the panel** (a crumb, the byline, a track in a list, an album, a person) moves the panel there and joins its history. It doesn't move the map: "Show on the map" (`target`, at the right of the actions) selects the node and flies to it, as a search result does.
- **The playing chip** is the way back: a 26px pill in the header with a hairline, the equaliser and "playing", shown only while the panel shows something else and something is playing. It's a visit like any other, so back returns to the node it left.
- **Escape** closes the panel, then clears the selection, then closes the left panel, as before.

**The header** is the same for every node with art, to the pixel:

1. A 32px row: back and forward (28px ghost buttons, 40% when there's nowhere to go), then the node's ancestry as crumbs (an album's artist; a track's artist and album, separated by a 12px `chevron-right` in `ink-3`), then the playing chip and close (`panel-right-contract`, its tooltip saying Esc). The node's own name isn't a crumb; the header says it. Only the nearest parent truncates. An album has no edge to its artist, so its crumb and byline find the artist's node by the name the map's graph gives the album.
2. The hero, 8px down: a 96px cover at `--radius-art` (round for an artist; no slot for a person), and beside it, centred on it, a 24px kind line ("album · 1965", "track 9 of 9 · 1965", or the equaliser and "playing · track 2 of 9"), the title in `text-title` on up to two lines, and the byline in `text-secondary` `ink-2`, each name a link, the album giving way first. A track's kind line ends in a stepper, two 24px ghost buttons, to the previous and next track on its album; it keeps the tab.
3. A 32px action row, 12px down. A node that isn't playing leads with a primary "play"; a track adds a secondary "play next", an album or an artist a secondary "shuffle". The playing track leads with a 32px accent play circle that pauses. Then favourite, add to playlist (a track or an album), more, and "Show on the map" at the far right. More is the shared row menu (`MusicMenu`), so anything another brief adds there shows here, then "edit tags" (it opens the details tab's editor) and "change cover"; delete is in it for the owner. An artist's more is "edit tags" alone; a person's is "play next" and "add to queue", for everything they worked on (People, below).
4. Underline tabs, 12px down. A new visit opens on the node's first tab.

| Node | Tabs |
|---|---|
| The playing track | up next · lyrics · credits · details |
| Another track | lyrics · credits · details |
| An album | tracks · credits · details |
| An artist | albums · tracks · credits · details |
| A person | tracks · works with · details, under a header of its own (People, below) |
| An artist credited on someone else's record | albums · tracks · works with · credits · details |

"overview" and "metadata" are retired on the desktop: their stats and the tag editor are **details**, and the people in the connection chips are **credits**. The phone's details page draws the same tabs (#644), so both read `DetailsTab` (`src/shell/panels.ts`).

- **up next:** a 36px line, "playing from Highway 61 Revisited" (or "replaying tonight" for a session from History, `sourceLine`) with the count and the length in mono and "clear" at the right, then 44px rows: the position in a plain `wash-2` badge, a 32px cover, the title over the artist, the length. Reorder, remove and shuffle library work as before.
- **lyrics:** the hover-only scrollbar and the end fades (Lyrics, below), 17/26 lines 10px apart, 20/30 in the wide panel. Sung lines are `ink-2`, the sung one ink 500, the rest `ink-3`. Another track's lyrics don't follow anything: every line is ink, to read. The phone's are the same, at 20/30 (#644).
- **tracks:** a 36px line with the mono summary ("9 tracks · 51:33 · FLAC", the format read from the first track's file), then 42px rows: the number, or the equaliser on the playing track, the title, the length. The playing row is on `wash-2` with its title in the accent. A row's title is a link to the track; its number plays the list from there (a play glyph under the pointer or the focus), as a double click does. Hover swaps the length for add and more, and a right-click or Shift+F10 opens the row's menu. An artist's albums are 48px rows with a 36px cover; their tracks are a list like an album's.
- **credits:** role groups under lowercase labels, 48px rows 8px in: the name over the role, the count in mono `ink-3`, a 28px picture only when there is one. Then the connections you made.
- **details:** three stat tiles (18/24 500 over `text-small`), then rows with an 84px label column in `text-secondary` `ink-2` and the value in mono, truncated: a track's format, the tags the header doesn't already say (an empty optional one isn't listed), the MusicBrainz ID with its copy button, and the file. Then a track's three most recent plays, once the server counts them, with "all history" beside them opening History in the left panel, then "edit tags" (secondary, `pencil`), which turns the rows into the editor and its review as the metadata tab did, and an album's "change cover". Matching an album by hand (#594) and splitting an artist's line (#595) follow, then what's written about it.

The panel takes the shown node's cover colour at 22% down its top 260px. A node without art takes none. The header holds still and the tab's body scrolls under it.

**From 440px the panel is wide:** a 120px cover, 20/30 lyrics, and a plays column before the length in tracklists. It takes `wide` from the shell layout, which sets it from the width the panel is drawn at (Panels, above).

### A track and its album

Moving between a track and its album used to replace the whole panel. Now it's one place.

- **The cover doesn't move.** A track's cover is asked for by its album's node, the same URL, so between an album and its tracks it's the same image element in the same slot: it doesn't re-render, move or flash.
- **Nothing is torn down to go somewhere.** Until the next node has everything its header shows (its summary, credits, a record's tracklist, a track's album), the last one stays up, whole. A node seen this session draws at once from what was last drawn of it and catches up quietly.
- **Words change in place,** fading in over `--motion-fast` (the hero's lines, the crumbs, and the tab's body), through the Web Animations API so no keyframes are added. Nothing slides. The tabs keep their row; the underline travels on its spring.
- **The breadcrumb gains a crumb** going in and loses it coming out.
- **Back and forward** walk the panel's own history, up to 50 visits, and restore each visit's tab and scroll. Back from a track lands on the album's tracklist where you left it. The history lasts the session, through closing and opening the panel; deleting a node takes its visits out.
- Under reduced motion, the system's or the app's own, everything swaps at once.

One thing moves per interaction, and here it's the words.

### Lyrics

The lyrics scroller shows no scrollbar unless the pointer is over the lyrics. `ScrollArea` takes `reveal="hover"` for this: a scroll alone never shows the thumb, which matters because synced lyrics scroll all the time and v2's bar never went away. The thumb shows while a mouse or pen is over the lyrics, while it's being dragged, and while the scroller has keyboard focus (`:focus-visible`), and fades on `--motion-base` as before; its size and place don't change. The scroller isn't made focusable for this: the app's press dim on anything with a `tabindex` would dim the lyrics under every click. Lines fade in over the top 28px and out over the bottom 56px (`LYRICS_FADE` in `src/panels/details/LyricsTab.tsx`, a mask on the element that scrolls, so the thumb beside it isn't faded). The followed line still sits a third of the way down. On a touch screen the bar never shows, and the phone layout's lyrics, a native scroller, have no bar at all, with the same fade.

### People

A person lists the tracks they worked on. Before v4 the desktop panel had no such list for a producer, an engineer or a player, and the phone listed bare titles read from the person's own lines. As built (#637): `GET /nodes/:id/works` (`server/src/nodeWorks.ts`) serves it, and `src/panels/details/PersonTracks.tsx`, `PersonWorks.tsx` and `PersonDetails.tsx` draw it, with the words in `personWorksData.ts`.

- **What counts.** Every track the person is credited on, by any of the nine roles (`CREDIT_ROLE_EDGES`), and only tracks with a file on disk: a file marked missing doesn't count, since playing it would fail. Albums are ordered by how many of their tracks the person is on, then by year, newest first; tracks are in disc and track order. Tracks on no album come last, under "not on an album", by title. Nothing is stored: it reads the lines that exist.
- **The words** are the nouns in the Words table, the ones the library's people list and search's people rows already use: producer, engineer, mixer, mastering engineer, player, arranger, conductor, remixer, DJ mixer, in that order on a track, and most tracks first in the kind line and the chips. The handoff asked for `nodeCredits.ts`'s words, but they predate #592: they name three of the nine roles and say "performer" and "mixing" where both boards say "player". A player's parts, where MusicBrainz names them, stand in for "player" on a row: "producer · guitar, bass, keys".
- **The header** has no image slot: the 24px kind line ("person · producer · player"), the name in `text-display`, and 4px under it a mono line of totals ("22 tracks · 2 albums · 2 artists", leaving out a count of none after the tracks). No art, no colour wash. A person with a picture of their own has W02's header instead, with a round 96px photo, and the totals where the byline goes. The route says whether there's a picture (`hasImage`), so a person without one never asks. Actions: "play" and "shuffle" (everything listed, album by album), the heart, more ("play next" and "add to queue", for all of it, then "release placement" while they're placed on the map), and "Show on the map". There's no add to playlist, as the brief asks, though the board draws one. The breadcrumb has back and forward and no crumbs.
- **tracks:** role chips first, "all" with the total, then one per role with its count, 6px apart, 12px down; with one role there are none. A chip narrows the groups and their counts to that role. Then one group per album: 14px above and 6px below its head, a 36px cover, the title as a link in 14/500 over "Mara Quill · 1989" in `text-small` `ink-2`, and "all 12" at the right while it shows fewer than it has. A group shows five tracks until then. Rows are 46px: the number, the title (a link to the track) over what they did, and the length in mono. The number plays everything listed under the chip that's on, from that track, as a double click does. Hover swaps the length for add and more, and a right-click or Shift+F10 opens the track's own menu.
- **works with:** the twelve artists and people they share the most tracks with, most first, as 48px rows: the name over how they're connected, the shared tracks in mono `ink-3`, and a 28px picture at the end only when the route says there is one. "artist · on Northern Fever" names the album most of the shared tracks are on; "band · a member" is a band they're in (`member_of`); anyone else is their roles, then "alongside". A row opens that node.
- **details:** three tiles (tracks, albums, artists), then roles, "credited" (the years their albums span, "1988 to 1989"), and "matched" (where the credits came from, "MusicBrainz · by name": tags and MusicBrainz both find a person by name). There's no "edit tags": the server renames an artist on every file that credits them, but nothing renames a credited person yet.
- **An artist** keeps the artist panel, header and tabs. Once `/works` finds them credited on another artist's record, the tracks tab is the person's, by album with roles and chips, their own records under "artist" and anything they're featured on under "featured", and "works with" comes after it: albums · tracks · works with · credits · details. Giving any artist who's credited elsewhere a person's whole panel would turn Bob Dylan's albums into a list because he played harmonica on someone else's record. The panel waits for `/works` before it draws a person or an artist, as it waits for a record's tracklist, so the tabs never change once it's up.
- **A server from before `/works`** gives a person the tabs and the flat list they had, with "person" for a kind line.
- **The phone** mounts the same three components with `sheet`: 32px chips, 44px covers, 16px titles in 52px rows; a tap on a row plays it, and a hold opens its menu through the list's `holdRef`. The phone's person page (W11) puts them under its own header.

### People without images

Nobody gets an empty circle, and nobody gets a circle filled with the credit colour standing in for a face. In any list of people the **name leads the row**, so names line up whether or not there's a photo, and a photo, when there is one, is a 28px circle at the row's end. This holds in credits, search and both library layouts.

As built (#633): the details panel's credits (on the desktop and in the phone's sheet), the palette's people, the phone's people list and the phone's search results. Nothing yet says whether someone has a picture, so `CoverArt absent="none"` asks for it and draws the circle only once it has loaded, and nothing at all for a 404; a list's loading rows draw no circle either. As on the board, the picture follows the count with no slot kept for it, so a count moves left when a picture arrives. A person who is search's top result keeps the picture where the top result always had it, or none. The phone's header for a person has no image slot. Artists keep their round covers, which borrow an album's when there's no photo.

### Lines keep clear

> A line never passes through a dot or a label of another cluster, or of a person it doesn't connect to.

A line's own cluster is exempt: the fan of lines through its own dots is the cluster's shape. Everything else is kept 6px clear of a dot's edge and 4px clear of a label's box. Three steps enforce it, each handling what the one before left:

1. **The layout moves nodes off lines.** A clearance force in the simulation (`src/canvas/edgeClearance.ts`, after collide) pushes an unrelated node straight away from a line it sits within its radius plus 6 of, and the line's two ends the other way by a quarter as much each, scaled by alpha like the link and repel forces. The 6 is in layout units, the convention collide already uses (a node's size is its radius at the zoom where the two match); step 2 holds the rule in real pixels at the zoom the map is drawn. The 6px on screen the handoff asked for would be about 66 layout units at a large library's overview, and pushing that far made crossings twice as many there. **A node within reach of more than two unrelated lines is left where it is**, and doesn't push their ends (`CROWD_LIMIT`, a decision made on a real library, #638): it can't clear them all, so on a dense map pushing it only moves it onto other lines, and the ends it moves sweep into more dots. Without the limit, the force added a fifth more lines through unrelated dots at that library's overview and nearly a third more closer in, before any bend; with it, the layout there is about as it is with the switch off, and a sparse map keeps nearly all of what the force clears. A uniform grid means a line only looks at the dots in the cells it crosses, and a line shorter than its cluster's radius isn't looked at. It obeys the layout's promises: a saved layout that needs no physics runs none of it, a small scan moves only what it touched, and Lock layout freezes it.
2. **A line still blocked bends** (`src/canvas/edgeRouting.ts`). One quadratic curve around what's in its way, drawn by `@sigma/edge-curve`, on the side needing the smaller bow, capped at 30% of the line's length; a line that would need more stays straight. Colour, width and alpha don't change. It's routed once per settle, when a drag ends, when what's shown changes, and when the camera comes to rest at a zoom more than 1.5× from the last routing's (or outside the stretch it routed, a screen beyond the view each way), never per frame. A map that opens on its saved layout routes once it's drawn.
3. **Labels step aside** (`src/canvas/labelDensity.ts`). A label tries its own side (the right, or the left where the right would run under a panel), the other side, above and below its dot, and takes the first place clear of other labels and of unrelated lines. One with no place clear of lines takes the first place clear of labels, where it went before v4, so a line can move a label but never costs one. The handoff skipped it instead, but on a map with people shown that took most artists' names, so falling back is what was chosen (`WHEN_LINES_BLOCK` keeps the handoff's rule a word away). Labels stay where they are while the layout is moving and step aside once it rests. The selected node's, the playing node's and a phone's centred node's labels are still placed first.

**A node you placed stays put.** Dropping a node after a drag marks it placed, and that's saved with its spot (`positions.placed`, migration 0067; `PUT /layout/settled` with `placed: true`). The physics holds it there, it still keeps others off it, the clearance force leaves it alone in both directions, and a plain settle from another device can't move it. A line that crosses it **passes behind it with a gap**, 3px short of the dot on each side, rather than bending; those lines are drawn on a layer of their own between sigma's lines and its dots. A 14px accent `pin` shows 6px out from the dot at its lower left while it's hovered or selected, over the hover plate, which would otherwise cover it. "release placement" gives one back to the layout, from the end of the details panel's "more" (a person's too, after "play next" and "add to queue"; on a server from before a person's works, a "more" holding just that) and from a `pin` button at the end of the node card's actions, since the card has no menu; both show only while the node is placed. "Tidy map" in the map options, beside Restore defaults on the desktop and the phone, releases every placed node and settles the whole map once, on every device showing it. It asks first, naming how many it releases, with cancel focused, and is off while nothing is placed. The handoff put it beside Rebuild map, which is in Settings; the map options are where you watch the map change. "Rebuild map" is still the fresh start and clears placements too. Before v4 a drop was only a starting point (#46); placements from then read as not placed.

**What it can't clear.** The overview of a dense library still has lines through dots they don't connect, and closer in fewer, but not none. On a real library of 108 albums, 2,465 dots and 7,049 lines, with every role shown, the dots at the overview sit a median 5.6px apart, while keeping a line clear of a dot needs a 14px corridor (the dot and 6px each side), so most long lines can't be cleared there, and a bend that would clear them is past the 30% cap. Counting the lines drawn within 6px of an unrelated dot's edge, with the switch off and on: 1,676 and 1,582 of 7,049 at the overview, and 1,158 and 813 of about 3,550 at three times closer. On a synthetic map of 591 dots, 159 and 110 at the overview, 102 and 11 closer.

"Keep lines clear" in the map options turns the three steps off, and the map draws as it did before v4. It's the library's setting, like the other map options, and moving it settles the map again as a slider does. Placement and its pin work either way.

### Follow along

The camera keeps the playing node in frame.

- **Off, following or paused,** per device. The toolbar's `location` button, F, or the command: off starts following, following stops, paused resumes. "Follow along when playback starts" in Settings (`legato.followAlong`, on by default) sets what a new session starts in, and moving it moves what's happening now too; the live state itself is never stored, so a pause is the session's.
- **Following,** the playing node sits at the middle of the map the shell leaves showing (between the panels, under the capsule, over the player) at the zoom a selection lands at: its cluster at no more than 55% of the free space. A track change within its cluster glides there over `--motion-slow` on `--ease-out`; to another cluster, or when following starts or resumes, it flies as a selection does (`flyToDurationForDistance`). Under reduced motion it jumps. When the layout settles under it, or the free space moves (a panel opens or closes, the window resizes) and then holds still for 200ms, it glides back to the middle. With nothing selected the playing node's cluster is the focused one, under any other focus, and the playing track keeps a label of its own, 12/500 ink, placed before any other and clear of its halo.
- **Any pan, zoom, drag or selection pauses it.** Follow along moves the camera with a loop of its own (`src/canvas/followAlong.ts`), so any camera move it didn't make is somebody else's: a pan, the wheel, the toolbar's zoom and fit, a selection's flight, "show on the map", the mini-map. A node drag, which moves no camera, pauses it too, and so does selecting a node from anywhere. A pill 72px from the top of the free space says "Follow along is paused" with a small secondary "resume" (standard glass, full radius, 44px). The toolbar's button then reads "Resume follow along", in ink on `wash-2`. A track change while paused moves nothing; the mini-map shows where the music went. "resume", the button or F flies back.
- **Nothing playing** keeps the state and the button, and shows no pill. Leaving for the library view and coming back keeps it too.

This is a second place the map moves without a click, after the build-time follow (`followBuild.ts`), and it's bounded the same way: it stops the moment the camera is touched. In the palette, "Follow along" reads "on" only while following: paused reads "off", and running it follows again.

### The queue as a route

Up next, drawn across the map (`src/canvas/MapRoute.tsx`): a dashed accent line (1.5px, 5 on 5 off, 95%) from the playing node through each queued track in order, above the map's lines and under its dots. The first nine stops are 16px accent discs with their place in the queue in mono 10/500 in `--color-on-accent`, drawn over their dots; later ones are 3px accent dots. A track the map isn't drawing (its kind off in the show chips) is skipped by the line and has no mark, and the others keep their places, so a badge and its row in up next always say the same number. Where two stops share a node, the lower number shows. It redraws as the queue changes and never animates in. Off by default, per device (`legato.queueRoute`); R toggles it.

- **On the map,** a badge under the pointer shows the hover plate with the track's title, and a click plays that entry: the player has no "jump to", so it steps forward that many times, as up next's own rows do.
- **In up next,** a row's number is an accent badge (the `--accent-fill` badge) while the map numbers its stop: the first nine, while the route is on, the map is on screen and the stop is drawn. Pointing at a row, or focusing it, rings its stop on the map (1.5px accent, 3px out); pointing at a badge washes its row.
- **Two layers, not one.** The line and the trail's line are drawn on a 2D canvas between sigma's lines and its dots; badges, dots and rings on another between its dots and its labels, since a badge takes its dot's place. Both are redrawn on every frame sigma draws, from where it drew each node, and emptied once and left alone while neither mode is on.
- **Only what's on screen is dashed.** Zoomed in, a 500-track queue's line runs for thousands of pixels off the screen, and a canvas dashes all of them: on a 5,000-node map, a zoom with it on dropped 26 frames in 140. The line is clipped to the screen, keeping the dashes' phase along the whole route so they don't crawl as the map pans.

The board puts the badge's number in `--color-on-accent` on `--color-accent`, and that's what's built. In ink that is 5.7:1. In paper it is dark on a dark purple, 2.7:1, which reads on a 16px disc but is under the usual 4.5:1.

### The listening trail

Where you've been (`src/canvas/MapTrail.tsx`): a solid ink line (1.75px) through the tracks played, oldest to newest, ending at the playing track, which keeps its halo as the trail's head. Each segment's alpha steps evenly from 15% at the oldest to 95% at the newest, and every node it visits gets a 1px `ink-2` ring 3px out (at 85%, as the board draws it). A play whose node the map isn't drawing is skipped by the line, and a track heard twice running is one stop. With the trail on, every line on the map draws at 60%. Off by default, per device (`legato.listeningTrail` keeps its scope); T toggles it, and History's "show its trail on the map" on the newest session's card is the same state, showing this session's.

- **This session, today, or the last seven days,** as History's server counts them (`GET /plays/history?scope=…`): a session is plays less than 30 minutes apart, and today and the week run from the server's midnight. It refetches as plays land and as music leaves the library.
- **The pill** sits 72px from the top of the free space, under follow along's when both show, 8px apart: `history`, the trail's name, a mono count and length, an `xs` segmented control (this session · today · 7 days) and a 28px close. The name is History's for a session ("Tonight’s trail", "This afternoon’s trail", "Yesterday evening’s trail", or "The trail of Wednesday, Dec 2" for an older one), "Today’s trail" or "This week’s trail". The count is every play in the scope, drawn or not, and the length is the time listened.
- Segments that share an alpha (to the 1/200th) are stroked together and segments wholly off the screen are left out, so a week of a few thousand plays costs a few hundred strokes a frame.

### The mini-map

A 176 × 124 glass card at the left of the free space, 12px in from its edge and the bottom (`src/canvas/MiniMap.tsx`, its arithmetic in `mapChromeGeometry.ts`). It lifts to 96px, clear of the player, when the gap beside the player is under 200px: with the details panel open at 1440, or History. It isn't drawn when the whole map already fits (the frame "fit the map" lands on, with 4px to spare), when the free space is under 520px, when "show the mini-map" is off (`legato.miniMap`, on by default), or on a phone.

- **It draws** each artist's cluster glow (its cover colour, as wide as its cluster, 4 to 16px), artists as 1.7px ink dots, records as 1px `ink-2` at 90%, tracks as 0.6px `ink-3` at 55%; the view (the free space between the panels, the window's full height) as a 1px ink rectangle filled at 12% grey; and the playing node as a 2.5px accent dot in a 5.5px accent ring at 50%. No labels, lines, route or trail, and nothing the show chips hide.
- **It takes** a click to centre the view there (on the rectangle too), a drag on the rectangle to pan, holding it where it was taken, and the wheel to zoom about the pointer, never eased. Each pauses follow along.
- **It redraws** once the map comes to rest (no frame for 150ms: a settle, the camera stopping), and when the track, the theme or the layout changes, never per frame. During its own drag the rectangle follows the pointer over a picture of the rest kept from the last redraw.

### The map toolbar

Four 36px buttons over a 24px hairline, then the four it had: follow along (`location`), the queue as a route (`directions`), the listening trail (`history`), select several (`square-drag`, Selecting several, below), then zoom in, zoom out, fit and map options. The hairline that sat between zoom out and fit is gone, as on the board. Following is the accent glyph on `wash-2`, paused is ink on `wash-2`, and the route and the trail are ink on `wash-2` while on; each button's tooltip names its key. The toolbar stays 12px in from the right of the free space and from the bottom, and lifts to 96px when the gap beside the player is under 68px (both panels open at 1440). The map options popover still opens over the player's row.

F, R and T work while no text field has the focus (a focused button doesn't stop them), with no modifier held and no modal dialog up, on the desktop's map. Each is a command too (`src/canvas/mapModes.ts` registers them): "Follow along", "Show the queue as a route", "Show the listening trail", with their state and key. `CommandContext.mapMode` and `actions.setMapMode` stay optional; the desktop's context and the phone's both provide them, so the phone's search tab lists the three too (#644).

Settings' "map & motion" group has the device's switches in this order: follow along when playback starts, show the queue as a route, show the listening trail, keep lines clear (the library's setting, as in the map options), show the mini-map, and focus on hover, then one `text-small` line: "Lines bend around dots and labels they don't connect to. A dot you placed yourself stays where you put it." The handoff's line says "a node"; the Words table keeps that word off the screen. On a phone the same first three sit over "fit" in its 52px tool column, reading the same per-device state (`useMapModes`), and its Settings and History have the switches and the trail too ("The phone layout", below).

### Play outward

A station that starts at a node and walks its links outward (`src/canvas/outward.ts`), over the graph the client already holds. As built (#640):

| Step | From a track | From an album | From an artist | From a person |
|---|---|---|---|---|
| 1 | the track, then the rest of its album | its tracks | their own tracks | tracks they're credited on |
| 2 | the artist's other records | the same | their bands and guests | the rest of those records, by the artists they worked with |
| 3 | bands the artist is in, guests, and the people credited on step 1 | the same | the people they worked with, and who the bands and guests link to | those artists' other records |
| 4 on | one more link out each time, from everything the first three reached, by breadth-first distance | | | |

- A guest is anyone featured on the artist's tracks, sharing a track with them, or having them as a guest. A step with nothing new to play past the third takes no number, and the walk goes on through it. It reads the library's lines, not the map's, so a step through a person the show chips hide still plays and simply isn't drawn.
- **Within a step** the tracks are shuffled, and anything played in the last hour (History's plays, `GET /plays/history`) goes to the back.
- **Reach** stops it after step 1 (album), 2 (artist), 3 (their links, the default) or never (everything). Changing it on the pill queues up next again from the same walk, as far as the new reach goes.
- **It keeps 10 to 20 ahead:** it queues 20, and once fewer than 10 are left it tops back up to 20. The brief says 20 ahead, topped up as they play, but each top-up on the desktop app rebuilds its native queue, which re-decodes the playing track (`rebuildTauriQueueInPlace` in `usePlayback.ts`, the cost of any add to queue), so it's once per ten tracks rather than once per track. Starting it replaces the queue, as playing an album does, with the source `{ kind: 'outward', nodeId, name, reach }`. The station runs in `useOutwardStation`, which `App.tsx` mounts once, since the map unmounts in the library view; it ends when the queue comes from somewhere else. Everything starts it the same way, `startOutward(nodeId)`: the node card's `pulse`, "play outward from here" in the details panel's more (a track, an album, an artist or a person), and the command "Play outward from …", about the top result, else the selection, else the playing track ("Play outward from the playing track"). The phone's hold menu calls it too ("The phone layout").
- **On the map,** a pill 72px from the top of the free space, under follow along's and the trail's: `pulse` in the accent, "Playing outward from **Highway 61 Revisited**", "reach" (dropped under 640px of free space), the `xs` control and a 28px close that stops topping up; the queue stays. 16px accent badges with mono 10 numbers sit on each of the first three steps' anchors: 1 on the origin, 2 on its artist, 3 on the first band, else guest, else person of step 3. Rings, 1.5px accent: step 1's tracks 3px out at 90%, step 2's records 4px out at 55%, step 3's anchors 4px out at 35%. The links taken, 2px accent over their own line, 90% from 1 to 2 and 50% from 2 to 3. Every link is the map's own lines: an album meets its artist at one of its tracks (`linkRoute`). All of it is on W06's two overlay layers, the links under the dots, the rest over them.
- **In up next** the line reads "outward from Highway 61 Revisited" with "N so far" at the right in place of the count and length, since the walk keeps growing, and a 30px header starts each step: an accent badge with its number and what it is ("this album", "more from Bob Dylan", "the bands and people they link to", "further out"). A track queued by hand among them has no step, and the step around it goes on without a second header. The board's step 3 says "he links to"; nothing says what an artist's pronouns are, so it says "they".

### Path between two

How two things in the library connect, drawn on the map (`src/canvas/pathBetween.ts`, `MapPath.tsx`). As built (#640):

- **Where it starts:** select a node, then shift-click another; the node card's `branch`, then a click on a second node (the card's summary line says "pick another dot", the Words table keeping "node" off the screen; the branch again, a click on the empty map or Escape stops waiting); the command "Path from {the playing track, else the selection} to {the top result}", which shows the map and says "3 links" once the server has answered; and Insights' "How are these connected?", whose map button now draws this path on the desktop. On a phone it starts from a hold's "Path from here to…" and draws the same, with its bar where a card sits ("The phone layout").
- **The server** (`GET /insights/path`, `server/src/insights/path.ts`) joins any two nodes. A track or an album enters Insights' web through its artists ("by"), its guests ("featuring") and the people credited on it (a credit's own kind, the track on the artist's side: it "was produced by"), and a track also reaches its own album ("on"). From there it's #468's search over the same ties, and two artists still go through `connect` itself, so their answer is the same, byte for byte. An artist at either end has to be one of yours, as in Insights; a person has to be tied to one.
- **On the map,** the chain in the accent at 2.5px with round joins, under the dots, through the map's own lines: a step between an artist and a producer runs through the track they share, the server's witness first. A 2px accent ring 5px out on every stop, and every stop's label in 12/500 ink, placed before any other (`stop`, beside the playing track's `playing`). Every other line draws at 60%, as under the trail. The camera frames the chain as `focusNodes` frames a set, unlit, and the selection goes: the pill names the path in its place.
- **The pill,** under the others: `branch` in the accent, the stops in order with the two ends in 13/500 ink and the ones between in `ink-2`, 12px `chevron-right` in `ink-3` between them, "N links" in mono, a small primary "play the path" and a 28px close. Wider than the free space less 48, the middle stops collapse to "… N more …", from the middle out, and the pill's tooltip lists them all.
- **Play the path** queues one track per stop, in order, with the source `{ kind: 'path', from, to }` (and their names), picked by the server (`GET /insights/path/tracks`): a track is itself, an album its first track, an artist their most played, else their first by year, and a person a track they're credited on with the artist before them on the path, else the one after, else anyone. An artist node who only produced (#273) takes a person's. No track is picked twice.
- **No path:** "No path between {A} and {B}". A path through something the map leaves out (a person whose roles are off, a label, which it never draws) is no path on the map too, and the pill says what in Insights' words: "The map doesn't draw Mara Quinn, producer, or Iron Coast Records, label."
- Escape or the close clears it, and so does selecting a node.

### Selecting several

As built (#640; `src/canvas/lasso.ts`, `MapSelection.tsx`):

- **Shift-drag** on the empty map draws a lasso, a closed dashed outline following the pointer (1.25px `ink-2`, 4 on 4 off, filled with `--color-wash`); everything inside it when the pointer lifts joins the selection. It replaces #23's rectangle. **Shift-click** adds a node or takes it out, except with one node selected the ordinary way and none by lasso, when it's the path between the two.
- **The toolbar's "Select several"** (`square-drag`, ink on `wash-2` while on) makes a plain drag on the empty map lasso and a plain click toggle, with a mouse, a trackpad or one finger, until it's pressed again or Escape. A drag that starts on a dot still drags it, and a selection still drags together (#23). A drag of a node outside the selection drops the selection, but only once it's a drag: a shift-click's press is on a node outside it too.
- Selected nodes take a 1.5px accent ring 3px out, in place of #23's outline. Nothing dims. A multi-selection opens neither the node card nor the details panel.
- **The bar** is a glass pill centred in the free space at the player's row's top (96px from the bottom at 1440): "21 selected" in 13/500, then a mono line of what that is: the artists, albums and people selected, then the tracks they all stand for and their length ("2 albums · 19 tracks · 1:32:40"). An album counts as its tracks, an artist as theirs, a person as what they're credited on, and each track once. A hairline, then a small primary "play", secondary "add to queue" and "add to playlist", and a 28px close whose shortcut is Escape. Play and add play or queue the tracks in the order they were picked, an album in its own order, with the source `{ kind: 'selection', count }`; with nothing playing, add starts them, as adding always has. "add to playlist" opens the existing picker with all of them (`PlaylistPicker`'s `{ nodeIds }`). The board's "edit tags" isn't there (What v4 asked for that isn't built, below).
- Escape clears the selection and turns "Select several" off. The command "Select several" toggles it, on the desktop's map and the phone's.

### Commands in search

The palette's placeholder is "Search, or run a command". Commands are its last group, after playlists, because a name you typed is usually music. A command row is 44px: glyph, title, then its state ("on", "off") and its key at the right. Enter runs it; a toggle flips and leaves the palette open so the change shows. `>` first shows commands only. With a top result, commands about it appear too: "Play outward from Tom Petty". Commands register themselves (`src/search/commands.ts`), so a feature adds its own.

As built (#641):

- **The registry.** A feature calls `registerCommands` once, at its module's top level, and the palette lists its commands with no change of its own. A `Command` has an id, a title (or a function of the context, for "Play outward from {the top result}"), keywords, a glyph, and optionally a state, a key to show, a `detail` said in mono at the row's end (the path's "3 links" once it's known) and a `when` that hides it while it doesn't apply. `App.tsx` builds the `CommandContext`: the view, the playing and selected nodes, the theme, Lock layout's state and the actions; the palette adds its top result. Settings opens through `openLeft('settings')` like the rail's other panels. `mapMode` and `setMapMode` are optional until the map modes hold them. A command that throws is left out of the list.
- **Matching.** A command matches when every word of the query starts a word of its title or of a keyword, ignoring case and accents. Title matches rank above keyword matches, then the one run most recently on this device (by id, in `localStorage` under `legato:recent-commands`), then the order they were registered. The order is read once per query, so a toggle's row doesn't move as it runs.
- **The frame** is DeskSearch's (Daniel's choice, after #641's first pass shipped commands in v2's frame). One column, at most 640px (`paletteWidth`, `src/shell/layout.ts`), opening over the capsule as before. A 52px field row: the 18px magnifier, the query in 16px, `esc`. Then the top result as a 64px row: a 44px cover (round for an artist, none for a person without a picture), the title in 500 over what it is in `text-secondary` `ink-2`, "top result", and a 30px accent `PlayCircle` (not for a person, who has nothing to play). Then each group under a 12px label, 10px under the row before it and 4px over its first, as 44px rows inset 8px, with the same `wash-2` for the cursor. A track is one line: its 32px cover, its title, its artist at the right in `text-secondary` `ink-2`, then its duration in mono, or the `Equaliser` while it's the loaded track, whose title then reads in the accent at 500. An artist, album or playlist is its 32px art, the title over what it is in `text-small`; a person leads with the name, as before. The cursor's row ends in `↵` and keeps its `+` (a track) and `⋯` (a track or an album) beside it, the top result's before its play circle (#447, #588). Then commands, then a 36px footer. There are no filter chips: each group shows up to its limit (artists 3, albums 4, tracks 6, people 3, playlists 3) and then an "all artists" (or albums, and so on) row with the count in mono, which opens the rest of what came back (up to 40) in place and moves the cursor on to the first it added; a new query cuts them again (`paletteGroups`, `src/search/searchData.ts`). Every key the palette had still works: `⇧↵` plays, `⌘↵` adds to the queue, `⌥↵` opens a track's playlist picker, Shift+F10 and the Menu key open the cursor's row's menu.
- **The group.** After playlists: four commands, then "all commands" with the count, which shows the rest and moves the cursor on to the first it added.
- **A row:** the 20px glyph in `ink-2`, the title in `ink`, then at the right the detail in mono, the state in `text-small` `ink-2` and the key in a `Kbd`. The pointer moves the cursor as it does on a result row, so hover and the arrow keys light the same `wash-2`. Any Enter runs the cursor's command; a click does too.
- **`>` first** lists every command that applies, in the same order, and `/search` isn't asked. A `>` with no match says "No commands match …".
- **An empty query** lists the last five results opened or played from search on this device, newest first and each once (`src/search/recents.ts`, `legato:recent-searches`), as their result rows, then four commands: the most recently run first, and until anything has run, the toggles, then the rest in the order registered. The handoff asked for "the toggles and destinations used most recently"; it's any command, because the phone's board lists "Play outward from the playing track" there, and one rule serves both.
- **The footer** names `↵` open (run, on a command; show all, on an "all" row), `⇧↵` play while there's music in the list, and `>` commands only, which reads in `ink` while it's in effect. The handoff's footer has `⌘↵` play, but it was drawn before #447 and #588 gave `⌘↵` add to queue and `⌥↵` add to playlist; those still work and are written up under "Queueing from a row" and "Adding to a playlist". v2's track count at the footer's right is gone, as on the board.
- **People rows** say what the person did and who they mostly worked with, "producer · mostly with Bob Dylan", with their track count in mono at the right; an artist says their tracks after their albums (`useSearchPeople`, `src/search/searchData.ts`).
- **⌘,** (Ctrl+, off a Mac) opens Settings, as its row's keycap says, unless a text field has the focus.
- **The capsule's placeholder** is 172px (171.1 measured), so the placeholder shortens to "Search" under 490px rather than 511, and a window with both panels open shows it whole from 1314px rather than 1335. The table under "The capsule as it narrows" says so.

| Command | Keywords | Glyph | State | Key | Shown |
|---|---|---|---|---|---|
| Go to the map / Go to the library | view, switch | `map` / `library` | | | the other view |
| Open Collections | playlists, favourites | `list` | | | |
| Open History | plays, played, sessions | `history` | | | |
| Open Library health / Insights / Account | | `database` / `lightbulb` / `person` | | | |
| Open Settings | preferences | `settings` | | ⌘, | |
| Shuffle library | random, play | `arrow-swap` | | | |
| Fit the map | zoom, everything | `eye` | | | on the map |
| Map options | sliders, layout | `sliders` | | | on the map |
| Switch to paper / Switch to ink | theme, light, dark | `brightness` / `moon` | | | the other theme |
| Lock layout | freeze | `lock` | on / off | | |

`lock`, `moon` and `brightness` are vendored from proicons 4.13.7 for these rows. "Fit the map" and "Map options" reach the map through `CanvasHandle.fitMap` and `openMapOptions`; the options popover's open state is the map's, so the toolbar's button and the command open the same one.

Not built here: the phone's search tab lists commands and recents through the v4 phone shell's wiring (#652), which calls `useCommandRows`, `PhoneCommandList` (52px rows, a 22px glyph, 16px titles, the state at the right, no keys), `runCommand` and `useRecentSearches`. Follow along, the route and the trail are registered by the map modes (#639); play outward, the path and select several by #640, the path with its link count once the server has answered.

### History and play counts

As built (#642). Legato has recorded plays since migration 0013; v4 gives them a place.

- **History is in the rail,** between Collections and Library health, with the `history` glyph (`src/panels/HistoryPanel.tsx`). Under its header and close button, a `sm` segmented control: recent · most played.
- **A session** is a run of plays where each starts less than 30 minutes after the one before it ended (`server/src/plays/history.ts`). Only Legato's own plays have a time, so an imported total from Music is never in one.
- **recent:** the newest session is a `wash` card (`--radius-card`, 12px padding): its name in `text-heading` with a small secondary "replay" at its right, then mono `ink-2` "9 tracks · 36:00 · since 2:41 pm". "since" while a play now would still join it, "from" after; the summary wraps only between its parts. Its plays follow, newest first, as 44px rows: the time in a 34px mono `ink-3` column without the day period, a 32px cover, the title over the artist, the track's play count in mono `ink-3`. Older sessions are a lowercase label ("yesterday evening") with their summary at the right, then their rows. About 200 plays load at a time as the list scrolls, finished to a session's start.
- **Names** come from the device's clock: "This morning" from 5, "This afternoon" from noon, "Tonight" from 5 pm and on past midnight, then "Yesterday morning", "afternoon" or "evening", then the date ("Wednesday, Dec 2", with the year when it isn't this one). Two sessions in one afternoon are both "this afternoon"; their summaries tell them apart. Times follow the device's locale.
- **most played:** an `xs` control (30 days · a year · all time), then the 50 most played tracks: rank in mono `ink-3`, cover, title over artist, count in mono `ink-2`. Imported totals count only in all time.
- **A row** plays its track the way a library row does (from its album); its title opens the track's details; right-click, Shift+F10 or the more button that replaces the count on hover opens a track row's menu. The playing track's rows sit on `wash-2` with the title in the accent.
- **replay** queues the session in the order it was heard, a track heard twice queued twice, with the source `{ kind: 'session', sessionId }`. A session's id is its first play's start. `sourceLine` (`src/panels/queueSource.ts`) gives up next's whole line, "replaying tonight"; until the v4 up next reads it, the shipped line says "Playing from tonight's session".
- **Empty:** "Nothing played yet", then "Tracks you play collect here, with how often." No illustration. A range of most played with nothing in it says "Nothing played in the last 30 days."
- **Collections** lists "recently played" under its playlists, or under its empty state: the three newest plays and "history ›", which opens History.
- **A node's plays** come with `GET /nodes/:id/summary`: `plays: { count, lastPlayedAt, recent? }` for a track, an album or an artist (a track's `recent` is its three newest plays of Legato's own), and `addedAt`, the library's date added, for a track and an album. `GET /nodes/:id/tracklist` entries carry `plays`. The details panel draws them (One details panel): a track's plays, last played and added tiles and its recent plays with "all history"; an album's or an artist's plays tile; the plays column from 440px, blank for a track never played.
- **Counts are `SUM(play_count)`,** so an imported library's counts are in every one.
- **Settings › playback** states the rule in one read-only row: "Count a play after", over mono "half the track or 4 minutes". The board reads "half the track"; the server's rule (`plays/scrobble.ts`, Last.fm's) counts a play at half the track or 4 minutes, whichever comes first, so a 20-minute track counts after 4, and the row says so. It stacks like Output, because the value on the label's line squeezed the label onto three.
- `GET /plays/history?scope=session|today|week|all&before=&limit=` and `GET /plays/top?range=30d|year|all&limit=` serve all of it; `POST /plays` broadcasts `plays:recorded`, so History and its counts update as a track ends. "show its trail on the map" on the newest card belongs to the listening trail, and "Open History" to the commands in search.

### The phone layout

v2's phone was the map with one sheet over it, and nothing filled the screen. v4's is the desktop app at phone width: four tabs, each full height, under a floating dock (#643). It still applies at 600px or narrower (`src/phone/phoneLayout.ts`), and it's still one design for iOS and Android. Both shells draw from the same workspace, so crossing the width keeps what's playing, the queue and the selection.

- **The dock** (`Dock.tsx`) is one glass surface 8px in from the sides and the bottom safe-area inset, with `--dock-radius` corners. Its top row is the mini player (`MiniPlayer.tsx`), 56px: a 40px cover (`--radius-art-sm`) that opens Now playing, the title (14/500) over the artist (12, ink-2), a 36px ink `PlayCircle`, and next in a 44px target. Under the row is a 2px progress line, the gradient over `wash-2`, which steps rather than eases. The words open up next, and so does a swipe up the row. Under that is the tab row (`TabBar.tsx`), 56px: map, library, search and collections, each a 22px glyph in a 40 × 28 pill over an 11/14 500 label. The selected tab is ink on its `wash-2` pill and carries `aria-current="page"`. A tap on the selected tab scrolls what it shows to the top, or fits the map.
- **It's 116px with the mini player and 58 without.** The handoff's dock drops to 58px with nothing loaded. Ours keeps the mini player's row then, as "Nothing playing" and Shuffle library, because that's the phone's only way to start music from nothing until search's commands arrive (#641). So the dock is 58px only while the page on top draws the transport: the playing track's page, or the page of whichever node is playing (#644). Everything that scrolls pads its end by the dock's height and 21px (`--dock-height` on the shell, `UNDER_DOCK` in `PhonePage.tsx`).
- **The map tab** is the map, full bleed. 12px under the top inset and 16px in from the sides is a row: map options (a 44px round glass button with `sliders`), the show chips (32px glass, scrolling sideways between the buttons), and the 32px avatar in a 44px round glass button, which opens You. At the right edge, 12px in and 12px above the dock, is the tool column (`MapToolColumn`, `MapControls.tsx`): 52px of glass with 18px corners, holding 44px buttons. Follow along (`location`), the queue as a route (`directions`) and the listening trail (`history`), then a 28px hairline, then "fit" (#644). They're the device's modes, the desktop's (`useMapModes`, #639), drawn as its toolbar draws them: plain while off, ink on `wash-2` while on, and follow along's glyph in the accent on `wash-2` while it follows. Paused is ink on `wash-2`, named "Resume follow along", and a tap resumes it: a phone has no paused pill, so the button is both where you see it and how you undo it. While a card is over the dock, the column sits 12px above the card.
- **The phone's map has the modes** the desktop's has (App.tsx hands both maps the same `MapMode`): following centres the playing node in the map left between the controls and the dock, and a pan, a pinch, a tap on a node or "Show on the map" pauses it; the route and the trail draw as they do on the desktop. There's no paused pill, no trail pill and no mini-map on a phone. F, R and T stay the desktop's keys; the phone's search tab lists the three as commands, toggles that flip and stay. There's no search capsule or settings button over the map.
- **Library, search and collections** (`PhoneLibrary.tsx`, `PhoneSearch.tsx`, `PhoneCollections.tsx`) are pages with a 56px header: the title in `text-display`, 12px under the top inset, with the avatar opposite.
  - Library has the xl segmented control (albums, artists, tracks, people) 8px under the header, then a 45px sort line at the left ("12 albums · recently added" and `filter`), then the virtualised layouts. The sort line is a pixel over the handoff's 44 because the grid under it takes the edge they share. Albums and artists are two columns, 14px and 16px apart, each cell titled 15/500 over 13 ink-2. Tracks and people are 52px rows.
  - Search has a 44px field across the width with 16px text, "Music, people, or a command", focused in the tap that selects the tab. Empty, it lists "recent", the palette's own five (`src/search/recents.ts`) as their result rows would be, then "commands", the palette's four with the most recently run first. `>` first lists commands alone, and a music query lists the palette's results as v2 laid them out, then the commands it matches. A command row is 52px: a 22px glyph, the title, a toggle's state at the right, and no keys. A toggle flips and stays; anything else runs and empties the field, as the palette closes. A result pushes its details on the search tab, and opening or playing one keeps it as a recent.
  - The commands are the palette's, answered the phone's way (`PhoneShell.tsx`): the view switch and the rail's panels go to the library or collections tab, or push Settings, Library health, Insights or Account on the search tab. "Fit the map" and "Map options" show the map tab first. The map is a tab away whatever shows, so the commands read the view as the map, as the desktop's map does: they list "Fit the map", "Map options" and "Go to the library", but not "Go to the map", which is the dock's first tab.
  - Collections has "new" (36px on `wash-2`, in a 44px target) beside the title, then "playlists" with its count over a two-column grid. Favourites comes first, as the accent heart on `wash-2`. Each playlist is its 2 × 2 mosaic (6px corners, 2px apart), named in 15/500 over a mono line.
- **Pushed pages** (`PhonePages.tsx`, `PhonePage.tsx`) fill the screen, opaque on the canvas, with the dock over them. You, History, Insights, Folders and tags and Favourites have the handoff's 56px back row: a 44px `chevron-left` and the name of what's under the page, or the tab's for the first one. A node's details have a top bar of their own (below). Settings and the pages under it keep the platform's bars (#389). A playlist and the import form are the desktop's own pages, with their own back row.
- **You** (`YouPage.tsx`) holds what the desktop's rail holds. "You" in `text-display`, then a card with the account row (72px: the 44px picture or initials, the name over "owner · {server}") and the connection row (the path's glyph, "Home network" over the stream's quality in mono). The connection row opens the rail indicator's explanation (`ConnectionDetails`). A second card has History, with "10 tracks tonight" while the newest session is from today or yesterday; Library health, with a status dot and "2 need a look" when any list has something in it; Insights; Folders and tags; and Settings (#644). Then the line about what stays on a computer, which names the whole list below.
- **Each tab keeps its own stack and scroll** (`navigation.ts`). Every root and page stays mounted while it's under another page or on a tab out of sight, hidden rather than gone, so it keeps its scroll and whatever was typed in it. The history holds only the stack of the tab showing: switching tabs goes back to the root entry and pushes the new tab's pages in its place. So Android's back, iOS's edge swipe and a browser's back walk the tab showing, and never close something out of sight. At a tab's root, back leaves, as at any web app's root. A reload keeps every tab's stack.
- **The selection** is the node whose details or card are on top of the tab showing. Opening them selects it, going back selects whatever's under them or nothing, and switching tabs leaves the selection alone. "Show on the map" from any page switches to the map tab, closes the map tab's own pages, and opens the node's card there, which centres it, leaving the page on its own tab. Several nodes at once (Insights) are lit and framed as before.
- **A node's details** (`PhoneNode.tsx`, #644) are one page for every node, pushed on the tab showing. A top bar 12px under the top inset of 44px controls: back (the chevron alone, named "Back to …" for a screen reader), the node's ancestry as 14px `ink-2` crumbs with 12px `chevron-right` between them and only the nearest parent truncating, then "Show on the map" and more. The page takes the cover's colour at 22% down its top 300px; a person and a node without art take none. A node with art has an 88px cover (10px corners, round for an artist) beside the kind line (13 `ink-2`), the title (22/28 500, two lines at most) and the byline (15 `ink-2`); a track's kind line ends in the stepper, two 28px chevrons taking 44px taps. The actions are 16px under it at the sheet's 44px: play, then play next for a track or shuffle for anything else, and at the right favourite and add to playlist. The tabs are the desktop's (`detailsTabs.ts`), 12px under that, and stick under the top bar as the page scrolls. The page scrolls as one, header and all; once the tabs stick they take the page's own wash at that depth behind them, so they cover what scrolls under them and still match the page. Their bodies are W02's and W04's at the touch sizes (`sheet`): 48px track rows with 16px titles under the mono summary, 52px two-line rows, 44px album covers. A row's tap plays it and a hold opens its menu, as everywhere on the phone. More is the shared row menu at the sheet's size, then edit tags and change cover; a person's is play next and add to queue for everything they worked on; and "release placement" for a node someone placed (#638).
- **A person** (PhonePerson) has no image slot: W04's kind line ("person · producer · player"), the name in `text-display` and the mono totals, then play and shuffle for everything they worked on, and W04's tracks, works with and details tabs. Someone with a picture of their own gets the header everyone else does, the photo round and the totals where the byline goes.
- **Moving in place.** A crumb, the stepper and a byline's names move the page to that node rather than pushing another, as W02's panel does: the cover holds still (a track's is its album's) and the words fade in over `--motion-fast`. Each move is a history entry of its own (`inPlace`, drawn by the page under it: `pagesOf` in `navigation.ts`), so back walks them, and each node keeps the tab it had; the stepper keeps the tab. The handoff says crumbs and the stepper; the byline does it too, since it names the same parents. Until the next node has everything its header shows, the last one stays up, whole. A link in a list (a track, an album, a credit) pushes a page, so back returns to the list.
- **The playing track's page** is the same page, opened from the mini player's cover, its words or a swipe up it, and on "details" for the playing node. It follows playback; a page opened on any node is pinned to that node. Whenever the node a page shows is the one playing, its header is the transport's (`NowPlayingScreen.tsx`): a 232px cover (10px corners, `--shadow-sm`) that shrinks on a screen too short for it before the tabs leave the first screen; 14px under it the equaliser and "playing · track 2 of 9", the title (22/28 500) and "Artist · Album" (15 `ink-2`), the heart at the right; the scrubber with the stream's quality between elapsed and remaining; the transport at 44 / 52 / 64 / 52 / 44, the play circle ink. Its tabs are up next · lyrics · credits · details, and it keeps its tab as the track changes. Scrolling collapses it: as the transport leaves, a 56px strip fades in under the top bar over its own height of scroll (`UpNextTransport.tsx`: a 44px cover, the title over the artist, a 40px ink play circle, next, then a 2px ink line of the track's progress), and the tabs stick under it. Scrolling back restores the full header. Under reduced motion the strip switches in halfway rather than fading. The mini player folds away while this page is on top. It closes by back, the edge swipe, Escape and a swipe down from the cover, which the page follows with the page under it showing.
- **Up next** (`UpNextList.tsx`) is that page's first tab: a 36px line, `sourceLine`'s ("playing from Low Tide", "replaying tonight") with the count and length in mono and clear, then 52px rows of the position in an accent badge, a 40px cover, the title (16) over the artist (13) and the length. Hold to reorder, swipe to remove and the keyboard's buttons work as before. While play outward fills the queue (#640) the line reads "outward from …" with "N so far", and under it are the desktop pill's controls, since a phone draws no pill over its map: "reach" and its `xs` control (album · artist · their links · everything) and a 44px close that stops it topping up. A 30px header starts each step, as the desktop's up next has them (`upNextSteps.ts`); a held row moves among them by where each row is when the lift starts, since a header makes the rows uneven. **Lyrics** follow the song in the page's own scroller at 20/30, sung lines `ink-2` and the sung one ink 500, so a synced lyric scrolling collapses the header; the end fades sit under the stuck tabs and over the dock, and there's no scrollbar.
- **A tap on a node on the map** opens its card over the dock (`NodeCardSheet.tsx`, PhoneMapCard), an entry on the map tab's stack: 8px in from the sides and 8px above the dock, glass, 22px corners, 12px in. A 64px cover, the kind line, the title (17/22 500), the artist and close; then play at the sheet's size, favourite, add to playlist and "details ›", which pushes the node's page. The map centres the node in the map left above the card (`centreNodeAbove`), once the card has been measured. A tap on another node replaces the card, a tap on the empty map or back closes it.
- **A finger held still on a node** for as long as up next takes to lift a row (350ms), within the tap's tolerance, opens its map actions in the same place (`MapTools.tsx`, PhoneMapTools; Canvas.tsx's `onHoldNode`, `HoldGuard` in `touchGestures.ts`): a 44px cover with the title over "album · Bob Dylan · 1975", then 52px rows of a 22px glyph, the action and a hint. The release after a hold isn't a tap. The rows, as the board has them (#644, from #640's plain functions):
  - **Play outward from here** (`pulse`) starts the station from the node (`startOutward`) and closes. A node it can't start from (a label) has it disabled.
  - **Path from here to…** (`branch`, "tap another") puts the hint "Tap another node" and a "cancel" in the rows' place, and the next tap on the map draws the path (`startPathPick`, which the map's own tap answers, as the desktop card's branch is). Back, the close or a tap on the empty map gives the pick up.
  - **Select several** (`square-drag`) selects the node, turns the map's "selecting" mode on and closes: from then taps toggle nodes, a one-finger drag from the empty map lassos (the same dashed outline as the desktop's), and two fingers still pan and zoom. A tap on the empty map clears the selection, as a click does on the desktop.
  - **Play next** ("6 tracks" for anything that's more than one) and **Details**.
- **Placing a node is a mouse's.** A finger on a dot pans the map, as it has since #409, and a hold opens its actions, so a phone places nothing; a node's More has "release placement" and the map options have "Tidy map", so it can give placed nodes back.
- **The path's bar and the selection's bar** (`MapBars.tsx`) sit where the card does, 8px in and 8px above the dock, glass, 22px corners, 12px in, and the map frames what it shows (the path, the playing track it follows) clear of them, as it does of the dock; the tool column sits 12px above them. Each is two rows and keeps its height however far it's got, so a path framed as it arrives is never framed under a bar that grew:
  - **The path:** `branch` in the accent, its two ends' names (16/500, a 12px `chevron-right` between) over "N links" in mono, or how the search is going, and close; then "play the path" at the sheet's size, one track per stop as the desktop's pill plays it. With no path, or one through something the map leaves out, the second row says so in the pill's words.
  - **The selection:** "21 selected" over what it adds up to in mono, as the desktop's bar counts it, and close; then play, add to queue, add to playlist (`add`, the playlist picker with the selection's tracks in order) and more, whose one item is play next. With "Select several" on and nothing picked yet it says "Tap dots, or draw around them". Its close clears the selection and turns the mode off. The board's more held "edit tags"; no editor takes a set of tracks, so as on the desktop it isn't there, and play next is.
  - A phone shows one at a time when it starts them: "Path from here to…" leaves the selection and "Select several" clears the path. A path asked for away from the map, by search's command or Insights' map button, switches to the map tab, and so does turning "Select several" on from search. Back doesn't close either bar; their close and Escape do. A card opened over them hides them until it closes.
- **History** (`HistoryPage.tsx`, PhoneHistory) is W09's panel from You at the touch sizes: "History" in `text-display`, an `xl` control (recent, most played), the newest session as a card (its name at 17/500 over the mono summary, a primary "replay" and a secondary "trail on the map" with `history`, which shows this session's trail and switches to the map tab, leaving History on its own), then 52px rows of the time, a 40px cover, the title over the artist and the play count, older sessions under their labels. A tap plays a row; a hold opens the track's menu with its details and its album. **Insights** (`InsightsPage.tsx`) is the desktop's panel under "Insights" in `text-display`, its cards the page's width, from You rather than Settings now. **Folders and tags** (`FoldersPage.tsx`) lists the library's folders through the routes desktop Settings uses, with rescan, a remove that asks first and "add folder" through the server's own folder listing (or the system's dialog where the server is on this computer), then the tag writes and the metadata gaps, the lists the tag manager became, each pushing Library health's own page. Both in the touch layout Library health uses.
- **Settings' map & motion** leads with the desktop's first three switches, the device's (#639): follow along when playback starts, show the queue as a route, show the listening trail. While the trail shows, an `xl` control under it chooses its stretch (this session · today · 7 days, the desktop pill's words), because the desktop chooses it on the trail's pill and a phone has none. The handoff names only the three switches; the stretch is here so nothing the desktop can do with the trail is missing. The mini-map's switch stays on the desktop.
- **The map options are the one sheet left** (`Sheet.tsx`, without the tabs' detents, the overlays or the dim map behind them), over the map tab and the dock, opening at medium. Done, back, a drag below medium and a tap on the dim close it. The playing track's page is a page like any other (#644). The out-of-date notice still sits at the top of the screen.
- **What stays on the desktop:** the output device, launch at login, keep awake, the tray, being found on the network, the app's update check, shortcuts, focus on hover, the mini-map and volume levelling.

Safe areas, 44px targets, 16px fields and history entries are as v2 set them. A hit-test of every control on each tab and page at 390 × 844 found three that fell short, each fixed. The map's chips took 42.5px, since glass's 1px border shrinks the box their target hangs off, so their target reaches 7px over and under it. The search field and `TextField`'s `lg` well were 42px inputs in a 44px well, so the well is now the input's `<label>` and a tap on its border lands in the field; `md`, the desktop's, is unchanged. The map options' Done is 38px wide in `MapOptionsSheet.tsx` and gets its 44px target with the map line rules (#638).

### Logos: the tray

The tray and menu-bar icon is the mark alone on a transparent ground, never the app icon's dark square. On macOS it's a template image, so the menu bar draws it white or black as it does every other glyph. State is said by the tooltip and the menu, not by recolouring the mark.

Windows and Linux draw the icon as it is, so they get a white mark or a black one. Windows shows the black mark on a light taskbar and switches when the taskbar does: it reads `SystemUsesLightTheme`, the taskbar's setting, not the apps'. No Linux panel tells an icon whether it's light, so Linux always shows the white mark, which reads on the dark panels most desktops have. `scripts/make-tray-icons.mjs` makes the pictures in `src-tauri/icons/tray/` from `src/assets/brand/black-logo.png`. The menu bar draws every icon 18 points tall, so the template is an 18-point square rather than the handoff's 22, with the mark 16 points wide as the handoff asks. The mark has no single bowl, so its weight sits on the centre, not its bounding box (`src-tauri/src/tray.rs`).

### What v4 asked for that isn't built

Each worker lists here what it left out and why.

- **The phone's shell (#643).** Collections' "recently played", which reads History's plays (#642), isn't built yet.
- **"edit tags" on the selection's bar (#640).** Tag write-back edits one file or one node at a time (`POST /tag-writes`), and no editor takes a set of tracks, so the bar has play, add to queue and add to playlist, and the phone's has play next in its more.
- **A credits row's count from the person's totals (#637).** The album and track credits tabs still count the tracks of that album, or nothing on a track. The totals would take a `/works` request per row, so they wait for `/credits` to carry them.

---

## Legato v2

The idea is unchanged: the graph runs edge to edge and everything floats over it in glass. What changed is hierarchy. v1 put everything at one visual weight, in too much low-contrast grey; v2 gives the app a type ramp, three ink steps, one accent, and cover colour as a real material.

### Tokens

`src/styles/tokens.css` holds them, per theme. The roles:

- **Surfaces:** `canvas`, `surface` (glass, always behind `blur(22px) saturate(140%)` — the `glass` utility in `index.css`), `solid` (the search palette, and glass's no-blur fallback), `raised` (an active segment), `sunken` (a segmented track, an input well).
- **Lines and washes:** `line` (hairlines, panel borders), `line-strong` (chip borders), `wash` (hover, cards), `wash-2` (selected, secondary buttons).
- **Text:** `ink`, `ink-2`, `ink-3`, each clearing WCAG AA (4.5:1) on canvas and on a panel in both themes. `ink-3` is the one that's close: 4.9:1 on canvas and 4.5:1 on the solid surface on ink, 4.5:1 and 5.4:1 on paper. Until 2026-11-30 it was `#74797c` and `#7d766d`, which its comment called 4.5:1 and which measured 4.3:1 on canvas and 3.9:1 on a panel on ink, and 3.6:1 on paper's canvas. Text is never alpha-muted: a quieter line is `ink-2` or `ink-3`.
- **Accent:** `accent` is solid (accent text, rings, focus, the map's selection ring). `--accent-fill` is the legato.fm gradient (primary buttons, play, a switch that's on, progress). Text on the gradient is always the dark `on-accent`; white fails contrast on its blue end. Paper darkens the solid accent to `#7d38b0`, because `#bf68eb` can't carry text on paper.
- **Status:** `ok`, `warn`, `bad`. The only place hue carries meaning outside the map, and always next to words that say the same thing.
- **Map:** `edge` (every unfocused edge), `node-artist/release/recording/credit`, `halo` (the stroke behind a map label), `--map-glow`.

The pre-v2 names (`muted`, `hairline`, `control`, `inset`, …) are aliases onto these roles, kept until nothing reads them.

### Type

Rubik for every word, music titles included — the v1 rule that titles were mono is retired. Sometype Mono for numbers, durations, counts, formats, paths and IDs, always tabular (the `mono` utility). The large stat figures in Health and node details are Rubik with tabular figures. The ramp is `text-display` 30/36, `text-title` 20/26, `text-heading` 15/20, `text-body` 14/20, `text-secondary` 13/18, `text-small` 12/16, `text-label` 12/16 500 +0.02em, `text-mono` 12/16; each utility sets size, line height, weight and tracking together. Sentence case for headings, lowercase for labels and control text.

### Geometry

Radii: the phone's sheets 28 (top corners only, `--radius-sheet`), panel 20, rail and popovers 18, card 14, control 10, cover art 6 (4 on a 36px thumbnail, 10 on a hero). Covers now have a radius and a 1px inset edge (`--shadow-art-edge`); the art itself is still never tinted or filtered.

The shell floats 12px in from every edge: a 56px rail, a 320px left panel beside it, a 360px right panel, a 72px player. The capsule, player and search palette centre on the free space between the left and right occupancy, not on the window. `src/shell/layout.ts` does that arithmetic once, for the shell and for the map's camera.

### Shell

- **Rail:** Collections (favourites, playlists, import), Library health (database inspector, tag manager, maintenance worklists), then the connection indicator, Settings and the avatar. Seven destinations became three; map settings moved onto the map.
- **The avatar** (#470) is the user's picture in a 30px circle, or their initials on `raised` when there isn't one, drawn inside a rail button's 40px square so it lights the same way. It opens the **Account** panel: an account card with a 64px picture, the name over the role, "upload picture" (or "change picture" and "remove"), the name in a text field that saves on Enter or blur, the server with "change server", and "sign out"; then the legato.fm card (sign-in, linking this server, devices). Both cards used to sit at the foot of Settings. The picture is one the user uploaded, else the server's copy of the Google or GitHub picture legato.fm sent, which the card says ("picture from legato.fm"). A device never loads that picture from Google or GitHub (`src/auth/AccountAvatar.tsx`, `src/panels/AccountSettings.tsx`).
- **Capsule:** the map/library switch and the way into search (⌘K/Ctrl-K from anywhere, or `/`).
- **Update pill:** a newer legato-server release (#110) hangs `--spacing-sm` under the capsule, centred on its axis, so it covers neither the switch nor search: "legato-server 0.1.0 is available for raspberrypi — run legato update", with an × that hides that release on this device until the server offers a newer one (#405). It names the server by its name, else its short id. It's no wider than the palette, nor than the free space between the panels less the capsule's 24px margins, but never narrower than the capsule, and it wraps inside that rather than run under a panel, which draws over it (`underCapsuleWidth`, `src/shell/layout.ts`, #424). It takes no room, so in the library at narrow widths it can cover the top of the "Library" title until it's dismissed, and it fades with the capsule while search is open. Before #405 it sat over the capsule itself.
  The desktop app's own update (#129) takes the same place, once the release has downloaded in the background: "Legato 0.3.0 is available — restart to update", the action a button drawn like the server pill's link, with a tooltip saying the server restarts too (`src/shell/DesktopUpdatePill.tsx`). Nothing restarts without that click, because restarting stops the server phones are playing from. While it restarts the button reads "restarting…". A `.deb`, which its package manager updates, says "download the latest release" instead, linking to the release, and so does an update that didn't install ("Legato 0.3.0 didn't install"). Its × hides that release on this device until a newer one. Switching off Settings → updates → check (#497) takes it away too: off means no update talk at all, as the server's own setting does. The switch is its own group after serving, a switch over a note saying what the check sends GitHub, kept per install like keep-awake; with `LEGATO_UPDATE_CHECK=off` set it shows off and disabled, and says why. The place holds one release pill, and the app's own goes first: the app's own server never offers a server update (its install channel is `desktop`), so the two only meet when the app is connected to a server elsewhere, whose pill shows once the app's is dismissed or installed.
- **Out-of-date notice:** while the connected server is too old for this client (#193), "legato-server on raspberrypi (0.0.9, e7fb903) is out of date — update the server" hangs in the same place, above the release pill, `--spacing-sm` under the capsule and `--spacing-sm` over the pill, on the same axis (`src/shell/UnderCapsule.tsx`, #424). It can't be dismissed and takes no clicks, and it fades with the capsule while search is open. It wins over the server's own release pill, which isn't offered while the server is that old. It doesn't hold back the app's own update, which stacks under it: only that server's owner can clear the notice, and the pill is the only place the app's update installs from. It wraps, centred, inside the same width as the pill: at the desktop app's narrowest window with both panels open, that's the capsule's 276px, three lines over the library's header, whose controls still take clicks through it. Where there's no capsule (the phone, the "loading library…" screen) it stays at the top of the window, centred. Before #424 it stayed there on the desktop too, over the capsule, and hid the map/library switch's labels and part of search. The connect screen covers it, as it always has: that screen is opaque and over everything. The sign-in screens never show it, since an out-of-date server has no sign-in to show.
- **Right panel:** now playing (up next, lyrics, details) or node details. It replaces the full-screen inspector modal, so the map stays visible. One right panel at a time; Escape closes it, then clears the selection, then closes the left panel. On now playing's lyrics tab the lyrics scroll on their own, under the compact header, the actions and the tabs, which stay put (#445). Synced lyrics follow the song: the sung line sits a third of the way down the visible lyrics, each new line gliding there (a jump under reduced motion), with room after the last line so the end of the song gets there too. A pause in the song holds still like a line. Someone who scrolls away to read ahead or back is left alone until they scroll the sung line back near its place, or until four seconds after their last scroll (`src/panels/useLyricsFollow.ts`). Before #445 the follow only scrolled the line just into view, so it sat on the bottom edge, and on the desktop it scrolled the whole panel. A node's details head with its title over who it's by, and a track's read "Artist · Album", each a link that opens that node, as now playing's own line does (#451). Before that the album was only a chip in the overview's connections, after up to seven credits.
- **Player:** replaces the 514×121 dock. It takes a wash of the playing cover's colour from its left edge. The waveform is the server's existing loudness envelope (`/files/:id/peaks`), and a seeded shape stands in until it arrives. With nothing loaded, it's an idle pill with "Shuffle library", which queues up to 500 random tracks from the library. The pill sits where the bar would, inside its width.
- **The player's cover** opens and closes now playing, as the `info` button at the bar's right does, with the same pressed state, because the cover is what people reach for first (#449). Its name and tooltip say which way it goes: "Show now playing", "Hide now playing". It keeps its look at rest, with no outline but the keyboard's focus ring. On hover the `wash` the bar's other controls take shows 4px out around it, not over it, so the art is never tinted and the hover's corners come out at the controls' 10px.
- **The player's title and artist** are links (#451). The title opens the playing track's details, underlined on hover, and the artist line goes to the artist, stepping from ink-2 to ink, as now playing's own line does. Once the title column has given way, both stay as text for screen readers rather than links nobody can see.

#### The connection indicator

Plan 03 asks for a small, always-visible status naming the path to the server, with the stream quality, explained on hover or tap (#118). It's a button in the rail, above Settings, because the rail is the one part of the shell that's always on screen. The capsule and the player each give way part by part as the stage narrows, and the player goes away when nothing is loaded. The button is drawn like the rail's other buttons (`src/shell/railButton.ts`), and its glyph names the path: `computer` for this computer, `home` for the home network, `cloud` for through legato.fm, and `globe` for a custom address, such as a domain. The home network takes in what reaches a server at home from anywhere: a dotless name like `musicbox`, and a Tailscale address or `*.ts.net` name (`isHomeHost`, `src/connect/serverPath.ts`), so those stream the original too. Its tooltip, which is also its accessible name, adds the quality: "Home network · original", "Through legato.fm · Opus 160 kbps". The desktop app plays files from disk, and streams the original of one that isn't on the computer (#185), so it always says original, and the popover says which.

**Away from home in the indicator (#495).** A Tailscale address is the home path wherever the device is, so on its own the indicator would say "Home network" on a train. While the server's answer for this device is `away` (#412, "Away from home" below), the glyph is `globe` and the name is "Away from home · original" (or whatever the quality is), whatever the path. The popover's heading says "Away from home", its sentence "Connected to {server} over Tailscale, from outside your home network." (the phone's Away from home note), and the quality's reason, when nothing else has moved the ladder, "the same as at home" in place of "the default on your home network". A drop, standard while away and a Settings pick keep their own reasons. At home, and while the answer is `don't know`, nothing changes. It follows the answer, not the trip: the answer turns `don't know` while the path is idle or relayed through DERP, and the indicator goes back to "Home network" until it's `away` again. The desktop app never asks for the answer, so it never says away (`placeLabel` and `pathSentence` in `src/connect/describeConnection.ts`).

A click or tap opens a popover with the path as its heading, then one sentence on what the path means, the server's address in mono where it's the server's own, and one sentence on the quality and why. That why is the path's default, the pick in Settings, or a step down after the connection dropped. While a drop or a new pick has moved the ladder, the popover tells the playing track apart from the next one. A line says when this device never uses the relay, and a `settings` link opens Settings. The words are in `src/connect/describeConnection.ts`.

It follows the connection-path store (`src/connect/connectionPath.ts`) and the quality ladder's state, so it changes the moment either does: a new track, a drop, a new pick, or a move to another path. The popover reads the server's name and the pin as it opens. "Never use the relay" is a switch in Settings, kept per device like the stream quality. Both layouts offer it everywhere, a page a server served included: since #365 that page can take its own server's route through legato.fm, and the pin keeps it at the server's own address (#391).

#### The player as it narrows

The player is as wide as the free space less 48px, up to 720. As that shrinks, its parts give way in a fixed order, each at the bar width where it stops fitting (#293):

| Bar under | What goes | Window under, both panels open |
|---|---|---|
| 614px | The title column drops to 112px and the waveform to 24 bars (compact) | 1438px |
| 470px | The title column. The cover still says what's playing, and the title stays for screen readers | 1294px |
| 344px | Queue and volume | 1168px |
| 264px | The cover | 1088px |
| 202px | Shuffle, repeat and the scrubber | 1026px |

Previous, play/pause and next never go. With the bar's border and padding they need 134px, and the bar stops narrowing there. The desktop app's narrowest window (1100) with both panels open gives a 276px bar: the cover, the whole transport and the waveform, with nothing clipped.

The order keeps what controls playback longest and drops what's said or reachable elsewhere first. The cover opens now playing at every width it shows at, so from 344px down to 264 it's the bar's one way there, once the queue button has gone (#449). The title is in the now-playing panel, which is usually what's open beside a narrow bar. Closing a panel brings everything back. The waveform is the first thing to narrow, from 56 bars to 24, but after that it costs no width of its own, because it sits under the transport. So it goes last, with shuffle and repeat. A playback problem's message and its one action replace the scrubber at every width, and still fit under previous, play and next.

Only a browser goes narrower than 958px with both panels open. There, the bar holds at 134px and its margins close up. Under 910px it floats over the panels' inner edges, staying inside the window, rather than letting play/pause shrink away. The alternatives were closing a panel for the user, or stopping the right panel above the player again, which #288 removed.

The handoff puts the compact switch at 600px. Its 56 bars at their 1px minimum with 2px gaps only fit from 614, and between the two the waveform ran 6px into the duration, so compact starts at 614. `src/shell/layout.ts` works every threshold out from the parts' sizes (`playerContentWidth`).

#### The idle pill as it narrows

With nothing loaded, the idle pill takes the bar's place. It centres where the bar would (`playerCx`) and is never wider than the bar would be, so it follows the same free space and the same 134px floor (#308). It hugs its content, on one line, and its parts give way in this order:

| Bar under | What goes | Window under, both panels open |
|---|---|---|
| 328px | The space keycap. The button's tooltip says space instead | 1152px |
| 272px | "Nothing playing". The button alone says it | 1096px |
| 156px | The button's label. Its icon stays in a round pill, named in the tooltip and for screen readers | 980px |

The button stays one element at every width, so a keyboard user's focus stays on it as the pill narrows. Its tooltip, "Shuffle library" with space, shows once the keycap has gone. Beside the keycap it would only repeat the pill.

At the desktop app's narrowest window with both panels open, the bar would be 276px, and the pill shows "Nothing playing" and the button inside it, clear of both panels. Before #308 the pill was a fixed 324px on the free space's centre: at 1100 it touched the left panel, and in a narrower browser window it overlapped both.

#### The capsule as it narrows

The capsule is as wide as the free space less 48px, up to 520. Its parts give way the same way, at the capsule width where each stops fitting (#308):

| Capsule under | What goes | Window under, both panels open |
|---|---|---|
| 490px | The placeholder shortens to "Search" | 1314px |
| 364px | The keycap. ⌘K/Ctrl-K and `/` still open search | 1188px |
| 303px | "Search". The magnifier stays | 1127px |
| 247px | The switch's "map" and "library". Their icons stay, and each label moves into its tab's tooltip and stays for screen readers | 1071px |

The switch and the search button never go. With the switch's icons and the magnifier the capsule needs 135px, and it stops narrowing there. Under 959px with both panels open its margins close up, and under 911px it floats over the panels' inner edges, inside the window, as the bar does. At 1100 with both panels open it's 276px, the labelled switch and the magnifier. The search palette opens over the capsule wherever it sits, and moves off it only as far as the window makes it.

The words go before the switch's labels because a magnifier needs no caption, and the map and library icons are Legato's own. The keycap is counted at its "Ctrl K" width, the wider of the two, so the thresholds are the same on every platform and a Mac's "⌘K" has some slack.

Unlike the bar's, most of the capsule's and the pill's widths are text, so they're measured rather than added up: in Chromium, with the self-hosted fonts, rounded up to the next pixel (`src/shell/capsuleGeometry.ts`, `src/shell/playerGeometry.ts`). Changing a label or a font means measuring again. Another engine, or a fallback font before Rubik loads, can draw a label a little wider, so every set of parts with text in it keeps 3px to spare. Both pills also clip to their own width, as the bar does, so anything wider still is cut off at the edge rather than spilling out. The padding, gaps and icons around the text are the shared controls' own (Tabs, Button and Kbd). `src/shell/controlGeometry.ts` copies them for the arithmetic, and the shell's specs check each copy against the class it's drawn with.

### The map

Nodes are dots, sized and toned by type. Covers at node size made the map a mosaic rather than a graph; cover colour comes back as each artist cluster's glow, the average of its records' thumbnails, computed client-side (`src/ui/coverColor.ts`). A cluster is an artist, its tracks (by first credit) and its records (by a majority of their tracks) — `src/canvas/clusters.ts`.

Selecting a node focuses its cluster and flies the camera to frame it, landing the node where its 340px card has room. Out-of-focus nodes drop to 30% (mixed toward the canvas, since sigma's node program can't composite alpha), their labels to 45%, other edges to 60%, other glows to 35%. The focused cluster's edges take their type colours. With nothing selected, a held hover focuses the hovered node's neighbours; a selection always wins over a hover.

Labels: artists 13/500 ink, credits 11/400 ink-3, and the focused cluster's records 11/400 ink-2, all over a 4px halo. The map options' "Artist labels" and "People labels" switches turn the first two off while their nodes stay on the map (#467); a phone's selected node keeps its label either way, since it has no card to name it. Three decisions the mock didn't have to make, because its nine artists never collide:

- **Labels are placed greedily per frame,** focused first, then artists before credits before records, bigger dots first. A label that would overlap one already placed is skipped. "Artists are always labelled" holds wherever there's room, and zooming in reveals the rest. A real library's featured-only artists cluster tightly around the people they featured with.
- **A glow's radius is capped by its cluster's extent.** The v2 formula, `min(w,h) × (0.08 + size × 0.012)`, alone turns two hundred artists into one wash.
- **Edges thin as you zoom out, and hold their width as you zoom in.** v2's flat 0.6px at 11% alpha can't be seen on paper, least of all at the overview, where every edge is on screen at once. Width follows the camera ratio instead (`src/canvas/edgeWidth.ts`): 1.3px framing the whole map and at every zoom closer in, thinning by the fourth root of the zoom past the overview to a 0.8px floor. The dots grow and shrink by the square root, so up close the edges stay visible beside bigger dots without a focused cluster's turning into ribbons, and far out the map reads as the overview in miniature rather than a knot. Every step stays under v1's 1.7px. A focused cluster's edges draw a third wider. The map options' line width (#467) scales the whole rule, floor and focused edges included, under a setting of its own (`edgeWidthScale`, 0.5× to 3×). The old "links › thickness" setting isn't read any more: no control has written it since v2, and a value a library set long ago would otherwise change its edges under it.

The layout is kept (#274). The map promises this much:

- **The same library opens the same way.** Each time the physics settles, the client saves where every node came to rest. A visit that finds every node at a saved spot shows them there and runs no physics, so the map, and the labels that fit on it, match the last visit exactly.
- **A small scan moves only what it touched.** New tracks start beside the record and artist they join, and only nodes within two links of a change move while it settles. The rest of the map holds still. A new artist with nothing on the map yet starts at its seed.
- **A drag beats anything automatic.** A drag is saved where it's dropped. Physics may carry the node on from there (#46), and it reopens where it came to rest. Lock layout freezes the physics, so nothing moves or saves until it's unlocked.
- **Rebuild map is the fresh start.** It clears every saved spot and drag, and the map settles again from new seeds.

**A new map stays in frame while it takes shape.** A map that fills from seeds is framed to them as it arrives, and the physics then carries it somewhere else. So until it has settled for the first time, and for as long as a first scan is still adding to it, the frame follows the map, easing a share of the way each tick (`src/canvas/followBuild.ts`). It stops for good the moment the camera moves: a pan, a zoom, a selection flying to a node, the fit button. It never starts on a map that opened on its saved layout. With reduced motion the frame holds still and each settle places it in one step. Before this, a 92-album library sat half off the window, off centre, for about ten seconds.

It doesn't promise that a drag or a force slider leaves the rest of the map alone: both move everything, as live physics does, and the result is what's kept. Two clients on one server both save, and the last to settle wins.

**The map options are the library's, not the device's (#467).** The popover on the desktop (the toolbar's sliders button) and the sheet on a phone hold the same options from the same settings (`src/panels/mapOptionSettings.ts`): the layout preset, the show chips (artists, albums, tracks, then people by role), five switches (artist labels, people labels, colour lines by type, keep lines clear, lock layout) and five sliders. Spacing and the pull of related music are the presets' repel and link forces; gravity is the pull toward the middle, which every preset holds at 0.03, so moving any of the three off a preset leaves none selected. Dot size scales every kind of node together, writing each type's multiplier at once, and line width scales the edges. Dot size and line width only change what's drawn, so moving them never starts the physics. Restore defaults puts all of it back in one write.

**People are shown by role (#592).** Under the three kinds sits a "people" row of six chips: producers, engineers, mixers, mastering, players and others (arrangers, conductors, remixers, DJ mixers), each its own setting (`PEOPLE`, `src/panels/mapShow.ts`). A person is drawn while any role they hold is on; someone who is also an artist of yours is one artist node (#273) and follows the artists chip. A hidden person is out of the physics too. Every credited person has a place on the map, where before only producers and engineers did, and the client reads each person's roles from the lines the graph already sends.

A first map shows the library's own music: artists, albums and tracks on, every role off, and the lines coloured by type. That's the decision of 2026-12-02 (#592), from a tester who wanted a chip per role, and it reverses #549, which had put the one people chip on for a first map. A map from before keeps what it showed: people on becomes producers and engineers on, the only people it ever drew, and people off becomes every role off (migration 0061). Under the switches sits the key to the line colours, "a track's lines lead to its": artist, album, guest or bandmate, producer, engineer, and a grey row naming whichever of mixer, mastering engineer, player, arranger, conductor, remixer or DJ mixer the map is drawing (`MAP_LINES`, `drawnLines`). It names only lines the map can draw, worked out from the graph: a first map names no person's line, except a producer line to an artist of yours, which is drawn with every role off. It's a 14×2px line per colour in two columns on the desktop and 16×3px on a phone, in ink-2, following a colour the library saved from the old picker; the grey row takes both columns. It lists the colours the map draws, not the link types: a band member's line borrows a guest's green, and every person without a colour of their own shares the fallback, which the key draws in ink-3 because the map's own 12% grey can't be seen at that size. Every write is broadcast (`settings:changed`), and a device open on the same library applies a change to the map's settings as it arrives, so a phone can tune the map a desktop is showing, and the other way round. The rest of the settings still wait for a reload: the map/library switch or repeat changing on one screen because someone moved it on another would be a surprise.

### The library

The map's other view of the same music (#126's switch, now in the capsule), laid out from `LibraryStageV2`, the handoff's library frame, whose README "Library" section is the spec. #263 measured the frame in a browser and matched the build to it at 1440 × 1024. Where they disagreed, the frame won: the shelf's captions, the header controls' height, the chevrons, the table header's hairline.

**The stage sits between the panels, not under them.** The library takes the free space between the shell's left and right occupancy (`src/shell/layout.ts`, the same numbers the capsule and player centre on), never the whole window. A panel opening narrows the stage and the grid reflows to fewer columns, so nothing starts under glass. The map can leave content under a panel because a node can be panned out from under it. A grid that fills from the left edge can't: before v2, with the left panel open, the first column was always behind it (#263). Rows still scroll up under the capsule and fade out under the player, which is the layering the app is built on; what's protected is where things come to rest. The reflow isn't animated, because the panel's arrival is already the interaction's one movement. #263 checked it at 1280, 1440 and 2560 wide, with the left panel, the right panel and both open, in ink and paper, and nothing sat under a panel on first paint. At 1280 with both open the stage is 504px wide, the header's controls wrap under the title, and the grid holds two columns, as the frame's 1280 window draws it.

**Geometry.** What the grid and table share, and what their virtualisers compute with, is a `--library-*` token in `tokens.css`, measured from the frame:

| Token | Value | What it is |
|---|---|---|
| `--library-cell-min` | 168px | The narrowest a grid cover gets. The grid is `repeat(auto-fill, minmax(168px, 1fr))`: as many columns as fit, sharing what's left |
| `--library-column-gap` | 24px | Between grid columns |
| `--library-row-gap` | 28px | Between grid rows |
| `--library-shelf-cover` | 148px | A "Recently added" cover, which doesn't flex |
| `--library-shelf-gap` | 20px | Between shelf covers |
| `--library-track-row` | 48px | A track row |

The virtualisers read these back from the computed style (`src/library/tokens.ts`) rather than keeping a second copy. Everything else is layout inside one component, so it stays there as a commented constant that cites the frame: the stage's 88px top inset (the capsule's 60px plus 28px) and 32px sides, the 120px fade, 28px from the header to the shelf or grid and 24px to the table, 12px from a heading to its covers, 32px from the shelf to "All albums" and 14px from there to the grid, a cell's 10px gap, 20px title line and 16px artist line, and the table's 32px header over a hairline and 36px covers. The table's columns are layout arithmetic too, in `src/library/trackColumns.ts`, because which of them show depends on its width (below).

The table keeps the frame's 48px rows rather than v1's 33px `--spacing-row`: a 36px cover needs the room, and 33px was a panel list's pitch, never a table's.

**Header.** "Library" in display over the counts (secondary), with the albums/artists/tracks segmented control and the sort pill on the right. The segments are 30px in the control's 2px well, 34px overall, level with the 34px pill beside them (`Tabs` size `md`). The pill names the order ("artist A–Z") beside a 16px chevron. The header stays in every state, as the frame keeps it; its counts line reads "Loading…" or "Nothing here yet" while there's nothing to count. The counts are `GET /stats`'s, the numbers Library health shows, counted on the server over the whole library. They used to be counted from the map's graph, which stops at 5,000 nodes, so a 30,000-album library read "455 albums · 0 artists" (#302). The artist count is the Artists tab's own rule, below, so the header and the tab always agree. The counts show as soon as `/stats` answers, without waiting for the map's graph. The header and the Artists tab fetch again together when the library changes, which the server says with `library:changed`: after each recompute (a scan's, an artist-credit split's, a folder removed), after a merge, and once for the matches an enrichment drain folds together. A burst of those is coalesced into one fetch, made at most 10 s after the first. Nothing else fetches them again: a scan's per-file events and the enrichment worker's per-job ones don't count, since the albums and artists only change at a recompute. If `/stats` doesn't answer at first, the header reads "Loading…" and asks again after 1, 2, 4… s, then every 30 s.

**Albums.** A "Recently added" shelf, then "All albums" with its mono count, then the grid. The shelf is one row of 148px covers, clipped rather than scrolled. It asks for as many of the newest albums as its width holds, counting the one the edge cuts, so it's full at any width. A shelf cover is captioned with the title and the artist, 8px under it; a grid cover with the title and "Artist · Year", 10px under. "see all" switches the grid to newest-first rather than opening another view. On hover a cover lifts 3px into `--shadow-panel`, and a 40px play button shows 10px in from its corner.

**Artists.** The frame doesn't draw this layout. It reuses the albums grid's tokens and rhythm with round photos, because on the map a circle is an artist and a square a record. It lists every artist with records of its own: the primary artist of at least one album, by the rule the map's clusters use (each track with a file goes to its first credit that is an artist, each record to whoever most of its tracks went to). An artist only ever featured, or credited second, is left out, because their name would lead nowhere (#276). The rule lives on the server (`LIBRARY_ARTISTS` in `server/src/routes/library.ts`), where `GET /library/artists` pages through it and `GET /stats` counts it. The grid is virtualised and paged exactly as the albums grid is (`CoverGrid`, `useLibraryPage`), since a large library's artists run to thousands.

**Tracks.** The header row is label style over a hairline. The sorted column is ink with a 14px chevron, and clicking it again flips the order. Rows have `--radius-control` corners and a 36px cover at `--radius-art-sm`. The `#` column is the row's play control: the mono number in ink-3 at rest, a play glyph on hover or focus, and on the playing row the accent equaliser, with the row in `--color-wash-2` and its title in the accent. The format is a mono 10px badge on a `--color-line-strong` hairline. The time column's duration swaps for add to playlist on hover or focus (#447; "Adding to a playlist", below).

The frame's columns are `36px 40px 3fr 2fr 2fr 64px 56px 92px` (#, cover, title, artist, album, time, format, added), 14px apart and 12px in from each end. The `fr` columns are `minmax(0, …)`, so a long title truncates instead of widening its column. The frame draws them on a 992px stage. Narrower, the fixed columns take nearly everything: at 1280 with both panels open, title, artist and album would share about 30px. So the table gives way in a set order, as the player does: added, then format, then album. A column drops only when the title column would otherwise go under 150px, about eighteen characters of a title, with artist and album at 100px beside it. That one minimum and the frame's widths give every drop point. With all eight columns, the title reaches 150px at a table 760px wide: 24px of padding, 288px fixed, 98px of gaps and 350px across the 7 `fr`. Without added it's 654px (24 + 196 + 84 + 350), and without format as well 584px (24 + 140 + 70 + 350). Below that the table shows #, cover, title, artist and time, and nothing else drops. The column the table is sorted by never drops; the next one in the order goes instead, so the rows' order stays on screen, in that column's header as well as the sort pill. The header, the rows and their placeholders all take the same column list, so a label never sits over the wrong column.

**Sort.** Albums: artist, title, year, date added, recently played (derived from `plays` through the album's recordings). Tracks: title, artist, album, duration, format, date added. Artists: name, without regard to case or accents, so "Ólafur Arnalds" files among the O's. Albums open by artist and tracks by title, both A–Z, and a date starts newest first. Nulls (no year, never played) sort last in either direction (`orderClause` in `server/src/routes/library.ts`).

**States.** DESIGN.md's empty pattern as the v2 frames draw it: what's true as a heading, what to do in one sentence, centred 120px under the header, where the frame centres its own empty state.

- **Loading:** nothing for the first 400ms, then skeletons in the layout's exact shape. That's twelve cells (a cover, a 72% title line and a 48% artist line) fading from full to a quarter, or rows on the table's own columns. The same placeholders stand in for any cell or row whose page hasn't arrived yet while scrolling.
- **First run, with no folder yet:** the header over the frame's "Add your music" (three placeholder covers, one sentence, `Choose a folder`). On the map the same block sits on the bare stage, since the map has no header to keep.
- **Suggested folders on first run (#132):** between the sentence and the button, the folders the server found that look like a library, under "found on this computer" (the desktop app with its own server) or "found on the server". Each is a 52px row on `wash` at `--radius-card`, stepping to `wash-2` on hover: the folder's name over its path in mono ink-3 (the server's home written `~`), and the count on the right, "about 412 tracks", or "1,000+ tracks" where the count stopped at its cap or its time limit, so a floor never reads as a total. Music's and iTunes' media folders are named by their app ("Apple Music", "iTunes"), since "Media.localized" says nothing; every other folder by its own name. A row adds that folder exactly as the button would. With any on offer the button steps down to secondary and reads "Choose another folder"; with none it's the one primary way in, as before. A slow answer (a network share being counted) shows "looking for music…" after 400ms and nothing before. The server works the candidates out and counts them, because it's the server's disks that get scanned (`server/src/fs/suggest.ts`, `GET /fs/suggestions`): Music's and iTunes' media folders and `~/Music` on a Mac, the iTunes Media folder and `Music` on Windows, `~/Music`, the desktop's own music folder, `/mnt/*` and `/media/*/*` on Linux, and `/music` in Docker. Only a folder with audio in it is offered, six at most. The count stops at 1,000 files and at three seconds for the lot, so a NAS of 180,000 tracks costs about a hundred directory reads. On a phone the block centres between the map's controls and the sheet, and scrolls when the suggestions make it taller than that, rather than running under the sheet.
- **A folder, but nothing matched yet:** "Reading your library: Albums appear here as tracks are matched." while a scan runs. If the scan failed, "The scan stopped", its error and `Try again`, the map's own words for it. Otherwise, "No music found: Legato couldn't read anything in your folders. Check them in Settings."
- **A layout with nothing in it**, such as albums in a library whose files carry no album tags: "No albums yet: Tracks without an album tag are listed under tracks." Artists and tracks have their own.
- **No match:** since v2 the library has no filter, so nothing can filter it down to nothing. Search is the palette (⌘K), whose "No matches for …" state is drawn in `V2Search` and built in `SearchPalette.tsx`. Opening a result from the palette while the library is showing opens its details.

**Smooth at 30k albums.** Two mechanisms, from #126. DOM virtualisation (`@tanstack/react-virtual`) keeps the node count down whatever the scroll position. `useLibraryPage` keeps the network down: it sizes the scroll area from the first page's `total` and fetches 150 rows at a time as the visible range reaches them, so 30k rows are never shipped or parsed at once. Covers resolve per page, never for the whole table. A third mechanism came from #263: the virtualiser re-renders the grid or table on every scroll event, so covers and rows are memoised and take stable callbacks, and only the rows entering or leaving re-render. #263 measured all three on a synthetic library of 30,000 albums, 300,000 tracks and 3,000 artists, in headless Chrome at 1440 × 1024, scrolling 40,000px at 3,000px a second. Albums held 60fps with 4 of 835 frames over 20ms, and tracks with 1 of 841, against 64 of 778 and 59 of 783 before the memoising. After a jump anywhere in the list, the rows there fill in within about 0.6 seconds for albums and 1.4 for tracks. That run also found `GET /library/tracks` taking about 5.5 seconds a page at that size, because its count and its sort joined every track's first file, performer and album before counting or applying the limit. They now join only what they read: about 0.1 seconds for the count, and 0.1 to 2 seconds for the page depending on the sort. #302 measured the Artists tab the same way, on that library with 3,000 artists listed and 40 featured-only ones left out: 0 of about 860 frames over 20ms in each of three runs, and a jump anywhere fills in within about 0.06 seconds. The same run found `GET /stats` taking about 4.7 seconds, because its top artist and top album walked every edge looking for plays. They now start from the plays, and `/stats` answers in about 0.15 seconds. #383 timed `GET /library/tracks` again at that size: 0.2 to 3.4 seconds a page depending on the sort, and 4 to 6 seconds with a search, because each track's artist, album and format were still worked out from its edges and files before anything could be sorted. Each track carries them now (migration 0054, written at each recompute), and each sort walks an index in its own order only as far as the page asked for: under 50 milliseconds for every sort at every offset, 20 to 60 for a search, and up to about 350 for one that matches nearly every track. An albums page no longer reads every play unless it's sorted by recently played, and that sort's aggregation takes about 60 milliseconds at 200,000 plays, against 0.3 to 1.5 seconds before.

**Opening and playing.** A click on a cover, row or artist opens its details in the right panel, since there's no node card off the map. A cover's play button plays the album, and the `#` column plays the track. In the tracks table the artist's and the album's names are links to that artist or album, ink on hover and underlined (#451). Each link is only as wide as its name, so a click anywhere else in the row, the rest of those cells included, still opens the track.

Still open: switching back to the map doesn't fly the camera to what was opened in the library. The selection carries over, but `flyToNode` does nothing while the map is unmounted. The frame doesn't cover it, so it stays a follow-up.

### Adding to a playlist

The `+` opens the playlist picker (`src/panels/AddToPlaylistButton.tsx`): the playlists, newest change first, and a field that makes a new one and adds to it. It was only on a track's own header, its map card and now playing; since #447 and #448 it's wherever a track or an album is picked from.

- **Desktop track rows.** Every row in an album's (or a producer's) track list in node details, the library's tracks table, search's track results and a playlist page has it. It sits where the duration does, and hover or keyboard focus anywhere in the row swaps the duration for it, the way up next's rows swap theirs for their controls. A keyboard reaches it by tabbing on from the row's play control, whose focus is what shows it. The duration and the button share one grid cell (`RowAddToPlaylist`), so the column is as wide as the wider of the two and nothing in the row moves when they swap. A playlist page's rows already swapped the duration for move up, move down and remove; the `+` leads that group. While a row's picker is open, its button stays, since the picker has the focus then and the pointer may have left the row.
- **The search palette** keeps the focus in its field and moves a cursor through the rows, so there the `+` belongs to the cursor's row: a track under the pointer or the arrow keys shows it at the row's end, beside the `↵`, and a track that's the top result has it beside play and open. *Superseded by Legato v4's one-column palette ("Commands in search"): the top result is a 64px row, and its `+` and `⋯` sit before its play circle while the cursor is on it; there's no "open" button, since the row itself opens.* `⌥↵` (Alt ↵ off a Mac) opens it from the keyboard, beside the palette's other keys in its footer, and the field takes the focus back when the picker closes.
- **Albums.** An album's article header and its map card have the `+` too (named "Add album to playlist"), and so does the phone's "More" for a record. It adds every track on the album in disc and track order, the tracklist's order, which is what playing it uses. They go in one request (`POST /playlists/:id/tracks` with `{ nodeIds }`), in one transaction with one `playlist:tracks-changed`, so a failure leaves none of the album behind and an open playlist page reloads once.
- **What the picker says.** The playlist's row says "added" for a track, or how many went in for an album ("added 9 tracks"), and a screen reader hears the whole of it ("Added 9 tracks to Road trip"). It closes half a second after a track lands, and 1.2 s after an album, which has more to read. An add that fails says "not added" on the row and leaves the picker open. Before #447 it said "added" as the request left, whether or not it landed.
- **A track that's already there goes in again.** That's a decision, not an accident: a playlist is an ordered list that may repeat a track (0022's migration says so: a DJ set replays one), and a single add has never checked. An album added to a playlist that already has some of its tracks adds all of them, so the album plays through in order where it was added, and the count in the picker is always the album's. Skipping the duplicates instead would make "add album" mean something different each time and leave holes in the album's order. A repeat comes out with the row's remove on the playlist page.
- **The phone has no hover**, so a track row there takes a press and hold instead (`src/phone/trackHold.ts`): held still for up next's 350 ms, with up next's slop (`LONG_PRESS_MS`, `holdBroken`), it opens the row's menu: play next, add to queue, add to playlist and go to album, the row menu every track has ("Queueing from a row", below) in node detail's 44px rows, hanging from the row, which takes `--color-wash-2` while it's open (`TrackHoldMenu.tsx`). Add to playlist turns the menu into the same picker. A quick tap does what it did, and a finger that moves first scrolls the list or drags the sheet; once the menu is open, the rest of that touch moves neither, and the click it ends in doesn't play the row. Album and person track lists in node detail, the library's tracks tab and search's tracks (the top result too, when it's a track) all take it. An album's own track list leaves go to album out, since that's where it is; a producer's list doesn't know its tracks' albums, so the menu asks the track as it opens. Up next keeps its own hold, which lifts the row to drag it.

### Queueing from a row (#588)

Every track and album row has one menu, `src/ui/Menu.tsx`: **play next**, **add to queue**, **add to playlist** and, where it has one, **copy MusicBrainz ID** (#589), the items named once in `src/panels/musicActions.tsx`, so the next thing a row can do is a line added there and every list has it. On the desktop it's on the library's tracks table and albums grid, an album's tracklist (and a person's) in node details, a playlist's page, search's tracks and albums, and an album's own header, as `⋯` beside its `+`.

- **Opening it.** A right-click anywhere on the row opens it at the pointer, with nothing highlighted, and the browser's or webview's own menu never shows. The row's `⋯` opens it under the button on the first item: in a track row the duration swaps for `+` and `⋯` together on hover or focus, an album's cover shows `⋯` on glass 10px in from its bottom-left corner, level with the play button in the other, and the menu hangs from the button's left edge there. Shift+F10 or the Menu key on anything focused in a row opens it from the keyboard; in the search palette, where the focus stays in the field, they open the cursor's row.
- **Inside it.** ↑ and ↓ move through the items and wrap, Home and End go to the ends, a letter goes to the next item starting with it, Enter or Space picks one, Escape or Tab closes it, and the focus goes back where it was (the field, in the palette). The highlight is the `wash`, the pointer's or the keyboard's, with no focus ring round each item. Add to playlist turns the menu into the playlist picker, as the phone's menus always have.
- **What it does.** Play next puts the track, or the album's tracks in their order, directly after the playing track, which is also ahead of a shuffled remainder; add to queue puts them after everything. With nothing playing, both start them, as ⌘↵ in search always has. An album goes in as one batch, so the desktop app's engine rebuilds once, not once a track. A toast says what happened and to what: "playing next", "added to the queue" or "now playing", over the title, and an album's track count ("Night Ferry · 4 tracks"). Tracks whose file has gone are left out, and "couldn't queue" says so if none had one.
- **Copying a MusicBrainz ID (#589).** The ID is the one the details panel's metadata tab shows (`GET /nodes/:id/metadata`): a track's recording ID, an album's release ID, an artist's artist ID. The menu asks for it as it opens and adds the item last once it's there, so arriving it moves nothing; a row without one never shows it. An album MusicBrainz matched only to a release group has no ID to copy: that ID names every edition at once, where a tagger's album ID means the one release. The metadata tab's `mbid` row has a copy button (proicons `copy`, 26px, and 32px with a 44px target in the phone's sheet) after the ID, which keeps its full value on hover now the button truncates it. The toast is "MusicBrainz ID copied" over the ID in mono, so what's on the clipboard can be read before it's pasted. It copies through the Clipboard API where there is one, and by selecting the text and running the copy command where there isn't: a phone that opens the server at its LAN address over plain HTTP, which isn't a secure context (`src/ui/clipboard.ts`). Neither working says "couldn't copy" and where to select it instead.
- **The phone** has no right-click or hover: a hold opens the same menu at its 44px size, on a track (with go to album) or an album (the library's albums, search's albums and an artist's albums), and the node's "More" leads with the same three before edit tags and change cover. Toasts sit under the phone's status bar.

### Deleting, and the trash (#593)

Built from these rules and `src/ui`'s controls; its design pass is owed. Only the server's owner is offered any of it, and the server refuses anyone else.

- **Where.** **delete** is the last of `useMusicActions`' items before copy MusicBrainz ID (`src/panels/musicActions.tsx`), so every track row, album cover, search row and phone hold menu has it, and the phone node's **More** with them. The details panel's more menu is the same menu, so delete is there too (One details panel, above); v2's bin button beside edit tags went with v2's panel.
- **The confirmation** is a `Dialog` that answers nothing on the wash, the shell's one (`DeleteMusic.tsx`, mounted by `App.tsx` and `PhoneShell.tsx`), `min(440px, 100vw − 32px)` wide so it fits a 390px phone. "Delete {title}?", then one sentence: what leaves the library, how many files and how much space move to the trash, and that the trash keeps them for 30 days and Settings → library can put them back. Under it, in mono, what goes: an album's folder (with a line for the files that aren't music it takes along), or a track's file, or each file of a track the library shows once but holds more than one of, each with its size. cancel takes the focus. **delete** is the primary pill, not the no-undo one: a delete has undo. A library folder that can't be written says why in `bad`, as a `role="alert"` line, and the only button is close.
- **The toast** after a delete is "moved to the trash" over "{title} · {n} files · {size}", with **undo** for 10 seconds. Undo says "put back", or "couldn't put back" and why.
- **Settings → library → Trash**, last in the group: the total in mono, each item newest first with its title, "album by {artist} · deleted 3 days ago", and in mono "{n} files · {size} · goes for good in 27 days", with a small secondary **restore**; a note on where the trash is and when it empties; and **empty trash now**, which asks in an AlertDialog ("Empty the trash?", "{n} files · {size} will be removed from the disk for good. This can't be undone.") with the destructive **empty trash** (`TrashSettings.tsx`). On the phone a **Trash** row under library, with the total, pushes a Trash page: the same items as 52px rows with a 44px restore, then an **Empty trash now** row that asks the same (`src/phone/TrashPage.tsx`).
- **An item Legato won't empty (#615)**, because its record names a place that isn't safely inside the trash (a row from an old backup, or edited by hand), has neither "goes for good" nor restore. Under it, at the list's width: a warn dot and the server's sentence ("Legato's record puts it outside the trash, so Legato won't remove anything there or put it back."), the place on the disk in mono ink-3, and **take out of list**, secondary, which asks in an AlertDialog ("Take {title} out of the list?", "Its files stay where they are: nothing on the disk is removed or moved. Legato forgets it, with the plays and favourites it was keeping for a restore."). Emptying leaves it out of its count and says it stays; the toast after says how many were left on the disk and why, apart from those waiting for a drive that isn't connected. With only such items left there's no **empty trash now**. The phone draws the same under the item's row, with the 44px button.
- **Leaving at once.** The map fetches again on `trash:changed`, the Library on the `library:changed` that follows, open playlists on `playlist:tracks-changed`, and every device's queue drops the tracks: the one playing skips to the next still there, or stops (`usePlayback.ts`). Details showing what went close (the phone's go back).

### Library health's lists (#469)

**Possible duplicates** says what the two buttons do before anyone presses one: merge puts both files under one track and deletes no file, and keep both leaves two tracks. Each side shows its file's format, bitrate, sample rate, bit depth (read from the file's header when the card opens, since the scan doesn't keep it; lossy files have none) and size as whole mono facts that wrap between each other, then the path. The side that would play after a merge is marked "plays after a merge" by an accent dot, and a line under the pair says which and why. The rule is the one playback already used: the highest bitrate among the files on disk, and between equal or unknown bitrates the one Legato found first (`server/src/playbackFile.ts`, shared by `POST /queue/resolve` and `GET /hygiene/duplicates/:fileId`).

**Missing files (#666)** lists each file Legato can't find where it last saw it, and each file that won't decode: the track, "since" when or "won't decode", and the path in mono. A rescan reads a folder again, so a file that's back leaves the list; a file that's gone stays, because one that's only away (an unplugged drive) keeps its plays for when it's back. So under each missing file a line says whether its track still plays another copy, and the owner gets the way out that follows. **Forget**, small and secondary, takes a copy whose track has another file on the disk out of the library at once: its plays move to the copy playback picks, and nothing on the disk changes. On a track's only copy it's **Delete track**, which opens the track's own delete, where the file is "already gone". With two or more copies to forget, **Forget N missing copies** above the list asks first in an AlertDialog that names the count ("Forget 44 missing copies?", "… Nothing on the disk changes, and this can't be undone.", confirm "Forget 44"), and the toast after says how many went and how many were left because they're back on the disk or on a drive that isn't connected. A row Legato won't forget says why under it in `bad`. Under the list, each library folder a listed file is in (the deepest, matched a whole folder at a time) has **Rescan {folder}**, truncated to the list's width, which reads "Rescanning…" until the scan ends and says why under the buttons when it fails. A won't-decode error shows against the copy that failed, and leaves once every copy of its track on the disk has decoded. The phone's page is the same list.

**Metadata gaps** is a list of albums, not tracks. Each row is the album's cover, title, artist and plays, with its gaps summed on the right (a track missing two kinds counts twice), and opens to the kinds it's missing, a value for the whole album, where to look it up, and its tracks. The tracks with no album tag are one group, always last. The chips filter by kind and carry each kind's track count; BPM starts off, because a tempo is rarely tagged and it buried everything else, but it's still a chip. An artist search narrows the list to tracks crediting a matching artist, and the library's sort pill orders it by gaps or plays (most first) or by artist or album (A–Z). The server pages it, 50 albums at a time behind "Show more albums" and 100 tracks within an album, and counts every kind in one query, so the list never fetches every row. A value for the whole album goes on every one of its files missing that field: one dry run per file through `POST /tag-writes`, then one review that says each change and how many files it goes to, with "Write to N files" and discard. Only an album's own facts (label, release date, type) are offered for the album; a single track can still be filled on its own, BPM included, and that goes to Tag writes as before. The look-up links are MusicBrainz (the release page when a file's tag or a match gives the release id, otherwise a search), a Discogs search and Picard, which opens the release in a Picard running on this computer (`127.0.0.1:8000/openalbum`, Picard's default) or goes to Picard's site. They open in the browser; the desktop app's opener is allowed those four addresses, Apple's Music guide for the Apple Music import's download link (#133, below), and nothing else (`src-tauri/capabilities/default.json`).

**Your changes (#594, #595).** Under the gaps, Library health has a "your changes" group while there's anything in it, on the desktop and the phone: a Tag writes row counting the writes already written, each of which the list can revert, and "Split and joined artists", the artist lines decided by hand, each of which can be undone (below). Before this the list opened only from "needs attention", while a write waited for review, so once everything was written nothing led to the reverts the review and the release match both point to.

### Matching an album by hand (#594)

An album's metadata tab ends with "musicbrainz release": one sentence (paste the link of the release you have, and every track is matched from it; names stay as tagged), a field taking a release link or bare ID, and `Look up`, secondary, beside it (`AlbumReleaseMatch.tsx`). The phone's sheet draws the same at its 44px sizes. One MusicBrainz request answers with a review, which replaces the field until it's applied or cancelled:

- **The release** on `wash`: its title, then "artist · date · N discs · N tracks" in ink-2, then its ID in mono ink-3. "Replaces the release set by you, <title>" or "… MusicBrainz matched (<short ID>)" follows, with an accent dot, when the album has one.
- **matched**, counted: each placed track's number (`2-05` on a release of more than one disc), the file's title, and the release track's length in mono. A track the release titles otherwise says "as “<release title>” on the release" in ink-3 under it. The list runs in the release's order however each file was placed.
- **not matched**, with a warn dot: each file's title over the server's reason, in words ("Track 2 on the release is “Something” (3:02), and this file is “Because” (2:45)").
- **on the release, no file**: number, title and length in ink-3.
- One info line on what's written ("Writes MusicBrainz IDs to 13 FLAC files. You can revert from Library health."), then the files that can't take it, by reason, as the edit review's skipped files are drawn ("Writes nothing to 1 file": a WAV, whose match is kept in Legato alone).
- `Match N tracks` (primary) and `cancel`. Once applied, one line with an ok dot says what happened ("Matched 14 tracks from Abbey Road. MusicBrainz IDs written to 13 files; you can revert them from Library health."), and a warn dot and the file names when an ID didn't land.

The metadata tab's `mbid` row marks an ID matched by hand "set by you" where an automatic one says "MusicBrainz", and an album's row now shows the release ID its files are tagged with when nothing was matched. The Tag writes list names the ID fields in words ("MusicBrainz recording", "MusicBrainz album artists").

### One artist or several (#595)

An artist's metadata tab ends with "one artist or several" when a line joined by "," or "&" concerns it (`ArtistLineActions.tsx`), on the desktop and in the phone's sheet:

- **An artist named after a whole line** reads "Legato reads “<line>” as one artist. If it's several, split it." over `Split into…` (secondary). That swaps the section for "split into artists": one sentence on what a split does, a field per name, proposed at each joiner, each with a remove (×) while there are more than two, "add a name" as a link, and `Review split`.
- **An artist an automatic split made** reads "Legato split “<line>” into separate artists." over `This is one artist: <line>`, which truncates in its pill since the sentence has the line whole.
- **The review** says how many tracks on how many albums credit the line, then each artist it will credit on `wash`, its name over "already in your library" or "a new artist" and its tracks and albums, what it replaces when the line was decided before, and that nothing is written to the files. `Split into N artists` or `Keep as one artist` (primary) and `cancel`. A split retires the joined artist, so the panel opens the line's first artist; keeping a line whole opens the line's.
- Once decided, the section says so ("You kept … as one artist", "You split … by hand") and points to Library health, where **Split and joined artists** in "your changes" lists every decision ("Kept “Smith & Jones” as one artist", "Split “A & B” into A and B"), when it was made, and `Undo`. Undoing lets Legato's own rules decide the line again.

### Importing a Music library (#133)

Collections' import page takes Apple Music's Library.xml as well as an .m3u, so the "Import" entries in Collections' new menu and empty state lead to both (they read "Import .m3u" before). A Library.xml goes to its own steps on the same page, in the M3U import's shape: what Legato found, Import, then a report (`src/panels/AppleMusicImport.tsx`).

- **The preview** heads with the file and its count of music tracks (podcasts, videos and radio aside), then the M3U import's match bar in four segments, each counted under it: by location (ink), by artist and title (ink-2), in the cloud only (ink-3) and not found (`bad`). A library found under another folder, such as a copy on a NAS, gets the M3U import's moved-paths card, here "Found under another folder": Music's folder → the server's, and how many tracks it found. It's already applied rather than offered, because it's read off files whose last three path segments (artist, album, file) agree. "What comes over" lists the plays, and each playlist the person made with how many of its tracks were found, "empty", or "already imported" for one an earlier import brought over, which is left as it is. One ink-3 line says what replaces what: Music's counts replace an earlier import's, and Legato's own plays stay.
- **The report** lists the new playlists, each with Open, then the tracks only in the cloud and the ones not found, each list under one sentence on why and what to do. The cloud-only list carries Apple's "Add and download music on Mac" page, so a track that was never downloaded is never left out without a word (H9). Both lists go by artist and album, 500 at most, then "and N more".
- On a phone it's the collections tab's view, as the M3U import is, and the download link takes taps across 44px.

### The address a phone opens (#548)

legato.fm tells people to open the desktop app's address on their phone, and the app never showed it: Account says "on this computer", and the only address the app knows is 127.0.0.1. Settings → serving now shows it, in a `phone` row under the group's opening note, and only in the desktop app on the server it carries (`OWN_APP`). Pointed at another server, the address Account shows is already the one to use.

The row is the group's own row and note styles: a note saying to open this address in Safari or Chrome on a phone on the same Wi-Fi, or to scan the code with the phone's camera; the address in mono at `text-body`, ink, selectable, since it's the one thing in the row to read and type; its QR code under it (`QrCode`, dark modules on a light plate in both themes); then a note that the phone asks for the password chosen when Legato was first opened, which is the next thing it does. With more than one address, the first leads and has the code, and the rest follow under "Or, if that one doesn't open:" in `text-mono`, ink-2. With none, one sentence takes the address's place: "This computer isn't on a network right now, so there's no address for a phone to open." It never shows a loopback address.

The server picks the addresses (`GET /phone-address`, `server/src/network/interfaces.ts`): IPv4 only, since it listens on 0.0.0.0; never loopback, Tailscale, a container or VM bridge, or a self-assigned 169.254 address; private addresses first, and of those the one the default route leaves by. The row asks again when the network comes or goes.

### Being found on the network (#315)

The desktop app's own server doesn't announce itself over mDNS (#314), so a laptop doesn't tell every network it joins its name, and Legato on the household's other computers can't list it under "on this network" on the connect screen. Settings → serving has a `network` row for a computer that's meant to be found, such as an always-on Mac mini: a switch, off until someone turns it on, over the note "Lets other devices on this network see this computer's name, so Legato on your other computers lists it under “on this network” and connects without typing an address. Anyone else on the same network can see the name too, which is why it starts off." It says what anyone nearby can see, the computer's name, because that's the cost; phones aren't mentioned, since a browser can't look for anything on the network and the `phone` row above gives them the address.

The switch acts at once and restarts nothing, so a phone playing from this computer plays on. It's kept per install beside keep-awake, and `LEGATO_MDNS` where the app starts wins over it: the switch then shows what the variable says, disabled, with a line saying so, as the update check does with `LEGATO_UPDATE_CHECK=off`.

### The phone layout

*Superseded by "The phone layout" under Legato v4 (#643) for the shell: the sheet and its detents, tabs and overlays, the controls over the map, the mini player and node detail's place. What follows about safe areas, the pushed pages' bars, Settings, Library health, 44px targets and 16px fields still holds.*

Claude Design's "Legato Mobile v2" handoff (#389) is the web client at phone width: 600px or narrower (`src/phone/phoneLayout.ts`). The desktop app's narrowest window is 1100px, so only a browser, or the installed web app on a phone, ever sees it. It's one design for iOS and Android; only system chrome differs, chosen from the user agent. It's being built in steps: the shell first, and the pushed pages (Settings and Library health), the sheet's library and collections tabs, and up next and Now playing since.

- **The map is the ground**, edge to edge, and everything else lives in one glass sheet headed by the mini player. App.tsx draws `PhoneShell` instead of the desktop shell from the same workspace, so crossing the width keeps the queue and whatever is playing.
- **Over the map:** the search capsule and a settings button, 6px under the status bar, and the node-type chips under them, led by a 32px glass sliders button that opens the map options, pinned as a filter button leads a row of filter chips. The chips toggle the map options' own "show" settings, so the map is the same on both layouts: the three kinds, a 20px hairline, then the six role chips (#592), each with the people's dot colour. Nine chips don't fit at 390px, so they stay one row that runs to the screen's edge and scrolls sideways, which keeps the map the controls cover where it was; two rows would take 42px more of it. There's no map toolbar: pinch and double tap zoom.
- **The map options** (#467, `src/phone/MapOptionsSheet.tsx`) are the desktop popover's, laid out for a finger in the sheet: the 40px segmented layout control, the library's 32px chips, the five switches at 51×31 in 52px rows between hairlines (on the sheet's glass, not Settings' solid cards, as node detail's lists are), and the five sliders, whose band takes a touch 44px tall and whose thumb grows to 22px under a finger. The header names it, with Done in the accent where search has Cancel. It opens at medium so the map it changes shows above it, and a tap on a node opens that node over it, back returning to the options.
- **The sheet** (`src/phone/Sheet.tsx`) has three detents. Peek is the header and the line under it. Medium puts the sheet's top 40% of the way down the screen, where the handoff's node frame draws it. Large leaves 64px of map under the status bar, and the map dims under black at 18%, the same in both themes. The header always drags the sheet, and the content drags it as a native sheet's does: up until the sheet is large, then it scrolls; down once the content is back at its top. A release lands on the nearest detent, projected 150ms on at its speed, and anything faster than 0.5px/ms is a flick, which goes to the next detent. It settles on `--ease-spring`, and under reduced motion it snaps. The handle is a button that steps through the detents, and a tap on the dim goes back to peek. The controls over the map fade as the dim comes in, and leave the tab order at large.
- **Safe areas** come from `env(safe-area-inset-*)`, never a hardcoded status bar, which is why `index.html` sets `viewport-fit=cover`. The installed iOS app keeps its opaque status bar: `black-translucent` would run the map under it too, but it forces white status-bar text in both themes, unreadable on paper.
- **Pushed pages** (Settings, Library health, and each list health opens) go through the browser's history (`src/phone/navigation.ts`), so Android's back gesture and a browser's back button pop them as the page's own back does. They're opaque on the canvas. iOS has a 44px bar with the back in the accent, labelled with the page under it, or "Back" where that doesn't fit beside the title; Settings has its 34/600 large title instead of one in the bar. Android has a 64px app bar with its back arrow and a 22/500 title. Showing something on the map from a list closes every page.
- **Settings** (`src/phone/SettingsPage.tsx`) is the handoff's grouped cards: solid, 16px corners, a hairline edge, rows at least 52px, 12/500 ink-2 labels above. Appearance is a 40px segmented control (`Tabs` size `xl`) with each theme's canvas as a dot, named ink, paper and system as on the desktop. Library has the source, change server and Library health. While the server offers a newer release, a row under the source says so ("legato-server 0.1.0 is available for raspberrypi", #405), with a 44px dismiss that hides that release on this device until a newer one comes. It's the desktop's update pill, which the phone doesn't draw over the map, without the install command, which a phone can't run. The out-of-date notice (#193) still sits over the map, and can't be dismissed. Playback has the stream quality, a row whose native select opens the platform's picker, and never use legato.fm, which shows on every phone, as the desktop's does (since #365 a page a server served can take its route through legato.fm, and the pin stops it). Then map & motion. The account comes first (#470): a 72px row on its own card with the 44px picture or initials, the name and the role, which pushes the Account page, the desktop's Account panel cards drawn as phone cards. The server and "change server" stay under library, so the Account page leaves them out. Switches are 51×31 (`Switch` size `xl`): a white knob on either track, on the gradient when on and `--color-control` when off.
- **Library health** (`src/phone/HealthPage.tsx`) leads with the share of files matched (by MBID, fingerprint or by hand) in a summary card, then the 64px "needs attention" rows, worst first, each opening its list: unmatched tracks, missing files, possible duplicates, enrichment to confirm and tag writes to review. A "Metadata gaps" row under them opens the gaps list on every kind but BPM, the desktop's own list in the touch layout, where a phone's Picard link is Picard's site rather than a running Picard (#469). "your changes" follows while there's anything in it, as on the desktop (#594). "Review N fixes" counts tag writes waiting for review, the only changes Legato proposes to the files, and isn't there when there are none. The desktop's stats, match-quality breakdown and internals stay on the desktop.
- **The library tab** (`src/phone/PhoneLibrary.tsx`, the handoff's screen 2) has chips for albums, artists, tracks and credits, a sort line naming the order ("22 albums · recently added") that opens the desktop's sort list, and the layout under them. It pages the same `GET /library/*` routes as the desktop's library, through `useLibraryPage`, and albums and artists use the desktop's virtualised `CoverGrid` at a fixed two columns, 16px between rows and 14 between columns. Albums open newest first, as the frame does. Tracks are 52px rows and credits 60px rows of people, as the handoff's search results draw a track and a person; a person's avatar is a circle in `--color-node-credit`. Credits page through `GET /library/credits`: everyone credited with any role on a track with a file, the people the map has a place for (#603), with what they did in the Words table's nouns ("producer · mixer") and on how many tracks. The chips and the sort line stay put and the layout scrolls in its own scroller, which is what lets the sheet tell a scroll from a drag. Tapping an album, an artist or a person opens its detail over the tab (`openPhoneNode`). Tapping a track plays it, and holding one opens its menu ("Adding to a playlist", above).
- **The collections tab** (`src/phone/PhoneCollections.tsx`, screen 3) has the count, a "new" pill that offers the desktop's new playlist or import, and a grid of 2×2 cover mosaics with 2px between the covers. A mosaic is four different albums from the collection, picked by the server and kept (#462): the same four on every surface and device, and when an album leaves, only its cell changes. Favourites are the first collection when there are any. Favourites, a playlist and the import form open inside the tab, as one history entry (`openSheetView`), so Android's back leaves them, and switching tabs closes them, so back never closes something out of sight. A playlist and the import form are the desktop's own pages, since the handoff draws neither.
- **Search, node detail and the map options are overlays the sheet shows in place of its tabs** (`src/phone/PhoneSearch.tsx`, `src/phone/PhoneNode.tsx`, `src/phone/MapOptionsSheet.tsx`). Each takes the sheet's header and covers its tabs, which stay mounted underneath, so back finds a tab where it was left. They're kept in the history beside the pages and the collections tab's view (`navigation.ts`), and the sheet goes back to the detent it was at when an overlay went over it (`sheetOverlays.ts`): back from a node opened in the library at large finds the library at large.
- **Search** is the palette's search (`src/search/searchData.ts`): the same `/search` call, ranking and top result, laid out as the handoff draws it. The capsule becomes a solid field with an accent border and caret and Cancel beside it, and the results sheet stands at status bar + 70 without the dim, so the map under the field shows as the handoff draws it. Under the top result, the palette's groups in the palette's order (#463): artists, albums, tracks, producers, then playlists. The server ranks: an exact title first, whatever its kind, then artists, albums, tracks and producers, each by how well it matches and then by plays and tracks. An artist has its round photo; a producer or engineer has the map's credit colour, with its role, the artist it worked with most and its track count, from the graph. Enter opens the top result. The field takes the focus in the tap that opens it, since iOS only raises the keyboard for a focus inside a tap, and its text is 16px, as every field's is (below).
- **Node detail** opens at medium for a tap on the map, a search result or anything in the tabs (`openPhoneNode`, `src/phone/nodeDetail.ts`), and the camera centres the node above the sheet with `centreNodeAbove`. A tap on another node replaces it; a link inside it (its artist, an album, a credit) opens over it, so back walks back through them; a tap on empty map goes back. Back and "centre on map" take the capsule's place. Back stays above the dim at large, in the strip of map large leaves; the pill fades with the map controls. The sheet's header is the 88px cover, kind and year, title and artist (a track's reads "Artist · Album", each a link that opens over it, #451), the 44px actions and the tabs, over a wash of the cover's colour fading down the top 260px (`useCoverColor`, at the 22% the desktop's details panel uses). The tabs were v2's desktop tabs, drawn with `sheet` in the touch layout: 44px track rows, 60px album rows, and 16px fields. "More" holds play next, add to queue, add to playlist (a record's whole tracklist, #448), edit tags and change cover for a record or a track, and a held track row opens that track's menu; an artist or a credit has the heart alone. A producer or engineer, which has no art, takes the credit colour as its avatar and lists the tracks it's credited on, from its own edges.
- **Left out on phones**, from the desktop's Settings: the output device, launch at login, keep awake, being found on the network, the update check and the tray (the desktop app's), shortcuts (no keyboard), focus on hover (no hover), volume levelling (only the native player applies ReplayGain) and folder management (it wants a pointer and the server's file system; Library health's Rescan reads the folders again). From the handoff: gapless, crossfade, lyrics and download over cellular, which have nothing behind them yet.
- **Up next** (the handoff's screen 6) opens at large when the mini player is dragged up; a drag from anywhere else in the sheet keeps its tab. While it's open above peek the sheet's header is the full transport in place of the mini player (`src/phone/UpNextTransport.tsx`): a 64px cover, the title over the artist and the heart, a 4px scrubber with a 12px ink thumb whose target is 44px tall, and shuffle, previous, play, next and repeat at 44 / 52 / 64 / 52 / 44, with the cover's colour over the sheet's top 300px. The scrubber's readouts follow the finger and the seek lands on release, as the desktop's waveform does. The queue's rows (`src/phone/UpNextList.tsx`) do what the desktop's do with a phone's gestures: a tap plays a row, a row held still for 350ms lifts and drags to a new place, and a row swiped left shows remove, a swipe most of the way across removing it. A keyboard or a screen reader can do neither, so each row also carries move up, move down and remove, out of sight until one has the focus. The large detent stays where it is, at status bar + 64: the handoff's queue frame draws the sheet 28px lower than its own large, but one large for every tab means switching tabs never moves the sheet.
- **Now playing** (screen 7, `src/phone/NowPlayingScreen.tsx`) opens from a tap on the cover in the mini player or up next, and rises over everything on the sheet's spring. It's a history entry, so the collapse chevron, a swipe down (a quarter of the screen, or a flick), Escape and Android's back all close it. The cover's colour washes down it. Between elapsed and remaining it names the stream's quality as the rail's connection indicator does (#118), "original" or "Opus 160 kbps". Lyrics swap in for the cover in the same square and follow the song as the desktop's lyrics tab does, the sung line a third of the way down, clear of the square's top and bottom fades (#445); show on map closes it and centres the track on the map; up next closes it onto the sheet's up next. Its more menu holds add to playlist (the playlist picker node detail's menu has), and go to album and go to artist, which close it and open that node's detail. A screen too short for a full-width cover shrinks the cover rather than pushing the chips off the bottom.
- **Every tap target is at least 44px.** The 32px chips and the 36px Shuffle library and "new" pills each sit in a 44px target. The frame leaves 43px between the library's chips and its grid, too little for the chips' targets and a 44px sort line both, so the chips' targets take 13px of the gap above them, the sort line is a 45px row, and the grid sits 2px lower than the frame's. The sort list's options are 44px rows, and the new playlist field is 44px with 16px text. The collections tab and the library's empty states are touch layouts, as the pushed pages are, so their buttons, the desktop playlist and import pages' included, take taps through the centred `touch-target`. The library's chips and sort line place their own, since a centred one under the chips would take the sort line's. Inside a pushed page the layout is for a finger (`src/ui/touchLayout.ts`): a `Button` or `Chip` drawn smaller, and the desktop worklists' small links, take taps across 44px through the `touch-target` utility (`index.css`), an invisible box centred on the control. A control that clips its overflow clips that box too, so it truncates inside rather than on itself.
- **Every text field a phone can reach has text of at least 16px on a touch screen,** a select's included. Under that, iOS Safari zooms the page into a field as it takes the focus and leaves the page zoomed after, cut off at both sides until a pinch (#411). The phone's own fields are drawn at 16px (the search field, `TextField` size `lg`). The controls the desktop draws smaller, `TextField` size `md` (13px, mono 12), the sign-in and setup fields (14px), `Combobox` and `NumberInput`, take 16px under `pointer-coarse:`, so they keep their sizes in the desktop window and under a mouse. A new field follows the same rule.

### Away from home (#412)

A device that reaches its home server over Tailscale counts as being on the home network wherever it is, so it streams originals: about 400 MB an hour for a CD-quality FLAC on mobile data, and nothing said so. The default doesn't change. Instead, when the server sees such a device away from home, a notice says it's still streaming originals and roughly what that uses, and offers standard while away. It's the Claude Design handoff "Away from home notice · #412" (legato-plans `design/away-from-home/handoff`), option (b), which Daniel picked on 2026-11-09.

**Where the answer comes from.** A page can't tell Wi-Fi from mobile data on an iPhone, so the server works it out and the device never guesses. Behind `tailscale serve` every request reaches the server from loopback with the device's tailnet address in `X-Forwarded-For`, which serve sets rather than adds to; a device using the tailnet address directly is the socket's peer (`tailnetDeviceAddress`, `server/src/auth/clientAddress.ts`). That address is trusted only from loopback, never on a request legato.fm's tunnel replayed, and only for this answer: it never reaches `clientAddress()` and so nothing that grants trust. The server runs `tailscale status --json` every 5 seconds while any socket from a tailnet address is open, and never otherwise, finds the device by its `TailscaleIPs` (never `HostName`: the iPhone's is "localhost"), and reads `CurAddr`, the endpoint traffic flows to directly. An endpoint inside one of the server's own networks (its interfaces' subnets, IPv6 prefixes included, less Tailscale's and container bridges), or at the server's own public address (a device behind the same NAT), is `home`; any other endpoint is `away`. An empty `CurAddr` (idle, or relayed through DERP or a peer relay), a device not in the list, no tailscale CLI, no access to tailscaled (Docker without its socket mounted) or any error is `unknown` (`server/src/tailscale/`). Each WebSocket gets its own device's answer as it connects and whenever it changes (`device:where`). The answer only exists while traffic flows, so it arrives a few seconds into a track, not at launch. `LEGATO_TAILSCALE_PATH` names a CLI that isn't on PATH; on a Mac the one inside Tailscale's app is tried after PATH.

**Placement.** On the phone (600px or narrower) the notice is a sheet of its own, `AwayNoticeSheet`, mounted above everything else in `PhoneShell`: the main sheet at any detent, node detail, a pushed page and now playing alike. `--color-modal-wash` covers everything under it, which is out of reach while it's open. It's headed by the playing track with play/pause, so the music can be paused before deciding. It's a history entry (`navigation.ts`), so Android's back closes it. In a desktop browser it's the app's `Dialog` with `layer="shell"`: mounted inside the shell under the player rather than portalled over the window, so the wash covers the rail, the panels, the capsule and the map, and the player stays above the wash, playable and inside the focus trap. Everything else in the shell is inert. It's centred horizontally on `computeShellLayout().cx` (728 at 1440 wide with both panels open) and vertically in the window. It's never in the desktop app, which plays files from disk.

**When it appears.** In front, on the spot, when the server's answer turns `away`. Behind the lock screen or another app, it waits, and shows on the first frame after `visibilitychange` makes the page visible, with the music still playing; nothing is posted to the lock screen. It waits for a focused text field or select, a press held down (a drag of the sheet or the map, a held row), an open menu, picker or select (a trigger with `aria-expanded`, a listbox or menu), an AlertDialog or another modal dialog, the desktop's search palette and the connect screen, and shows once that ends. It goes over everything else, now playing included (`interruptedNow`, `src/connect/useAwayNotice.ts`).

**The rule.** A trip starts at the first `away` answer for this device and ends at the next `home` answer; `don't know` neither starts nor ends one. The notice is checked whenever the answer, the playing track, the page's visibility or an interruption changes, and it shows the first time in a trip that all of these hold: Away from home is `tell me`; the track is streaming at original quality; the playing file is at least 320 kbps; the page is visible; and nothing it waits for is going on. **standard while away** sets Away from home to `standard · 160 kbps`, and **keep original** sets it to `same as home`; either way it never shows again until the person sets `tell me` back in Settings. Closing it without choosing (the ×, Escape, back, a swipe down or a tap on the wash) changes nothing and snoozes it until the first trip that starts on a later day. If the device is seen at home while it's open, it closes by itself and counts as never shown. All of it is kept on this device: Away from home under `legato:away-quality` (`'tell' | 'standard' | 'same'`, `'tell'` by default), beside `legato:stream-quality`; the snooze under `legato:away-notice-snoozed`, the local date it was closed on (`YYYY-MM-DD`), which a trip starting on a later date clears; and the trip under `legato:away-trip` (the date it started and whether the notice has shown in it), so a launch while the device stays away doesn't show it again (`src/connect/awayFromHome.ts`).

**standard while away, in the quality ladder.** `chooseQuality` takes whether the server says this device is away and the away pick. While the answer is `away` and the pick is `standard`, the starting rung is the lower of the device's own start (its pick, or the path's default) and `standard`. A `low` pick stays `low`, and drops step down from there. At home, or while the answer is `don't know`, the away pick is ignored. Like any pick it applies from the next track, never mid-track (#120). `describeQuality` gains a why, checked after a drop and before the Settings pick: "Streams as AAC at 160 kbps, while this device is away from home, as set in Settings." The rail's indicator says where the device is too: see "Away from home in the indicator (#495)" under the connection indicator.

**Copy.** `{server}` is the server's own name, else "your server". Every string is in `src/connect/awayNotice.ts`.

| Key | String |
|---|---|
| Title | Still streaming originals |
| Body | This device is away from home, and {server} is still sending each track as its original file. |
| Original row | original · {format} · about {figure} an hour |
| Standard row | standard · 160 kbps · about 72 MB an hour (codec-neutral: AAC on an iPhone, Opus in Chrome) |
| Explanation | **standard while away** starts with the next track and changes nothing at home. **keep original** turns this notice off. Settings → playback has both. |
| Primary, secondary | standard while away · keep original |
| Close | Close (the ×'s name and tooltip) |
| Settings row | Away from home: tell me · standard · 160 kbps · same as home |
| Desktop note | When {server} sees this device reach it over Tailscale from outside your home network. |
| Phone note | "Away from home is when {server} sees this device reach it over Tailscale from outside your home network." before the playback card's existing note |

A screen reader hears it open as "Still streaming originals, dialog", then the body and both rows, each as one sentence with the units spelled out ("original, FLAC 44.1 kilohertz: about 400 megabytes an hour."); the bars and the visible figures are hidden from it. After a choice a polite live region says "standard while away is on. The next track streams at 160 kbps." or "This notice is off. Settings → playback turns it back on." Closing without choosing says nothing, and focus goes back where it was.

**The figures.** `mbPerHour = avgKbps × 0.45`, in decimal MB, from the scan's bitrate. Under 100 MB to the nearest 1 MB ("about 72 MB"); 100 to 949 MB to the nearest 50 MB ("about 400 MB"); from 950 MB in GB to one decimal without ".0" ("about 1 GB", "about 1.3 GB"). The format is the codec then the sample rate for a lossless file ("FLAC 44.1 kHz"), and the codec then the bitrate for a lossy one ("MP3 320 kbps"). The handoff's " · 24-bit" is left out: the scan doesn't keep a file's bit depth, and the figure already carries the 192 kHz case. Under 320 kbps the notice isn't shown at all, since standard saves too little there.

**The phone sheet.**

| Part | Value |
|---|---|
| Wash | `--color-modal-wash` over everything but the sheet |
| Surface | Glass, full width, top border only, `--radius-sheet` top corners |
| Padding | `0 20px calc(20px + env(safe-area-inset-bottom))` |
| Grabber | 36 × 5, 3px radius, 8px down a 20px band, `--color-line-strong`, hidden from screen readers |
| Player row | 56px: a 40px cover, the title (`text-heading`, ink) over the artist (`text-secondary`, ink-2), play/pause (IconButton 44, glyph 24, ink), 12px apart |
| Divider | 1px `--color-line`, 12px under the player row |
| Title row | `text-title`, ink, 16px under the divider; the × (IconButton 32, ink-2, a 44px target) at its right |
| Body | `text-body`, ink-2, 6px under |
| Rows | 16px under, 12px apart: the label (`text-body` 500, ink) and the format (`text-mono`, ink-2) 8px after it; on the right "about" and "an hour" (`text-secondary`, ink-2) around the figure (mono at `text-heading`, ink). 6px under them a 4px bar on `--color-wash-2`: original fills it in ink-2, standard its share in `--color-accent`, at least 4px |
| Explanation | `text-secondary`, ink-2, 16px under; the control names in ink 500 |
| Buttons | 16px under, 10px apart, each `flex: 1`, `Button size="sheet"`: keep original (secondary), then standard while away (primary). At 393 wide "standard while away" needs a little more than half the row, so its button comes out wider (about 188 to 155px) rather than truncating |
| Height | 449 on an iPhone (a 34 safe area), 415 in Android Chrome, plus the glass's 1px top hairline: measured 450 and 416. It grows with text size up to the main sheet's large detent, then scrolls inside, never under the safe area |

**The desktop dialog.** Dialog's own surface: glass, 420 wide, 20 padding and gap. The title (`text-heading`) with the × (IconButton 28, ink-2) at its right, the body (`text-base`, ink-2) 10px under, then the rows and the explanation as on the phone, and the buttons right-aligned 20px apart (`Button size="md"`).

**Settings.** On the phone a `PageRow` "Away from home" after the stream quality, showing the option in Rubik with a chevron, opens the platform's picker through a 16px select laid over the row. On the desktop a `SettingsRow` "Away from home" after the stream quality, with a `Select` labelled "away from home" and its note under it in `text-small`, ink-3; hidden in the desktop app, like the stream quality. Both layouts show it only to a device it can do something for (#553): one the server has placed at home or away at least once, which is one on its tailnet, or one that already chose or is mid-trip (`awayApplies`, `src/connect/awayFromHome.ts`). "Never use the relay" follows the same rule for its own subject: shown when the pin is on, when the page came through legato.fm or holds a legato.fm session, or when the server is linked (`src/connect/relayApplies.ts`). The phone's playback card explains only the rows it's showing, and has no note with neither.

**Motion.** The phone's sheet rises from below the screen edge over `--motion-slow` on `--ease-enter`, the one thing that moves, with the wash fading in over `--motion-base`; it goes back down over `--motion-exit` on `--ease-exit`. A swipe down tracks the finger; let go past 30% of its height, or faster than 0.5px/ms, it closes, otherwise it springs back on `--ease-spring`. Under reduced motion it fades in and out where it rests, and a swipe snaps back. The desktop dialog is Dialog's own: it fades and rises `--distance-medium`, and leaves faster; under reduced motion it only fades.

**Keyboard and screen readers.** `role="dialog"`, `aria-modal`, labelled by the title and described by the body and the rows. The notice's surface takes the focus as it opens, not a button. Tab goes play/pause, close, keep original, standard while away on the phone, and close, keep original, standard while away, then the player's controls on the desktop. Escape, the ×, the wash, a swipe down and Android's back close it, and focus goes back where it was. Every target on the phone is at least 44px.

**New tokens.** `--radius-sheet` (28px): `Sheet.tsx` drew 28px as a literal, and this is the second surface to use it. `--color-modal-wash` (the canvas at 60%): `Dialog.tsx` and `ServerUnreachable.tsx` inlined the same mix, and this is the third use; all three read it now.

### The first close (#552)

Closing the desktop app's window only hides it, so phones and other computers can go on playing (#130). The first time a close is asked for on an install, the window stays and says so first: an in-window `Dialog`, not a system notification, which would need one more permission prompt on a Mac. It goes over the whole window rather than inside the shell, because it's about the app, not anything in it, and it has to show on any screen, the first run's password included (`src/shell/CloseNoticeDialog.tsx`).

It's an alert in shape: a press on the wash answers nothing. **keep running** is the primary pill on the right and takes the focus, so Enter, Escape and a second close all give that answer; **quit Legato** is the secondary pill beside it. Either answer is remembered in the shell's `shell-settings.json` (`closeNoticeAnswered`), and every close after that hides without a word. If the page can't show it within a second, the window hides anyway and the notice waits for the next close (`src-tauri/src/close_notice.rs`). Quit from the tray and ⌘Q never show it.

**Copy.** Every string is in `src/shell/closeNotice.ts`. The first line is Settings' serving paragraph, said to someone who just closed the window.

| Where | Says |
|---|---|
| Title | Legato is still running |
| Every platform | Closing the window keeps your library playing on your phone and other devices. |
| macOS | Legato's icon is in the menu bar at the top of your screen. Click it to open the window again or to quit, or quit right here. |
| Windows | Legato's icon is in the notification area, by the clock on the taskbar. If you can't see it, click the ^ arrow there. Click it to … |
| Linux, a panel showing tray icons | Legato's icon is in your desktop's tray, with the small icons on its panel. Click it to … |
| Linux, no tray host found | The same, then: If your desktop has no tray, open Legato again to get the window back. |
| Buttons | quit Legato · keep running |

On Linux the shell asks D-Bus whether a panel has registered to show tray icons (`IsStatusNotifierHostRegistered`, `src-tauri/src/tray.rs`). A no isn't proof there's no icon: on an X11 panel the icon library falls back to an older kind of tray icon that the question can't see, so that case says both.

### What v2 asked for that isn't built

- **Hover previews.** The handoff assumes an existing preview path; the player has none. The map & motion card keeps the hover setting that exists — focus on hover — under its real name, rather than a switch that does nothing.
- **A track name on a tag write.** `/tag-writes` returns a file id only, so the Tag writes worklist names each write by its id.
- **Skip on an enrichment candidate** isn't remembered; the server has no dismissal for it, and the item returns next time.

---

## The idea

A music library is a graph, and the graph is the application. Everything else floats above it.

There is no page, no sidebar, no header bar in the layout sense. There is a single full-bleed canvas of album covers, and three panes of frosted glass resting on top of it — collection on the left, now playing on the right, transport at the bottom. The graph runs continuously underneath all of them, visible through the blur. That is the whole concept, and every rule below exists to protect it.

Two consequences worth stating outright:

- **Panels never become opaque.** The blurred graph behind them is the design. A solid panel is a bug, not a fallback.
- **The graph is never a widget.** It does not live in a box with the rest of the UI arranged around it. It is the ground.

---

## Color

Legato is a two-theme app now (issue #136): ink, the dark theme, and paper, the light one. Ink is the original, unchanged intent — a canvas of album art needs a dark, neutral, non-competing ground — and is the default in every context that has no stored preference (issue #282). Paper is not a dimmed or inverted copy of it; it has its own rationale (below) and its own signed-off palette (issue #104's approval comment), not a formula derived from ink's values. A component never branches on which is active — both live as the same `--color-*` custom property names, ink in `tokens.css`'s `@theme` block, paper overriding them under `:root[data-theme="light"]`, and every component just reads `var(--color-*)` either way. The one structural exception is the sigma canvas, which renders to WebGL and never sees CSS at all — see "Following the theme" under "The graph" below for how it stays in sync instead.

Only the canvas and inset rows are current. The rest are v1's values, from before the v2 roles above; tokens.css has today's.

| Token | Ink value | Role |
|---|---|---|
| `--color-canvas` | `#0f1214` | The backdrop everything sits on |
| `--color-inset` | `rgb(0 0 0 / 0.28)` | Fill of inset controls. Since v2 it's an alias of `--color-sunken`, a dark wash over the surface, so it no longer equals the canvas as "Raised and inset" below asks |
| `--color-surface` | `rgb(30 36 38 / 0.8)` | Floating glass panels |
| `--color-surface-flat` | `#1C2124` | Opaque equivalent, for no-blur fallback |
| `--color-hairline` | `rgb(255 255 255 / 0.3)` | Panel and control edges |
| `--color-divider` | `rgb(100 100 100 / 0.35)` | Rules inside a panel |
| `--color-ink` | `#fefefe` | Values |
| `--color-signal` | `#D9D9D9` | Waveform bars, page dots |
| `--color-muted` | `#646464` | Labels, dividers, inactive states |
| `--color-control` | `#646464` *(v2)* | Switch/slider/checkbox/radio chrome, resting state |

### Paper (light mode, issue #136)

**Sheet music in colour and contrast.** Warm paper that is not yellow — a subtly tinted off-white, the colour of good engraving paper under daylight, not parchment. Ink is pen-ink black, a little softer than pure `#000`. Staff-line grays for dividers, edge colours darkened to clear WCAG 3:1 against the paper canvas (4.5:1 anywhere an edge colour also carries text), each hue kept recognizable next to its ink counterpart. Glass becomes frosted paper — surface at high opacity, with a softer, shorter, lower-alpha shadow than ink's punchier one; a paper shadow that read as heavy would fight the "resting on a lit desk" feeling the theme is going for.

Exact values live only in `tokens.css`'s `:root[data-theme="light"]` block, copied verbatim from issue #104's sign-off comment — this file doesn't duplicate a second token table that would just drift out of sync with it. A handful of values in that block are *not* from the approved table (the node-dot fallback colors, the edge/placeholder washes, the light-mode shadow) — each is called out inline there as a derived extension pending design review, not an approved value.

Preference is ink / paper / system, stored per device as `dark` / `light` / `system` (`localStorage`, not the server-backed settings store — a work laptop and a phone can genuinely differ) — see `src/hooks/useTheme.ts`. A first launch with nothing stored starts in ink; following the system is a choice, not the default. Follow-system tracks `prefers-color-scheme` live on the web and the Tauri window theme API's `onThemeChanged` event in the desktop shell. `index.html` carries a synchronous inline script that sets `data-theme` before the stylesheet or React ever run, so the first paint is already the right theme.

### v2: one muted tone, not two

The v2 mockup carried two near-identical greys forward from two different origins — a label color and a separate control-chrome color — that turned out to share the exact same hex, `#646464`. Collapsed to one on 2026-08-27: `--color-muted` is the app's only muted text tone now, and `--color-control` is a separate token at the same value for control chrome specifically (toggle tracks, slider tracks, radio dots, swatch borders), kept distinct for the same reason `--color-inset` stays its own token even while identical to `--color-canvas` — see below. `--color-ink` moved off pure white to `#fefefe` in the same pass; visually identical, keeps the app off a true-black-on-true-white pair that was never a deliberate choice. `--color-divider`'s base value tracks `--color-muted`'s shift (113 → 100 per channel), same derivation as before. `--color-muted-hi` (`#a0a0a0`, the hover step) is untouched — it wasn't part of this decision, and it still sits cleanly between the new muted and ink values.

### Raised and inset

The single most useful rule in the palette, and it is easy to miss: **the search field's fill is exactly the canvas color.**

A field is not a lighter surface stacked on the glass. It is a hole punched back down through the glass to the backdrop. Raised things are lighter than their parent; inset things return to `--color-canvas`. Keep `--color-inset` and `--color-canvas` identical — if a future control needs a different well color, that is a new token and a deliberate decision, not a tweak to these two.

The two are also distinguished by shadow, not just fill: raised surfaces carry `--shadow-surface`, inset ones carry none.

### Verification

*A v1 measurement, against v1's canvas:* `rgb(30 36 38 / 0.8)` over `#14181A` composites to `rgb(28, 33.6, 35.6)`. The render measures `#1C2124` = `rgb(28, 33, 36)`. The glass value is correct and `--color-surface-flat` is its honest opaque twin.

Against today's tokens, glass over bare canvas composites like this:

| Theme | `--color-surface` | over `--color-canvas` | composites to | `--color-solid` |
|---|---|---|---|---|
| ink | `rgb(22 26 29 / 0.74)` | `#0f1214` | `rgb(20.2, 23.9, 26.7)` | `#171b1e` |
| paper | `rgb(251 249 245 / 0.82)` | `#ebe6dc` | `rgb(248.1, 245.6, 240.5)` | `#fbf9f5` |

The render agrees. In headless Chrome on 2026-10-08, the rail over an empty map measured `rgb(20, 24, 26)` on ink and `rgb(249, 245, 240)` on paper, within a level per channel of the table; glass's `saturate(140%)` shifts the canvas under it slightly.

v2's opaque twin, `--color-solid` (which `--color-surface-flat` now aliases), isn't that composite. It's the glass colour at full opacity: exactly so on paper, one level lighter per channel on ink. So the no-blur fallback sits 3 to 4.5 levels per channel lighter than glass over bare canvas. `src/styles/canvasCopies.spec.ts` redoes this arithmetic from tokens.css, so the table can't drift from it.

---

## Glass

Every raised surface in the app is one recipe:

```css
background: var(--color-surface);
backdrop-filter: blur(var(--blur-glass));   /* 6.5px */
border: 1px solid var(--color-hairline);
border-radius: var(--radius-surface);        /* 25px */
box-shadow: var(--shadow-surface);           /* 0 4px 4px rgb(0 0 0 / 0.25) */
```

Surfaces differ only in which edges they keep:

| Surface | Deviation |
|---|---|
| Panels (left, right) | The full recipe |
| Toggle pill | The full recipe |
| Titlebar | Bottom border only, no radius — it spans the window |
| Transport dock | Top/left/right borders, top corners only — it is docked to the window's bottom edge |
| Search field | `--color-inset` fill, **no shadow** — inset, not raised |

### The hairline, and why it is not 0.25px

Figma specifies `0.25px solid white` on every surface. Do not implement that literally. A quarter of a pixel is not a width any display can commit to — depending on device pixel ratio it either disappears or snaps up to a full pixel, so the same build looks different on two machines.

Measured in the render, that 0.25px white line peaks at `rgb(90–101)` against the panel interior. `1px solid rgb(255 255 255 / 0.3)` composites to `rgb(96)`. Same appearance, stable at every scale factor. Dividers get the same treatment: the original mockup's 0.25px `#717171` measured `rgb(57, 61, 62)` against a `1px` line at 35% alpha computing to `rgb(58)`. v2's divider base shifted to `#646464` alongside the muted-tone collapse above — not yet re-verified against an exported render, since v2 doesn't have one yet, but it's the same 35%-alpha derivation that held for the original value.

**Rule: hairlines are always 1px with alpha doing the work. Never sub-pixel widths.**

### Blur is load-bearing and expensive

`backdrop-filter` over a live WebGL canvas is the highest-risk thing in this design, and it is applied to two 360 × 844 panels plus the titlebar and dock. On integrated graphics under Wayland this can collapse frame rate.

`--color-surface-flat` exists for that case. If blur has to be dropped, drop it to the flat fill — never to a different color, and never to full opacity, since the layering read depends on the panel being visibly lighter than the canvas rather than on seeing detail through it.

---

## Type

Two families, and the division of labor is strict. The wordmark itself isn't
type at all — it's a real vendored mark (`src/assets/brand/white-wordmark.svg`,
sized off `--text-wordmark`/`--text-wordmark-header` the same way the old
Luxurious Script rendering was), not a font-rendered string. This is the one
place a component genuinely has to know which theme is active rather than
just reading a token — an SVG source path isn't something a CSS custom
property can reach — so `LibrarySetup.tsx` and `LeftPanelHeader.tsx` each take
a `theme` prop and pick `white-wordmark.svg`/`white-logo.png` for ink,
`black-wordmark.svg`/`black-logo.png` for paper. Every other component still
must not branch on theme; this is a structural exception for swapping a whole
asset, not a precedent for styling logic.

| Token | Family | Use |
|---|---|---|
| `--font-ui` | Rubik Variable | Labels, section headers, controls, prose |
| `--font-mono` | Sometype Mono Variable | Values, data, anything the library supplied |

### The one rule (v2)

**Rubik is UI. Sometype Mono is metadata that came off a disk file.**

The split moved off label-vs-value (the original rule) onto provenance, decided 2026-08-27. In practice this changes less than it sounds: everything that used to read as mono data — track titles, artist names, durations, file paths, IDs, and read-only *stats about* the library (play counts, a computed "top album") — is still mono, because it's still data the app is showing you about your library, whether it came straight off a tag or got derived from one. What actually moves is the app's own interactive chrome: a slider's live readout (`1.00`), a toggle's state (`on`/`off`), anything that is UI state rather than a fact about a file, is Rubik now, in `--color-control`, not mono in ink. That's the one case the original rule got wrong — it made a slider value look like library data when it isn't one.

```
artists          5              ← Rubik #646464   |  Sometype Mono #fefefe   (library data)
collection size  7GB
top artist       The Beatles
size          [====○────] 1.00  ← Rubik #646464 label AND value              (control state)
```

A grey mono value or an ink-colored label still breaks the pattern and is a defect, same as before. Section headers (`collection`, `now playing`, `overview`, `metadata`, `maintenance`, `up next`, `nodes`, `links`, `forces`) are Rubik muted, same as always.

`--color-ink` is reserved for values and for genuinely active state (the current tab, the current filter) — never for hover. A hovered label steps to `--color-muted-hi` instead: distinct enough from `--color-muted` to read as a response, but not the color of a value, so hovering a label never makes it look like data.

### Size (v2)

Two sizes now, not one. `--text-base` (16px) is still every label and value in the panels — that part of the original rule holds. `--text-sm` (12px) is new, and scoped tightly: control chrome only — settings labels, sub-labels, and the live readouts next to a slider or toggle. The 40px wordmark is unchanged and remains its own case.

Don't reach for `--text-sm` outside control chrome. The hierarchy in every panel still comes from the family/color split and from spacing, not from size — 12px exists because the Music Map settings panel is a genuinely denser register than a data list, not because panels earned a type ramp.

Weight axis is available on both variable fonts and currently unused. Same principle: if hierarchy needs more than color and family provide, reach for weight before size.

---

## Geometry and rhythm

| Token | Value | Meaning |
|---|---|---|
| `--radius-surface` | `25px` | Every glass surface |
| `--radius-control` | `15px` *(v2)* | Bordered control wells — the search field, any future bordered input |
| `--spacing-panel` | `24px` | Panel side padding → 312px of content in a 360px panel |
| `--spacing-row` | `33px` | Vertical pitch of a label/value row |
| `--spacing-header-rule` | `31px` | Section header baseline to its divider |
| `--spacing-rule-body` | `16px` | Divider to the first row under it |

The 33px row pitch is consistent across both the overview list and the metadata list — it is a real rhythm, not a coincidence, and new lists should adopt it.

`--spacing-panel` is a reconciliation: the mockup drifts between 20px and 26px of side padding across panels. 24px is the value that makes 360 − 48 = 312 match the 314px dividers as drawn. Use 24 everywhere and treat the drift as mockup noise.

### Control density (v2)

A second, tighter scale for control chrome — the Music Map settings panel, and anything built to the same density — alongside the panel rhythm above, not replacing it:

| Token | Value |
|---|---|
| `--spacing-xs` | `5px` |
| `--spacing-sm` | `10px` |
| `--spacing-lg` | `20px` |

The pattern that shows up everywhere in the settings panel: a control's own dot or swatch, `--spacing-xs` below it, then its label — the same 5px gap under a toggle knob, a radio dot, and a color swatch alike. `--spacing-sm` is the pitch between one setting row and the next, and also between one settings group and the next.

One settings group (`nodes`, `links`, `forces`, and Legato Settings' own groups alike) is closed off by a `--color-divider` rule under its last row, `pb-[15px]` below that row — confirmed against the Music Map settings Figma frame (node 58:2), which draws every group this way, last one included, rather than leaving the boundary to the gap alone. `GroupHeader` plus this divider is `SettingsGroup` (`src/panels/SettingsPrimitives.tsx`).

Daniel's stated goal is tighter spacing across the app as a whole, not just in new control chrome — but retrofitting the panel rhythm above (33px rows, 24px padding) to run tighter is a separate, deliberate pass with a much wider blast radius, since every shipped panel depends on those exact numbers today. Not done here; this section is scoped to control-density UI only until that pass happens on purpose.

### Radius, and what does not get it

- **Glass surfaces:** 25px.
- **Album artwork: square.** Both the 75×75 thumbnails and the 255×255 now-playing cover have no radius in the file. Cover art is reproduced, not restyled.
- **Graph nodes: shaped by type.** Releases are square, everything else with art is circular — see "Nodes" below. Nothing on the canvas is rounded-cornered; a cover is either cut to a circle or left square.

Panels are the one place where *every* piece of artwork is square, whatever it depicts — a list item is a list item. On the canvas the shape is doing a different job: it says what kind of thing the node is.

### Measured layout

At the 1440 × 1024 reference size:

| Element | Position | Size |
|---|---|---|
| Titlebar | `0,0` | 1440 × 61 |
| Left panel | `51,120` | 360 × 844 |
| Right panel | `1029,120` | 360 × 844 |
| Toggle pill | `617,130` | 206 × 41 |
| Search field | centered in panel | 257 × 61 |
| Similarity thumbnails | 90px pitch | 75 × 75 |
| Now-playing cover | `1081,180` | 255 × 255 |
| Transport dock | `463,903` | 514 × 121 |
| Selected-node card | anchored to its node | 665 × 312, cover slot at `26,30` |
| Hover plate | centred under its node | width follows the title |

Panels are inset 51px from the window edge and 120px from the top — they float, and they do not reach the bottom of the window. That gap is where the graph shows through, so it is structural.

### Panel collapsed (v2)

A real global state, not a narrower version of the panels — collapsed removes the glass entirely rather than shrinking it. Confirmed against the v2 "Panel Collapse" frame:

- **Left side** shrinks to the 50px icon rail alone. No panel glass, no search field, no expanded content of any kind — just the six rail icons floating directly on the canvas. The rail's own glass (`Surface edges="right"`) is itself conditional on this, not a fixture: with the Inspector Panel open next to it, that border reads as the panel's left edge; with the panel closed, the rail drops its fill and border too and the six icons float bare, same as everything else in this collapsed state.
- **Right side** keeps a content column but drops its glass, its width (300px → 214px), and everything below the track header — no `track metadata`, `lyrics`, `connections`, or `notes`, collapsed or otherwise. What's left: cover art at 194 × 194 (down from 279.5) and the three-line track/album/artist block at a 24px line pitch (down from 29px).
- **Both sides show a dedicated expand icon once collapsed.** A later revision of the Figma file added this (nodes `66:85` on the left, `66:82` on the right — a different ID range than the rest of the frame, i.e. added after the original pass) to close a gap an earlier version of this doc flagged as unresolved. Same glyph as that side's collapse icon, rotated the opposite way. Layout isn't just a content swap in the same slot, though — each side arranges its two states differently:
  - **Left header:** expanded keeps the collapse icon docked to the panel's far (right) edge, inside the drag region — unchanged from before this revision. Collapsed packs the expand icon right next to the wordmark instead, `gap-[10px]`, matching the Figma frame's own flex row (node 55:204) rather than sitting off at the panel's far edge with nothing next to it.
  - **Right header:** expanded docks the collapse icon to the panel's far (left) edge, inside the drag region, well clear of the avatar — also unchanged. Collapsed groups the expand icon with the `DC` avatar at the far right instead, `gap-[10px]` between them, matching the Figma frame's "Frame 7" grouping (node 66:84) — there's no rail-icon equivalent on this side to dock the collapsed icon to, so it rides along with the one thing that's always there. The avatar itself now renders in both states rather than only while expanded.
  - The pre-existing implicit affordances — a rail icon click re-expands the left side (and picks what it shows), clicking the collapsed cover/track block re-expands the right — stay in place alongside the explicit buttons; nothing about adding a real button makes those wrong to keep.
- **The header bars lose their glass too, not just position parity.** Same position and size whether expanded or collapsed, but the fill and border go away once collapsed — a close crop of the "Panel Collapse" frame's header (node 55:203) shows the wordmark, both icons, and the avatar sitting directly on the canvas with no surface behind them, the same bare treatment the rail gets. The toggle pill and transport dock are unaffected by any of this — they don't participate in either side's collapse state at all.

This is a new interaction the current app doesn't have at all: today's side panels are always present. See "The shell (v2)" below for how this actually got built, including where it holds this state.

### The shell (v2)

The left rail (`src/shell/InspectorRail.tsx`), the Inspector Panel it opens (`src/shell/InspectorPanel.tsx`), and the two headers (`src/shell/LeftPanelHeader.tsx`, `src/shell/RightPanelHeader.tsx`) replace the app's one continuous titlebar (`src/shell/Titlebar.tsx`, now gone) — the whole point being that the canvas between the two side columns now runs edge to edge, with nothing reserved above it. `src/shell/rail.ts` names the six destinations. All six carry real content as of 2026-08-29: `search` (the existing collection panel, adapted in place — see below), `graph` (Music Map settings), `settings` (Legato Settings), and — the three newest, see "v2: panels without a frame" below — `database` (Database Inspector), `favourites` (Favourites), `tags` (Tag Manager).

Geometry, all in tokens.css: `--rail-width` (50px, fixed — an icon strip has no reason to scale), `--header-height` (50px, fixed, shared by both headers so their bottom edges line up — corrected from an inherited 52px on 2026-08-30; the "Header" frame's own dev-mode CSS is unambiguous on all three v2 frames: a 50px-tall parent, `h-full` content, `p-[10px]` each side), `--panel-width` (300px, scales with the window past 1440px the same way it always has, P-8), `--panel-width-collapsed` (the right panel's 214px, scaled the same way). Both side columns dock flush to their window edge now — v1's floating 51px inset is gone, along with the `--panel-inset` token that held it.

### v2: panels without a frame

Database Inspector, Favourites, and Tag Manager (`src/panels/DatabaseInspector.tsx`, `Favourites.tsx`, `TagManager.tsx`) shipped ahead of Figma: the rail carries a real icon for each — confirmed pixel-identical against the vendored SVGs, `database`/`heart`/`tag` for nodes `34:332`/`34:326`/`34:328` (Search frame; the same three icons repeat at `58:74`/`58:76`/`58:78` in Music Map and `55:220`/`55:222`/`55:224` in Panel Collapse) — but no frame anywhere in the file shows what selecting one looks like. The Inspector Panel content Figma actually draws only covers two of the six destinations: `search`'s own field-plus-results layout, and `graph`'s nodes/links/forces settings (`58:85`–`58:220`, folded into "The gpui-kit control set" below).

So there's nothing to check these three panels' layouts against pixel-for-pixel — only whether they reused the system correctly. They do: both Database Inspector (an operational/schema view) and Favourites (a recency-ordered list) are library data, not control chrome, so they correctly reach for `DataRow`/`SectionHeader` and the panel rhythm (33px rows, mono ink values) rather than the settings-primitives scale that would apply if they were settings. One inconsistency found in this pass and fixed: Tag Manager's row title rendered as the shared `Button`'s underlined `link` variant — the shape this file reserves for actions with real consequence — when every sibling "click a title to fly to this node" affordance elsewhere (Favourites' own row, the collection panel's maintenance preview and similarity thumbnails, search results) uses a plain hover-color-shift button with no underline. Brought in line with its siblings; the underline was the odd one out, not them.

### v2: the transport dock, not reconciled

"Panel collapsed (v2)" above says the toggle pill and transport dock are unaffected by either side's collapse state — true, and still true after this pass, but incomplete standing on its own: it reads as "the dock is the v1 dock," and that's no longer a safe assumption to leave in place. All three v2 frames (Search `37:653`, Music Map `58:8`, Panel Collapse `55:154`) draw the same replacement for the bottom control, consistently, not as a one-off sketch: 355 × 50, `--radius-control` (15px) rather than `--radius-surface`, holding a waveform, a divider, then plain pause/heart/volume glyphs — no numeric elapsed/duration readout, no volume slider. `TransportDock.tsx` still ships the v1 shape (514 × 121, full glass, both of those) and hasn't been touched by this pass.

The dock's shape is still not implemented. **Its volume mechanic was decided on 2026-09-29, with the gpui-kit port:** the volume glyph opens a Popover holding a vertical Slider, with the value as a percentage in the thumb's tooltip. The glyph swaps to `volume-mute` at zero, so the state reads without opening anything. That answers the question that was blocking the bare-glyph design, with no loss of a specific volume setting, and it's already in the v1 dock (`TransportDock.tsx`) in place of the 64px native range input. The rest of the redesign (355 × 50, no elapsed/duration readout) is still open.

The v2 player that replaced the dock narrows with the free space between the panels, and gives way part by part in a fixed order, down to previous, play/pause and next. "The player as it narrows", under Shell in Legato v2, records the order and the widths (#293).

The Search frame's Inspector Panel has one more unreconciled piece, smaller: its populated-query state draws a `top hits` header (node `58:295`) and a `suggested tracks` header (`58:344`) under the search field, in place of today's single inline results list (`CollectionPanel.tsx`'s `SearchField` — issue #83 moved this back from a floating popover it briefly was, since the popover read as its own mini modal over the Inspector Panel rather than content living in it). Neither header has any rows drawn under it in the mockup — label only, nothing to build against — so this is left as-is rather than guessing at a two-section split Figma hasn't actually specified content for.

A few things the brief flagged as open, resolved here:

- **Hairline color.** The raw Figma export draws the rail/header borders as 0.5px solid `--color-control` (grey), not the app's `--color-hairline` (white at 30% alpha) every other glass edge uses. Normalized to `--color-hairline`: v2 has no exported render to sample against yet for this specific value (same caveat this file already states for every v2 token), so there's no evidence the grey is deliberate rather than Figma's default stroke color on a frame nobody restyled — the same class of noise "why it is not 0.25px" already documents for the sub-pixel width. A second, solid-grey hairline language for one region of the app would fragment "hairlines are 1px with alpha" (Working rules #2) for a distinction with no stated reason.
- **Header wordmark size.** 32px, not the existing 40px `--text-wordmark`. Treated as real, not mockup noise: the new headers are built to a tight 10px padding, not the old titlebar's fixed 61px, and 32px is what that tighter frame is actually proportioned for. Kept as its own token, `--text-wordmark-header` — `--text-wordmark` stays 40px for LibrarySetup.tsx's splash screen, an unrelated context this decision doesn't touch.
- **Window controls — superseded.** The Figma mockup has no native window chrome to measure at all — it's a web design file. This originally meant keeping the frameless window and moving its custom minimize/maximize/close cluster into RightPanelHeader (`src/shell/WindowControls.tsx`, factored out of the old Titlebar). Reversed since: the window now runs with native OS decorations (`decorations: true`) instead, so RightPanelHeader owns only the collapse toggle and the avatar chip — see "Window controls" under Iconography.
- **One collapse state or two?** Two, independent: the rail's own selection (`RailDestination | null`) doubles as the left side's expand/collapse state, and the right panel has its own boolean. The Figma frames never show a mixed state, but they also describe genuinely separate triggers per side (a rail icon click for the left, each side's own header icon to collapse) — nothing suggested they were meant to move together, and forcing them into one shared flag would have made up a coupling the mockup never asked for.
- **The right panel's missing way back — resolved.** As originally specified, the right side's collapse had no expand affordance at all once collapsed, so this codebase shipped its own fix ahead of the mockup: clicking the collapsed content itself (the cover/track block) re-expands the panel. A later Figma revision added a real header icon for this on both sides (see "Panel collapsed (v2)" above), so the design and the implementation agree now — the click-to-expand-on-content behavior remains too, as a second way in rather than the only one.
- **Left expand button's destination.** The left header's new expand icon has no rail item of its own to open, unlike a click on one of the six rail icons. It reopens whichever destination was active immediately before the panel collapsed (`lastRailDestinationRef` in `MainApp`), falling back to `search` if the panel was never opened that session — not a Figma-specified behavior (the mockup can't show this), but the one consistent with how expand/restore works everywhere else in the app.
- **Persistence.** Component state (`MainApp` in `App.tsx`), not written to the settings store — resets to both-expanded on every relaunch. This is closer to "which tab is open" than a durable preference, and nothing in the brief asked for it to survive a restart; revisit if that turns out wrong.

Two structural notes for whoever picks up the pieces this pass deliberately left alone:

- **Canvas camera reservation is static, not collapse-aware.** `Canvas.tsx`'s `shellFreeArea` always reserves each side's *expanded* footprint, even while that side is actually collapsed — the same conservative direction G-8's original fix already argued for (a node ending up hidden under glass is the failure mode to avoid; a little unreachable canvas while collapsed is not). Tracking live collapse state to reclaim that space is a reasonable follow-up.
- **The two settings entry points are now one.** `src/panels/CollectionPanel.tsx`'s settings gear (top-right of the search content, opening the old `SettingsView` modal) and the rail's `sliders` "Legato Settings" destination used to duplicate each other, one real and one placeholder-only. Resolved by moving `SettingsView`'s content — library roots, enrichment, replaygain, audio device, hover-dim, reduced motion, shortcuts — into `src/panels/LegatoSettings.tsx`, restyled onto the Music Map settings panel's GroupHeader/SettingsRow geometry (now shared via `src/panels/SettingsPrimitives.tsx`) and mounted behind the rail destination. The gear button and `SettingsView.tsx` are gone. The `settings` gear glyph went with them and came back for the rail's Settings (#285), so Settings and the map toolbar's map options (`sliders`) no longer share an icon.

---

## The graph

### Nodes

- **44px** album cover or artist photo — the default. Every node that resolves to art shows that art, at every zoom level.
- **Shape carries the node's type.** A release is a **square** — an album cover is a square object, and in the albums graph the square *is* the release. Everything else that carries art is a **circle**: a track showing the cover of the album it belongs to, an artist showing a photograph of themselves. In the mixed tracks graph, where both appear at once, that is the difference between "this is the record" and "this is one track on it".
Selection and hover are surfaces of their own — see "In place on a node" below. Neither changes the node. Do not brighten, scale, or recolor a cover to indicate state; the artwork must stay readable as artwork, and anything a state needs to say gets said on glass next to it.

A 74px concentric ring used to mark the selected node, at `--color-node-ring` with 15px of clearance, following the node's own shape. The card replaced it: at every zoom the app can reach, the card's 255px cover sits over the node and swallows a ring around a 130px one, so the ring had become UI nothing could see. The token went with it.

A node with no art at all falls back to a filled circle in its type color, small enough that the artwork around it carries the eye. (Worth knowing: the solid red node in the mockup is not a fallback state, it is the actual cover of *Struggler* by Genesis Owusu.)

**Resolution.** Node art is a 256px texture for a 44px node, not because 44px needs it but because the graph zooms: a cover grows with the camera, and a HiDPI display already doubles it before that. 256 is what `server/src/cover/store.ts` derives and what the atlas cell in `Canvas.tsx` forces, deliberately the same number so a cover is resampled once rather than twice. Art reaches the canvas by content hash, never by node id — one texture per distinct cover, however many nodes display it, which is what makes covers on every track affordable at all.

### In place on a node

Both states appear at the node, on the canvas, rather than in a panel — Figma frames `31:247` (Hovered) and `31:246` (Selected). The right-hand panel used to become a node inspector the moment anything was selected, which meant looking at a record cost you sight of the one playing. It doesn't any more; it means now playing and nothing else.

**Hover — a plate.** A glass plate carrying the node's title and, below it, its artist. Centred on the node, its top edge tucked behind the node's bottom by 9% of the node's diameter (capped at 23px, the frame's figure against a 255px cover), text starting 15px below the node's edge. Width is whatever the title measures. Both lines are Sometype Mono in `--color-ink`: a title and an artist are both data, and there is no label here to be muted. An artist node has no second line — that is the whole state, not a missing value. It arrives on the same 90ms dwell as the hover dim, so one gesture produces one response.

**Selection — a card.** 665 × 312 of the standard glass, its 255px cover slot centred exactly on the node so the card reads as the node opening rather than as a panel arriving. Beside the cover, a 314px column on the panels' own rhythm — 31px header-to-rule, 16px rule-to-first-row, 33px row pitch, values at 57% — because it is the same rhythm, not a second layout language. `selected artist` / `selected release` / `selected track` in Rubik muted names what you picked; the title and artist under it are mono ink; then `metadata`, its rule, and three rows:

| Artist | Release | Track |
|---|---|---|
| releases | tracks | track no. |
| tracks | length | length |
| top album | release date | release date |

Three rows for every type, so the column never outgrows the cover that sets the card's height. `top album` is play-derived and reads as an em dash until there is play history — the app's one answer for "no value here", and the reason a muted-looking value is acceptable in a card that otherwise obeys the type rule.

The cover in the card is square whatever the node's own shape, following the panel rule rather than the canvas one: this is a glass surface, and every piece of artwork on glass is square. It is also deliberately about twice the size of the nodes around it. Making it match would mean flying the camera to ratio 0.03, where a selected node has no visible neighbourhood left.

**Selecting flies the camera.** Clicking a node zooms until nodes render `SELECT_NODE_PX` (130) across — stated as a size rather than a camera ratio, because the size is what the design cares about. Everything else that navigates to a node — search results, fact links, the hygiene worklist — lands at the same zoom, so arriving from the canvas and arriving from a search leave the graph in the same place. The camera aims the *card* at the middle of the canvas the panels leave free, not the node at the middle of the window: the card reaches ~511px to its node's right, and centring the node put that entire column under the right-hand panel every single time.

Because the working zoom is now much deeper than the 0.7 to 1 it used to be, the initial camera fit deliberately doesn't carry a ratio across from anywhere — carrying one dropped the camera onto 11% of a bbox it had never seen, which is empty canvas more often than not.

Three ways out of a selection, and none of them move the camera: click empty canvas, press Escape, or click the selected node again. The camera stays where it was asked to go.

### Edge palette

Edge color encodes **relationship type**.

Session 4 split the graph into three granularities (artists/albums/tracks), each its own view with its own edge types, none of which ever rendered together — the constraint the original three-color palette had to satisfy was only "mutually distinguishable within one graph." 2026-08-29 replaced those three tab-switched views with one combined graph, live-physics-laid-out, which is what the table below now describes: every one of these 7 types can render together, at once, and the ≥44° clearance they were already spaced at (below) is exactly what makes that safe.

**7 types, all mutually distinguishable, all in the one graph:**

| Token | Value | HSL | Relationship |
|---|---|---|---|
| `--color-edge-performed-by` | `#BF68EB` | 283° 76% 66% | Recording → artist |
| `--color-edge-appears-on` | `#68B6EB` | 203° 76% 66% | Recording → release |
| `--color-edge-released-in` | `#68EB79` | 115° 76% 66% | Recording → year |
| `--color-edge-featured-artist` | `#66EABC` | 159° 76% 66% | Recording → artist (featured) |
| `--color-edge-released-on` | `#EA66A6` | 331° 76% 66% | Recording → label |
| `--color-edge-produced-by` | `#EA9066` | 19° 76% 66% | Recording → credit (producer) |
| `--color-edge-engineered-by` | `#DBEA66` | 67° 76% 66% | Recording → credit (engineer) |

Two real edge types exist in the data but aren't in this palette yet — `performed_credit` and `mixed_by`, added after this table's last pass — and render at a flat fallback grey until a color pass adds them properly (nine hues won't fit the ≥44° clearance rule below without reworking the other seven's spacing too; a real design pass, not a drive-by addition).

`entities/collaboration.ts`'s three derived relations — `same_artist`, `same_label`, `collaborated_with` — are deliberately **not** drawn on the canvas at all any more, combined graph or not: they existed only to make the old albums/artists tab-views (which no longer exist) look connected, and an artist's whole catalogue pairwise-connected by `same_artist` was a dense, unreadable mesh even back when it had only the 2-type albums palette to contend with. The edges themselves still exist in the database — `similarity/similarity.ts`, `facts.ts`, and `articles/recompute.ts` all still depend on them — they just never reach `routes/nodes.ts`'s `/edges` response, so they were never a color-palette concern to begin with.

Edges are 1px (Figma: 0.5px — same sub-pixel reasoning as hairlines).

**One family, every hue.** Identical saturation and lightness (76%/66%) at every hue, no exceptions. The mockup drew its green at 50%/33%, which read as much heavier and darker than its two siblings rather than as a peer; it was normalized to 76%/66% to complete the original set (decided 2026-08-14). It does not get a fourth kind of color — no darker tone for "weaker", no grey for "structural" (the two undrawn-palette types above use grey as a plain fallback, not a deliberate fourth category — the moment they get real hues, that grey goes away). If edges ever need to express strength as well as type, that is opacity or width, not a second color dimension.

The original three types' hues were spaced ~80° apart (283°/203°/115°) — that spacing doesn't scale to ten types without either colliding or leaving no headroom for an eleventh. Session 4's seven new hues are chosen with ≥44° clearance from every *co-rendering* neighbor — spaced ~44-80° apart around the full circle, which is exactly what makes all 7 safe to render together in the combined graph. The original three anchors' exact hex values are untouched — they were measured against the Figma render and are correct; only the *methodology* for adding more is revised here, exactly as invited by this section's own note that the assignment was "provisional... revisit when edge types widen."

The type-to-color assignment is still provisional in the same sense the original three were — no meaningful-order convention (e.g., "hard metadata warmest, personal edges coolest") has been decided, just clearance-based spacing. Revisit if that becomes worth doing deliberately.

### v2: user-colorable types

Decided 2026-08-27: every hex in the table above becomes a **user-editable default**, not a fixed value. The taxonomy itself doesn't change — still nothing beyond hue distinguishes one type from another. What changes is that a user can override any type's hue for themselves, strongest reason being accessibility: the fixed palette optimizes hue-spacing for typical vision, and someone with a color vision deficiency has no way today to pick hues that actually work for them.

The v2 mockup's "links > colours" legend shows 4 swatches (collab/year/style/note) — those are placeholder labels from a WIP mockup, not the real list. The real picker shows all 7 curated types at once (see "Edge palette" above) — one combined graph since 2026-08-29, not a fixed 4 or a per-granularity subset.

**The picker must stay constrained, not a free color wheel.** An unconstrained picker lets a user pick near-identical hues for two types that then render indistinguishably in the same graph, which defeats the entire point of the spacing work above. Offer a curated set of pre-spaced hues at the same 76%/66% saturation/lightness the fixed palette already uses — real choice, including room to pick a CVD-safe subset, without the ability to break the distinguishability guarantee. Exact picker mechanics (how many hue options, whether the app warns on a too-close pick) are an implementation decision for whoever builds this, not fixed here.

Storage: a type → hex override map, most naturally in the existing `settings` key-value store (`server/src/routes/settings.ts` — already a generic string store, no new migration needed for this). Unset types fall back to the curated defaults above.

### Following the theme

The map can't take its colours from CSS. Sigma draws nodes and edges in WebGL, and labels and cluster glows go on 2D canvases, so none of them can use `var(--color-*)`. Only the ground is CSS: sigma's canvases are transparent, over the shell's `--color-canvas`. Everything drawn on top comes from the same tokens, copied into a palette in `src/canvas/Canvas.tsx`:

- **Read from the tokens.** `resolveThemeColors` reads the node fills (`--color-node-*`), the edge colours (`--color-edge`, `--color-edge-fallback` and one `--color-edge-*` per type), the canvas, the three inks, the halo and `--map-glow` through `getComputedStyle` on `<html>`. Each colour goes through `toSigmaColor`, because the translucent tokens come back in CSS4's space-separated `rgb(r g b / a)`, and sigma's colour parser only reads hex and comma `rgb()`/`rgba()`. A token that reads empty or won't parse falls back to `DEFAULT_THEME_COLORS`, which are ink's values.
- **Once per theme change, not per frame.** The palette is held in a ref. An effect keyed on Canvas's `theme` prop (App's `resolvedTheme`) resolves it again, repaints every node's base fill and refreshes sigma. The repaint is needed because a node's fill is baked into the graph when it syncs, so a new palette alone wouldn't reach it. Everything else reads the ref as it draws: the node reducer mixes unfocused nodes toward `canvas`, the edge reducer picks `edge` or a type colour (a user's override first), labels stroke `halo` and fill with `ink`, `ink-2` or `ink-3`, and glows take each artist's cover colour at `--map-glow`'s alpha. Nothing on the map reads the DOM per frame.
- **`data-theme` moves first.** The re-read is only right if `<html data-theme>` already names the new theme when the effect runs. React runs a child's effects before its parent's. While `useTheme` moved `data-theme` in an effect of its own, up in `MainApp`, Canvas read the old theme's tokens and the map stayed one theme behind (#282). `useTheme` now keeps the theme in one module-level store (`src/hooks/useTheme.ts`). Its `update()` moves `data-theme` and the theme-color meta first and only then notifies React, so any render, layout effect or effect that runs for the new theme already sees the new tokens. The test "moves data-theme before any effect below it re-reads the tokens" in `useTheme.spec.tsx` fails if that order is undone.

Two rules keep this working. A new colour on the map is a token, read in `resolveThemeColors`; it's never a hex in `Canvas.tsx`, and never a `getComputedStyle` call per frame. And only `useTheme.ts` moves `data-theme` once React is running (`index.html`'s boot script sets it before that); a component's own effect never does.

---

## Iconography

**proicons**, vendored as real SVG from Iconify into `src/assets/icons/` and rendered through `src/ui/Icon.tsx`.

Every glyph is 24 × 24, `fill="none"`, `stroke="currentColor"`, `stroke-width="1.5"`, round caps and joins. They inherit color and size from their container, so an icon in a muted label row is muted automatically.

Never hand-draw an icon or inline a `<path>`. If a needed glyph is missing, pull it from proicons; if proicons does not have it, that is a design decision, not an implementation one.

Icons in use: `search`, `cancel`, `chevron-down`, `pencil`, `info` (also the player's queue toggle), `computer`, `home`, `cloud` and `globe` (the connection indicator's paths, #118), `pause`, `play`, `volume`, `map`, `database`, `heart`, `tag`, `sliders`, `panel-left-collapse` (the last five vendored for v2's rail and panel-collapse icon — see "The shell (v2)"), `settings` (proicons' gear, the rail's Settings; `sliders` is map options), `list` (proicons' "Bullet List": Collections and wherever a playlist shows), `library` (proicons' "Library": the map/library switch's library tab), `eye` (proicons' actual "Eye" glyph, vendored for the selected-node card's "open full details" button — see "Controls"), and `checkmark`, `subtract`, `spinner`, `volume-mute` for the gpui-kit controls (checkbox marks, Select's selected option, NumberInput's decrement, the Spinner's arc, the muted dock), `more` for a row's menu (#588), `copy` (proicons "Copy") for copying a MusicBrainz ID (#589), and `delete` (proicons "Delete", a bin) for deleting a track or an album from its details (#593).

**On/off state has no filled-glyph convention to reach for.** proicons ships no filled or solid variant for any of its 544 icons, `heart` included — checked directly, not assumed. So the favourites heart's "on" state (`NodeTitleBlock.tsx`, `Favourites.tsx`'s row) isn't a second vendored glyph; `Icon.tsx`'s `filled` prop swaps the same path's `fill="none"` for `fill="currentColor"` at render time. This is the one exception to "every glyph is stroke-only" above, and it's a render-time transform of the existing vendored path, not a hand-drawn one — the thing this section actually rules out.

### Window controls

There are none of the app's own anymore. The window runs with native OS decorations (`tauri.conf.json`'s `decorations: true`) — minimize, maximize/restore, and close are whatever the host platform draws for any other window, in its own conventional position (right on Windows/Linux, left on macOS). This reverses an earlier v2 decision: a frameless window with a custom three-glyph cluster (`spacebar`/`arrow-minimize`/`cancel`) factored into `RightPanelHeader` as `WindowControls.tsx` — removed along with that file once the app went back to native chrome, since a custom cluster answering to nothing the Figma mockup specified was more surface than the plain OS default earned.

---

## Controls

Underline used to be the only button affordance in the app (C-3) — "retry", "rescan", "approve — write to file" and "cancel" all read as the same plain underlined text, so the one irreversible action in the product looked exactly like the one that isn't. Two shapes, `src/ui/Button.tsx`, split by consequence rather than prominence:

| Variant | Looks like | Use |
|---|---|---|
| `link` | Ink text, hover steps to `--color-muted-hi` — no underline | Anything reversible — navigation, retry, resubmit, undo itself. Most actions in the app genuinely are this. |
| `destructive` | A bordered pill: hairline border, rounded-full, padded | The rare action with no undo — currently only "approve — write to file" and its twin in the maintenance view. |

`destructive` is distinguished by shape, not color. The palette has no danger token, deliberately (`--color-*` in tokens.css is glass/ink/muted/edge-hue, full stop — inventing a red for one rare state would be the first exception), so weight carries what color can't: a bordered pill reads as a control to commit to, plain text reads as a link to follow.

**`link`'s underline was removed app-wide 2026-09-02 (issue #30)** — it read badly wherever it appeared, and it was never load-bearing: the hover color-shift to `--color-muted-hi` was already the affordance doing the real work, the underline just rode along. Every "click a title to fly to this node" spot outside the shared component (Favourites' row, the collection panel's maintenance preview and similarity thumbnails, search results) had already converged on plain-text-plus-color-shift with no underline — TagManager's row title was brought in line with that convention first (see "v2: panels without a frame" above); `Button.tsx`'s `link` variant, `ArticleBody.tsx`'s inline article links, and `ConnectionsContent.tsx`'s recordings/personal-edges rows were the three remaining holdouts, fixed in the same pass. `destructive` is untouched — it was never underlined, and its bordered-pill shape is the whole point of that variant.

Both variants share the toggle pill's rounding language (`rounded-full`, no new radius token) and MO-1's motion tokens (`--motion-fast`, `--ease-out`) rather than a literal duration.

### The gpui-kit control set (2026-09-29)

Every interactive primitive in `src/ui/` is now a hand port of [gpui-kit](https://github.com/longbridge/gpui-kit) (Longbridge's GPUI component library, Apache-2.0), drawn in Legato's palette and type. gpui-kit is Rust on GPUI and can't run inside this React webview, so nothing is imported: each component was rebuilt from gpui-kit's source, keeping its geometry, states, motion and keyboard behaviour. Each file's header comment cites the gpui-kit file it came from.

**The rule for conflicts: gpui-kit wins on how a control behaves and is shaped, and Legato keeps its fonts and colours.** Where gpui-kit reaches for its own theme tokens, the mapping is fixed:

| gpui-kit token | Legato token | Note |
|---|---|---|
| `primary` (checked/on/filled) | `--color-ink` | Legato has no accent colour, on purpose. Ink is already "genuinely active state" (see "The one rule") |
| `primary_foreground` (a mark on a filled control) | `--color-canvas` | A switch thumb and a checkmark are cut out of the fill |
| `switch` / `input` (resting control) | `--color-control` | |
| `ring` (focus) | `--color-ring` → `--color-muted-hi` | An alias, not a new hex, so the paper theme follows automatically |
| `popover` surface | The glass recipe | Every popup (tooltip, popover, listbox, dialog, toast) is glass |
| `muted` fill / hover | `--color-hover-wash` | |

The **focus ring** is gpui-kit's everywhere: 3px of `--color-ring` at 50%, hugging the control's own corners. It replaces MO-2's 1px hairline outline, and it's still in `index.css`'s single unlayered rule. A control whose ring belongs on one part of it sets `data-focus-ring="part"` and marks that part with `.focus-ring-part`: the switch's track (not track and label together), the slider's thumb, the checkbox's box. Text fields put it on their well with `.focus-ring-well`.

| Control | File | Geometry and behaviour |
|---|---|---|
| **Switch** | `Switch.tsx` | Replaces v2's 20 × 10 Toggle. 28×16 / **36×20** / 44×24 tracks, 12/16/20 thumbs, 2px inset (1px transparent border + 1px padding, so the focus tint has a line to colour). Off is a `--color-control` track, on is `--color-ink`, and the thumb is `--color-canvas` either way. The thumb travels on `--ease-spring`. Disabled fades only the track, to 50%. Optional clickable label on either side |
| **Slider** | `Slider.tsx`, `sliderMath.ts` | 6px track of ink at 20% (40% while pressed), selected span in full ink. 16px thumb: a 1px ink-50% rim around a canvas core, with a 3px ring growing out on hover, drag and keyboard focus. The value shows in a **tooltip on the thumb** while it's hovered, dragged or focused, replacing v2's always-on readout. Range (two thumbs that never cross), vertical, logarithmic scale, `reverse` fill. Keys: arrows one step, Page Up/Down ten, Home/End the ends. Pointer is captured for drags. `onCommit` fires on release |
| **Checkbox** | `Checkbox.tsx` | 14 / **16** / 20px box, `--radius-small` (gpui-kit's 4px cap, so a checked box never reads as a radio). Checked and indeterminate fill with ink and cut the mark (`checkmark` / `subtract`) out in canvas. The mark fades on `--ease-spring-control` |
| **RadioGroup** | `Radio.tsx` | 16px ring, 8px ink dot scaling in. The group is one tab stop and arrow keys move the selection itself, wrapping and skipping disabled options |
| **Select** | `Select.tsx`, `Listbox.tsx` | Replaces the native `<select>`, whose popup was OS chrome. Inset well (`--color-inset`, hairline, `--radius-control`, no shadow), 32px tall. Glass listbox at least as wide as the trigger, selected option in ink with a checkmark. Keys: WAI-ARIA select-only combobox, including type-ahead |
| **Combobox** | `Combobox.tsx` | A Select you type into to filter (case-insensitive substring). Same well and listbox. Focus stays in the input via `aria-activedescendant` |
| **NumberInput** | `NumberInput.tsx` | Replaces `<input type="number">`. Minus/plus buttons around a text field that parses on Enter or blur, clamps, snaps to step, and reverts non-numbers rather than erasing them. Up/Down step (Shift for ten). `well` or `bare` appearance; `bare` is MetadataFields' inline bpm edit |
| **Tabs** | `Tabs.tsx` | `segmented`: an inset well with a raised `--color-surface-flat` thumb sliding to the active option (the theme and replaygain choices, and the map/library switch as `bare` inside its own glass pill). `underline`: a 2px ink rule sliding under the active label (library albums/tracks). The indicator slides on `--ease-spring`. Active label is ink. Keys: automatic activation, arrows wrap, Home/End |
| **ToggleGroup** | `ToggleGroup.tsx` | Hairline pills, `aria-pressed`, single or multiple. Pressed = hover wash + ink text, which replaces the ColorSwatch ring the Music Map preset pills used to borrow. A single group can have nothing pressed ("custom") |
| **Tooltip** | `Tooltip.tsx`, `floating.ts` | Now at control-chrome scale: `--text-sm`, 8/2px padding. Optional shortcut in a muted Kbd. Slides `--distance-short` out of its trigger as it fades, on `--ease-enter`. **Flips** to the opposite side when its preferred side has no room. Keeps the 400ms dwell, TooltipGroup's hot skip, and C-82's dismiss-on-pointerdown. Keyboard focus shows it; a click's own focus doesn't. `TooltipBubble` is the floating half alone, which the slider uses |
| **Menu** | `Menu.tsx`, `useMenu.ts` | A row's menu (#588): a glass popup of `role="menu"` items, 32px rows at the secondary size on the desktop and 44px at the body size on a phone. Opens from a right-click at the pointer, from a `MoreButton` (`aria-haspopup="menu"`, ↓/↑ open it on the first or last item) or from Shift+F10 and the Menu key. WAI-ARIA's menu keys, typeahead, focus back to where it was opened from. An item does something after the menu closes or swaps the menu for a view of its own (the playlist picker). Clicks, keys and right-clicks inside it never reach the row behind it |
| **Popover** | `Popover.tsx` | Now generic: any trigger, any content. Portaled and positioned by `floating.ts` (so no panel's `overflow-x-hidden` can crop it, which retires #86's width cap), focus moves in on open and back on close, Escape or an outside press closes it. `InfoPopover` is C-1's original (i) shape |
| **Dialog / AlertDialog** | `Dialog.tsx` | Glass surface over a `--color-canvas` 60% wash (never black; the graph stays visible). Focus trap, focus restore, Escape closes. The overlay closes a Dialog but never an AlertDialog. Enters rising `--distance-medium` over `--motion-base`. AlertDialog's initial focus is **cancel**, and a no-undo confirm uses Button's `destructive` pill. Removing a library folder and rebuilding the map now confirm in one, where they used to swap a sentence into the row |
| **Toast** | `Toast.tsx`, `toastContext.ts` | `useToast().show({ title, description?, action?, duration? })`. Glass, `--radius-control`, stacked top right under the header, newest on top. Five seconds by default, paused while the pointer is over the stack. No per-kind colours, because the palette has no semantic hues. `role="status"`. First use: the map rebuild's outcome |
| **Kbd** | `Kbd.tsx` | Keycap: hairline, `--radius-small`, 20px minimum width, Rubik `--text-sm` ink. `muted` is the borderless form used inside a tooltip. The shortcuts list uses it |
| **Progress / ProgressCircle** | `Progress.tsx` | Ink-20% track with ink fill, 4/6/**8**/10px. Indeterminate sweeps a 40% segment. See Motion's progress exception for when each applies. The scan row's stage bar is the `xs` form, and it sweeps when its stage has no total yet instead of sitting at a fake 0% |
| **Skeleton / Shimmer / Spinner** | `Skeleton.tsx`, `Spinner.tsx` | See Motion, "Loops, since the gpui-kit port" |
| **ScrollArea** | `ScrollArea.tsx` | Overlay scrollbar on both side panels. 6px thumb (8px under the pointer or while dragged), inset 4px, at least 48px long, square-ended, `--color-control` stepping to `--color-muted-hi`. Appears on scroll and fades two seconds after the last activity. Vertical only, since every panel pins x closed (#86) |

`Button` (link / destructive) and `ColorSwatch` are unchanged. gpui-kit's button variants were not adopted: the consequence-based split above is a Legato decision that gpui-kit's primary/secondary/ghost set doesn't map onto.

**What this overrode in v2's settings primitives**, for the record:
- The Toggle's rule that state reads from knob position alone, with one resting colour. The track colour changes now. At a glance across a settings panel, the old toggle made every setting look off.
- The Toggle's and Slider's 10px chrome (knob, thumb, 3px track). gpui-kit's sizes are roughly double. The settings rows still sit on the `--spacing-sm` pitch.
- The slider's always-visible Rubik readout. It's the thumb's tooltip now, still Rubik, still a control value rather than library data.
- "None of these have a defined hover/active/focus treatment yet." Every control has gpui-kit's now.

The radio-dot primitive retired on 2026-08-29 has a successor in `Radio.tsx`, though nothing uses a radio group yet.

---

## Motion

The mockup is static, so this is a stated position rather than a measurement, and it follows Daniel's documented rule for his own work: *the UI is the straightest, cleanest thing on the screen — the content is what is flashy.*

- No page transitions, no loading screens, no scroll-triggered reveals, no parallax.
- State changes that need to feel physical — panel pagination, up-next expanding, camera moves to a searched node — get a short ease, 120–200ms.
- The graph's own motion (pan, zoom, drag) is direct manipulation and must never be animated or eased. It tracks the input exactly.
- Nothing animates on a loop *as decoration*. The loops that exist are each a bounded exception below, and each stands for something actually happening.

### Tokens

Every transition in the app draws from this table, in `src/styles/tokens.css`. Since the gpui-kit port (2026-09-29), the durations and curves are gpui-kit's `MotionTokens` defaults. Legato's earlier 90ms instant and 140ms fast were replaced, and `--ease-out` was already gpui-kit's `easing_move` to the digit.

| Token | Value | Use |
|---|---|---|
| `--motion-instant` | 0ms | Press receipt. gpui-kit's `duration_instant`: an acknowledgement that has to be immediate shouldn't wait on a transition at all. |
| `--motion-fast` | 120ms | Hover, colour, small state change, a popup's enter. |
| `--motion-base` | 180ms | Pagination, disclosure, modal entry. |
| `--motion-slow` | 280ms | Larger surfaces arriving (a toast). |
| `--motion-exit` | 120ms | Leaving. Faster than arriving — on the way out the user has already decided; a slow exit is just waiting. |
| `--motion-spring` / `--ease-spring` | 280ms / `linear(…)` | gpui-kit's `spring_move` (280ms period, damping 0.85), sampled into a CSS `linear()` curve, its ~0.6% overshoot included. Control geometry: a switch thumb's travel, a tab indicator's slide. A CSS transition retargets from the live value, so a second toggle mid-travel reverses from where the thumb is, as a real spring does. |
| `--motion-spring-control` / `--ease-spring-control` | 210ms / `linear(…)` | gpui-kit's `spring_control` (180ms period, critically damped). Small reveals: a checkmark fading in, a radio dot scaling up. |
| `--ease-out` | `cubic-bezier(0.2, 0, 0, 1)` | The default. Starts at full speed and decelerates into place — a response to input, not an approach to it. Tailwind's built-in `ease-out` is close but not this; this token is the one to reach for. |
| `--ease-inout` | `cubic-bezier(0.4, 0, 0.2, 1)` | Reserved for things genuinely reversible mid-flight, like a disclosure toggled twice quickly. |
| `--ease-enter` / `--ease-exit` | `(0.16, 1, 0.3, 1)` / `(0.4, 0, 1, 1)` | gpui-kit's popup curves. A tooltip, popover, listbox, dialog or toast arrives on a steep deceleration and leaves on an acceleration. |
| `--distance-short` / `--distance-medium` | 4px / 8px | How far a popup travels as it fades in. A tooltip or popover slides the short distance out of its trigger; a dialog rises the medium one. A transform, so reduced motion drops it and keeps the fade. |

The spring durations are the settle times at gpui-kit's own tolerances, which is why they aren't round. An engine without `linear()` falls back to `--ease-out` via an `@supports` block rather than losing the transition.

**Acknowledge under 100ms, finish under 400ms.** Below roughly 100ms a response reads as instantaneous; past about 400ms attention starts to leave the task. Every control acknowledges the press immediately, even when the real work behind it hasn't returned yet.

**Animate to preserve identity, never to decorate.** Motion earns its place where something moves or changes identity and the user would otherwise have to re-find it — paging the inspector, a ring attaching to a node, a modal arriving over the canvas. It does not earn its place because content simply appeared.

**Never animate live data.** Playback position, elapsed time, waveform progress, volume. A transition here makes the display lag the truth, and a readout that disagrees with the audio is worse than one that steps. Step, do not ease.

**Motion is pre-attentive, so spend it once per interaction.** Movement is the strongest attention-grabbing channel available; two moving things compete and neither is read. One element moves per interaction — the one carrying the meaning.

### Reduced motion means less movement, not less feedback

A blanket `*{transition:none}` reset is the wrong reflex — it strips the feedback that tells someone their click registered. Under `prefers-reduced-motion: reduce`, transforms, translations and scale — the things that move through space and carry vestibular risk — drop to zero duration. Opacity and colour crossfades keep theirs: they carry the same state information without the risk. The base layer implementing this lives in `src/index.css`, deliberately outside any `@layer` block so it outranks Tailwind's utility layer without reaching for `!important`.

### A bounded exception: progress

"Nothing animates on a loop" holds for decoration. It does not hold for progress, which is data about work actually happening, not a mood. Three cases:

- **Determinate progress is data, not decoration.** A scan knows its file count; the enrichment queue knows its remaining jobs. Render the real value — a count, a bar that fills to a number — never a loop standing in for one.
- **Indeterminate and short shows nothing.** Under roughly 400ms, a spinner shown just to prove the wait happened costs more attention than the wait itself. Say nothing and let the result land.
- **Indeterminate and long gets a signal that work is happening.** Past roughly 800ms, silence starts to read as broken. This used to mean one state change and no loop; since the gpui-kit port, a Shimmer on the label, a Spinner beside the control, or an indeterminate Progress sweep are all allowed (see "Loops, since the gpui-kit port" below). Use one, next to whatever started the work, never several.

This is the same attention curve as "Acknowledge under 100ms, finish under 400ms" above, applied to work whose true length isn't known in advance.

### A second bounded exception: revealing overflow

Same principle, a different kind of "not decoration." A marquee that scrolls a truncated title through on hover (`src/ui/ScrollingText.tsx`) is the only way the rest of a cut-off track/album/artist name is ever seen — it isn't a mood, it's the content. It stays bounded the same three ways "Nothing animates on a loop" exists to guard against in the first place:

- **Static until proven otherwise.** Content that fits its container — or that hasn't been hovered yet — renders exactly like `truncate` always has: no measurement artifact, no tell that a marquee mechanism even exists underneath. Motion only appears where there is something a static ellipsis is actually hiding, and even then only in response to a pointer (or keyboard focus) actually landing on that field; it holds still for a beat before it starts, so a glance still reads as static first.
- **Hover-gated, not a wall of them.** Originally reserved for a single prominent field (the currently selected or playing node's title/album/artist) specifically to avoid every row in a list marqueeing at once on a shared timer — "Motion is pre-attentive, so spend it once per interaction" above is exactly that concern. Session issue #31 revised this: the cycle now only runs while the pointer or focus is actually on that one field (`ScrollingText`'s own `hovered` state), snapping back to the start the instant it leaves. That makes the original wall-of-motion failure structurally impossible — at most one field can be hovered at a time — so it's now wired into list rows too: `DataRow`'s value column, and the primary title in Favourites, Playlists, the inline search results list, up-next queue rows, Tag Manager rows, and the connections/facts lists. Still never more than the one row a pointer is actually on.
- **Reduced motion means the exception doesn't apply.** `usePrefersReducedMotion()` (`src/ui/usePrefersReducedMotion.ts` — the same hook `Disclosure.tsx` already uses) forces the plain static ellipsis, same as every other truncated field in the app.

**Nothing is truncated without a static way to read it (issue #86).** The marquee is one reveal, not the only one. It is off under reduced motion and never starts without a pointer. So every truncated field also carries a native `title` with its full text. `ScrollingText` sets it only while the text measurably overflows (`src/ui/overflow.ts`), so a value that fits never gets a tooltip that just repeats it. The few bare `truncate` spans left in the panels set it directly. Prose — a reason, a sentence, a description — wraps rather than truncates. Panel scrollers pin `overflow-x-hidden` as a backstop against a horizontal scrollbar, but that is not how content fits. Anything with an intrinsic width inside a flex row (a range input, a long unbroken word) still has to be allowed to shrink (`min-w-0`) or break (`wrap-anywhere`). Otherwise the backstop quietly crops it.

### Loops, since the gpui-kit port

Relaxed on 2026-09-29 at Daniel's direction, so that gpui-kit's loading primitives could come in with the rest. The same bounds as the other exceptions apply: each loop stands for something the user is waiting on, and each freezes on a readable frame under reduced motion (index.css's global rule zeroes animation duration), never disappearing.

- **Skeleton** (`--motion-skeleton`, 2s): a `--color-placeholder` block the shape of what's loading, breathing between full and half opacity. Opacity only, never a travelling gradient, so a grid of them doesn't read as motion sweeping the page. It's what the library view's unloaded covers and rows, and Legato Settings' loading states, show now.
- **Shimmer** (same period): an ink band travelling through a label that says work is under way ("rebuilding…"). For the label, never a value. Its rest frame is the plain text in its own colour.
- **Spinner** (`--motion-spinner`, 800ms): proicons' own spinner arc, rotating. The progress rules below still decide when one belongs: never for a wait under ~400ms, never where a real count exists.
- **Indeterminate Progress** (`--motion-progress`, 1s): gpui-kit's sweep, for work with a real bar slot but no known total yet.

What's still out: loops as mood. Nothing pulses to draw the eye, and nothing breathes when idle.

### A third bounded exception: the currently-playing halo

Issue #85: the currently playing track gets a soft, pulsing glow on the canvas — `src/canvas/NodePlayingHalo.tsx` — anchored to its node the same way the hover plate and selection card are (`useNodeAnchor`), independent of both: a track can keep playing while the user selects or hovers something else entirely, and nothing on the canvas said so before this. Same "an addition, not a substitution" rule as selection and hover — the node's own rendering never changes, this is a surface next to it.

The pulse itself is the one genuine loop in the app, and it earns the exception "nothing animates on a loop" exists to guard against for the same reason progress does: it isn't decoration, it's a true ongoing state. A static highlight on this node would read as "selected", not "playing" — the two already have their own, different visual language (a card vs. nothing), and playback needed one of its own that says *ongoing* rather than *chosen*. Bounded the same way as the other two exceptions here:

- **Opacity only.** The halo's box-shadow (spread and blur, both fixed) never changes; only the element's opacity breathes between 0.4 and 1, over `--motion-pulse` (1800ms) and `--ease-inout`. Transform/scale carry vestibular risk and are the property reduced motion exists to stop; opacity crossfades don't, and this is built as exactly that, done in a loop.
- **Reduced motion freezes it, doesn't hide it.** A real CSS `@keyframes` animation (`tokens.css`'s `node-halo-pulse`), not one of `Canvas.tsx`'s own rAF loops — so it falls straight under `index.css`'s existing global rule (`animation-duration`/`animation-iteration-count` zeroed under `prefers-reduced-motion` or the settings override) with no bespoke branch. The frame it freezes on is the loop's resting 40% opacity, a plain static halo rather than losing the cue outright.
- **Color, not a new one.** `--color-signal` — already the waveform's and the now-playing page dots' color — rather than inventing a hue for a third "this is playing" surface.
- **Swallowed by the card when the two coincide, on purpose.** If the playing node is also the selected one, `NodeCard`'s 255px cover (drawn after the halo in `Canvas.tsx`'s overlay stack) can fully cover a halo this size — the exact fate DESIGN.md's "Nodes" section already describes for the old selection ring, and for the same reason: the card already shows everything about that node, so a halo underneath has nothing left to add.

---

## Empty and error states

Every panel needs its blank case designed rather than discovered. The pattern: Rubik muted, centered in the panel's content column, one sentence that says what is true and what to do, no illustration.

The catalogue to build against:

| State | Where |
|---|---|
| Library has no roots yet | First run — takes over the whole window |
| Scan running, no nodes yet | Canvas |
| Search matched nothing | Collection panel |
| Node has no cover art | Graph node, similarity thumbnails, now-playing cover |
| Nothing playing | Now-playing panel and transport |
| Queue is empty | Up next |
| No maintenance items | Collection panel — this one is a *success* state and should read as calm, not empty |
| Server not reachable | Whole window, drawn over the shell once the app has run (below) |
| Scan failed | Canvas, with the error and a retry |

**Server not reachable (#119).** H9's shape: what happened as the title ("Can't reach musicbox"), the likely why under it, and one action, `try again`, with "connect to a different server" as a link beside it. The why is a guess from the path the client was using (this computer, the home network, anywhere else), how the health check failed (turned away, no answer, something else answering) and when the server last answered, so it says "probably": asleep, offline since …, stopped or restarting, this device's network changed, this device is offline. A hint follows where there's more to do than try again, such as keep-awake on a server that sleeps. There's no spinner. The client keeps checking in the background, the line under the action says so, and a `try again` that finds nothing says when it ran. The reasons and their words are in `src/connect/unreachable.ts`.

Once the app has run, the state goes over the shell rather than replacing it, the way a dialog does: a `--color-canvas` 60% wash over the stage and panels, and the words on a glass card. The shell stays mounted underneath, with the queue in it, and the player stays above the wash, so whatever is already buffered keeps playing and can still be paused. When there's no shell to keep (a launch with the server already gone, or the sign-in check still waiting), the state takes the whole window, on the bare canvas with the wordmark, like the connect screen.

Issues #50/#57 revised "Nothing playing" specifically: the row above described a static message left sitting in an otherwise-normal panel and transport, and in practice that read as broken chrome rather than a designed empty state. Both surfaces now remove themselves instead of narrating their own emptiness — `TransportDock.tsx` unmounts outright rather than showing every control disabled, and the now-playing panel auto-collapses to `NowPlayingCollapsed`'s narrow column (same collapsed treatment "Panel collapsed (v2)" above already uses for a manual collapse) instead of rendering the old "nothing playing" paragraph.

Issue #87 revised this once more: that collapsed idle column had grown its own quick-play button (queues a random recording from the library) as the one way back in, since the panel could no longer be expanded into at all while idle — but that put a floating suggestion over the bare canvas any time playback was idle, whether or not the user had ever looked at the panel. The collapsed idle column is now genuinely empty, matching the rest of this row's "remove itself" pattern with no addition. The quick-play button moved to `NowPlayingPanel`'s own idle state instead — the "nothing playing" paragraph this section originally described, still muted and centered, now paired with the quick-play affordance — reachable only by the user explicitly expanding the panel (the right header's expand control is no longer forced inert while idle), matching the general rule that this panel's expanded/collapsed state is the user's own toggle, not something playback state overrides.

---

## Words

The app is read by people who have never heard of a graph, a server or a queue. The code keeps its own names; the screen uses these.

| In the code | On the screen | Why |
|---|---|---|
| node | artist, album, track, or "dot" where it's the mark itself ("dot size") | Nobody owns a node. |
| edge | line ("Colour lines by type", "line width") | The map options said "edges" in one row and "line" in the next. |
| credit (a node type) | people ("People labels", the map options' "people" row, the phone library's fourth tab); by role on the map's chips: producers, engineers, mixers, mastering, players, others | It was "producers" on the desktop's chip, "credits" on the phone's, and "people" in Insights and search. They're producers, engineers, mixers and players. Since #592 the map shows them a role at a time; Insights and search still say people. A record's Credits tab keeps its name: that's the list of who did what on it. |
| enrichment, enrich job | lookups, looking things up ("Look up metadata online", "Lookups to confirm", "1,204 lookups to go") | The Settings switch already said it this way. |
| scan stages (`collapse`, `enrich_queued`, …) | find files, read tags, match tracks, join duplicates, lay out the map, queue lookups | |
| legato-server | Legato, or "Legato's server" where the server is the point | The launch said "starting legato-server…". |
| owner, server (in the desktop app on the server it carries) | "Choose a password for Legato", "owner · on this computer" | `src/auth/gateCopy.ts`. A browser on `/setup` and the app pointed at another machine keep "owner" and "server": there, those are what's being set up. |

## Working rules

1. **Tokens, not values.** No hex, no px radius, no blur value inline in a component. If something needs a value that is not a token, add the token.
2. **Hairlines are 1px with alpha.** Never sub-pixel.
3. **Rubik is UI, Mono is metadata from a disk file.** *(v2)* Library data — raw tag or derived stat — is mono ink; the app's own interactive state (a slider readout, a toggle's on/off) is Rubik control-color. No exceptions.
4. **Artwork is reproduced, not styled.** Square in panels, circular in the graph, never tinted or filtered.
5. **Panels stay translucent.** Blur may degrade to `--color-surface-flat`; opacity may not go to 1.
6. **Two sizes, not a ramp.** *(v2)* 16px for every panel label and value; 12px only for control chrome (settings labels, slider/toggle readouts, tooltips). Reach for weight before inventing a third size.
7. **Controls come from `src/ui/`, and they're gpui-kit's.** *(2026-09-29)* A new interactive control is a port of the matching gpui-kit component in Legato's tokens, never a native form control (`<select>`, `<input type="range">`, `<input type="number">`) and never a one-off. See "The gpui-kit control set".

---

## Related

| File | What it owns |
|---|---|
| [AGENTS.md](AGENTS.md) | How to work in this repo |
| `src/styles/tokens.css` | The values, machine-readable |
| `src/ui/Icon.tsx` | The icon set |
