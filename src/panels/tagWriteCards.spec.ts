import { describe, expect, it } from 'vitest'
import type { TagWrite } from './healthData'
import { cardByline, cardHeading, cardStatusLine, sharedChanges, tagWriteCards, writeTitle } from './tagWriteCards'

/* #667: Library health's tag writes as cards, an edit's under one. */

function write(id: number, over: Partial<TagWrite> = {}): TagWrite {
  return {
    id,
    file_id: id,
    status: 'pending_review',
    diff_json: JSON.stringify([{ field: 'label', oldValue: 'EMI', newValue: 'Apple' }]),
    requested_at: '',
    written_at: null,
    reverted_at: null,
    error_message: null,
    edit_id: null,
    file_path: `/music/Abbey Road/${id}.flac`,
    track_id: 100 + id,
    track_title: `Track ${id}`,
    album_id: 5,
    album_title: 'Abbey Road',
    artist: 'The Beatles',
    edit_node_id: null,
    edit_node_type: null,
    edit_node_title: null,
    ...over,
  }
}

const edit = (id: number, editId: number, type: string, title: string, over: Partial<TagWrite> = {}) =>
  write(id, { edit_id: editId, edit_node_id: editId * 10, edit_node_type: type, edit_node_title: title, ...over })

describe('tagWriteCards', () => {
  it("puts an edit's writes under one card where its newest one falls, and each lone write on its own", () => {
    const cards = tagWriteCards([write(9), edit(8, 2, 'release', 'Abbey Road'), write(7), edit(6, 2, 'release', 'Abbey Road')])
    expect(cards.map((c) => [c.key, c.writes.map((w) => w.id)])).toEqual([
      ['write-9', [9]],
      ['edit-2', [8, 6]],
      ['write-7', [7]],
    ])
  })
})

describe("a card's words", () => {
  it('heads an edit with the node it was made on, and says what it is and how many files', () => {
    const [album] = tagWriteCards([edit(2, 1, 'release', 'Abbey Road'), edit(1, 1, 'release', 'Abbey Road')])
    expect(cardHeading(album!)).toEqual({ title: 'Abbey Road', nodeId: 10 })
    expect(cardByline(album!)).toBe('album · The Beatles · 2 files')

    const [artist] = tagWriteCards([edit(3, 2, 'artist', 'Low', { album_title: 'Things' }), edit(4, 2, 'artist', 'Low')])
    expect(cardByline(artist!)).toBe('artist · 2 files')

    const [track] = tagWriteCards([edit(5, 3, 'recording', 'Something')])
    expect(cardByline(track!)).toBe('track · The Beatles · Abbey Road')
  })

  it('heads a lone write with its track, and falls back to its file, then to its number', () => {
    expect(cardHeading(tagWriteCards([write(1)])[0]!)).toEqual({ title: 'Track 1', nodeId: 101 })
    expect(writeTitle(write(2, { track_title: null, track_id: null }))).toBe('2.flac')
    expect(writeTitle(write(3, { track_title: null, track_id: null, file_path: null }))).toBe('A file no longer in the library')
    const old: TagWrite = { id: 4, file_id: 4, status: 'written', diff_json: '[]', requested_at: '', written_at: null, reverted_at: null, error_message: null }
    expect(writeTitle(old)).toBe('Tag write #4')
  })

  it('says one state when the writes agree, and how many are in each when they don’t', () => {
    expect(cardStatusLine(tagWriteCards([edit(1, 1, 'release', 'A'), edit(2, 1, 'release', 'A')])[0]!)).toBe('waiting for review')
    const mixed = tagWriteCards([
      edit(1, 1, 'release', 'A', { status: 'written' }),
      edit(2, 1, 'release', 'A', { status: 'written' }),
      edit(3, 1, 'release', 'A', { status: 'failed' }),
    ])[0]!
    expect(cardStatusLine(mixed)).toBe("2 written · 1 couldn't write")
  })
})

describe('sharedChanges', () => {
  it('gives the changes once when every file makes them, with the old value only when they all had it', () => {
    const same = tagWriteCards([edit(1, 1, 'release', 'A'), edit(2, 1, 'release', 'A')])[0]!
    expect(sharedChanges(same)).toEqual([{ field: 'label', oldValue: 'EMI', newValue: 'Apple' }])

    const olds = tagWriteCards([
      edit(1, 1, 'release', 'A'),
      edit(2, 1, 'release', 'A', { diff_json: JSON.stringify([{ field: 'label', oldValue: '', newValue: 'Apple' }]) }),
    ])[0]!
    expect(sharedChanges(olds)).toEqual([{ field: 'label', oldValue: null, newValue: 'Apple' }])
  })

  it('gives nothing to share when the files change differently', () => {
    const card = tagWriteCards([
      edit(1, 1, 'artist', 'Low'),
      edit(2, 1, 'artist', 'Low', { diff_json: JSON.stringify([{ field: 'artist', oldValue: 'Low; Mimi', newValue: 'LOW; Mimi' }]) }),
    ])[0]!
    expect(sharedChanges(card)).toBeNull()
  })
})
