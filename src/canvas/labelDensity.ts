/* Which map labels get drawn.
 *
 * Every label the map could draw (an artist, a credit, a focused cluster's
 * records) is a candidate with a box on screen. Labels are placed greedily
 * in rank order, and one whose box would overlap a label already placed is
 * skipped, so the map stays legible at every zoom and zooming in reveals the
 * rest.
 *
 * The desktop ranks by what's focused, then kind, then dot size, and has no
 * cap. A phone (the Legato Mobile v2 handoff's open item) draws labels at
 * PHONE_LABEL_SCALE of the desktop size, never under PHONE_LABEL_MIN_PX, and
 * at most PHONE_LABEL_CAP of them: the selected or centred node first, then
 * its focused cluster, then artists by their number of records and then
 * tracks. A 390px screen holds a dozen labels before it reads as a list.
 *
 * Legato v4 (#638), lines keep clear, step 3 of 3: labels step aside. With
 * "Keep lines clear" on, a label has four places, tried in LABEL_SPOTS
 * order, and takes the first that overlaps neither a label already placed
 * nor a line it has nothing to do with (edgeRouting.ts's LineIndex says
 * which). One with no place free of lines takes the first that's free of
 * labels, as it would have before v4 (WHEN_LINES_BLOCK), so a line can
 * move a label but never costs one; with no place free of labels it's
 * skipped, as an overlapping label always was. The order the labels come in
 * is unchanged, so the selected node, the playing node and a phone's
 * centred node are still placed first. */

export const PHONE_LABEL_SCALE = 0.8
export const PHONE_LABEL_MIN_PX = 11
export const PHONE_LABEL_CAP = 12

/** A desktop label size, in px, as a phone draws it. */
export function phoneLabelSize(desktopPx: number): number {
  return Math.max(PHONE_LABEL_MIN_PX, desktopPx * PHONE_LABEL_SCALE)
}

export type LabelBox = { left: number; top: number; right: number; bottom: number }

function overlaps(a: LabelBox, b: LabelBox): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
}

/** Where a label may sit around its dot, in the order it tries them: its
 * own side first (the right, or the left where the right would run under a
 * panel or off a phone's edge), then the other side, then above and below. */
export type LabelSpot = 'right' | 'left' | 'above' | 'below'

export function labelSpots(preferLeft: boolean): LabelSpot[] {
  return preferLeft ? ['left', 'right', 'above', 'below'] : ['right', 'left', 'above', 'below']
}

/** A label to place: its box in its first spot, and the boxes of the
 * others in the order it tries them, when it may step aside. */
export type LabelCandidate = { key: string; box: LabelBox; alternatives?: readonly LabelBox[] }

/** What a label does when every one of its places has a line through it
 * (#638). The handoff skipped it, but on a dense map that took most
 * artists' names, so the choice made was to fall back to the first place
 * free of other labels, where it would have gone before v4. 'skip' is the
 * handoff's rule, kept for the spec that holds it. */
export type WhenLinesBlock = 'fall-back' | 'skip'
export const WHEN_LINES_BLOCK: WhenLinesBlock = 'fall-back'

export type PlaceOptions = {
  cap?: number
  /** Whether a line the label has nothing to do with passes through this
   * box (#638). */
  blocked?: (key: string, box: LabelBox) => boolean
  whenLinesBlock?: WhenLinesBlock
}

/** Places labels in the order given, each in the first of its places that
 * overlaps no label already placed and no line blocks, until `cap` are
 * placed. Returns each placed key with the place it took: 0 for its box, 1
 * on for its alternatives. */
export function placeLabels(
  ranked: Iterable<LabelCandidate>,
  { cap = Infinity, blocked, whenLinesBlock = WHEN_LINES_BLOCK }: PlaceOptions = {},
): Map<string, number> {
  const placed = new Map<string, number>()
  const boxes: LabelBox[] = []
  for (const candidate of ranked) {
    if (placed.size >= cap) break
    const places = candidate.alternatives ? [candidate.box, ...candidate.alternatives] : [candidate.box]
    // The first place free of labels, whatever lines cross it.
    let fallBack = -1
    let chosen = -1
    for (let i = 0; i < places.length; i++) {
      const box = places[i]
      if (boxes.some((other) => overlaps(box, other))) continue
      if (fallBack < 0) fallBack = i
      if (blocked?.(candidate.key, box)) continue
      chosen = i
      break
    }
    if (chosen < 0 && whenLinesBlock === 'fall-back') chosen = fallBack
    if (chosen < 0) continue
    boxes.push(places[chosen])
    placed.set(candidate.key, chosen)
  }
  return placed
}

/** Places labels in the order given, skipping any whose box overlaps one
 * already placed, until `cap` are placed. Returns the placed keys. */
export function placeGreedily(ranked: Iterable<{ key: string; box: LabelBox }>, cap = Infinity): Set<string> {
  return new Set(placeLabels(ranked, { cap }).keys())
}

/* What a phone ranks a label by. `pinned` is the selected node, or the node
 * the camera last centred; `kindRank` orders artists before credits before
 * records; `records` and `tracks` are an artist's (a record's tracks, a
 * credit's connections go in `tracks`). */
export type LabelRank = {
  pinned: boolean
  focused: boolean
  kindRank: number
  records: number
  tracks: number
  title: string
}

export function compareLabelRank(a: LabelRank, b: LabelRank): number {
  return (
    Number(b.pinned) - Number(a.pinned) ||
    Number(b.focused) - Number(a.focused) ||
    a.kindRank - b.kindRank ||
    b.records - a.records ||
    b.tracks - a.tracks ||
    a.title.localeCompare(b.title)
  )
}

/** The phone's density rule: rank, then place at most PHONE_LABEL_CAP. */
export function choosePhoneLabels(candidates: readonly { key: string; box: LabelBox; rank: LabelRank }[], cap = PHONE_LABEL_CAP): Set<string> {
  return new Set(choosePhoneLabelPlaces(candidates, { cap }).keys())
}

/** The same, with each label's place, when labels may step aside (#638). */
export function choosePhoneLabelPlaces(
  candidates: readonly (LabelCandidate & { rank: LabelRank })[],
  { cap = PHONE_LABEL_CAP, blocked }: PlaceOptions = {},
): Map<string, number> {
  return placeLabels(
    [...candidates].sort((a, b) => compareLabelRank(a.rank, b.rank)),
    { cap, blocked },
  )
}
