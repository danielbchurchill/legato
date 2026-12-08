import { IconButton } from '../../ui/IconButton'
import type { NodeDetail } from '../useNodeDetail'
import { useFavourite } from '../useFavourite'

/* The heart on a node's details, the panel's and the phone's sheet's. */
export function FavouriteButton({ node, sheet = false }: { node: NodeDetail; sheet?: boolean }) {
  const [isFavourite, toggle] = useFavourite(node.id, node.is_favourite)
  return (
    <IconButton
      icon="heart"
      label={isFavourite ? 'Remove from favourites' : 'Add to favourites'}
      filled={isFavourite}
      active={isFavourite}
      aria-pressed={isFavourite}
      onClick={toggle}
      // The sheet's ghost: 44px, the handoff's 21px glyph, no tooltip on
      // touch.
      {...(sheet ? { size: 44, iconSize: 21, tooltip: false } : {})}
    />
  )
}
