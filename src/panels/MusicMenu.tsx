import { Menu } from '../ui/Menu'
import type { Align, Placement } from '../ui/floating'
import type { MenuAction, MenuHandle } from '../ui/useMenu'
import { useMusicActions, type MusicTarget, type QueueTracks } from './musicActions'

/* A track's or an album's row menu (#588): the items musicActions.tsx
 * names, in ui/Menu.tsx's menu, built only while it's open. */

type MusicMenuProps = {
  menu: MenuHandle
  target: MusicTarget
  queueTracks: QueueTracks
  /** Items only this place has, after the shared ones: the phone's go to
   * album, edit tags, change cover. */
  extra?: MenuAction[]
  size?: 'md' | 'sheet'
  placement?: Placement
  align?: Align
}

export function MusicMenu(props: MusicMenuProps) {
  if (!props.menu.open) return null
  return <OpenMusicMenu {...props} />
}

function OpenMusicMenu({ menu, target, queueTracks, extra = [], size = 'md', placement, align }: MusicMenuProps) {
  const actions = useMusicActions(target, queueTracks, { sheet: size === 'sheet' })
  return (
    <Menu
      menu={menu}
      label={target.kind === 'album' ? 'Album' : 'Track'}
      items={[...actions, ...extra]}
      size={size}
      placement={placement}
      align={align}
    />
  )
}
