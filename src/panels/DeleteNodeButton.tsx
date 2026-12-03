import { useAccount } from '../auth/accountContext'
import { IconButton } from '../ui/IconButton'
import { requestDelete } from './trashApi'

/* Delete, on a track's or an album's details (#593): beside the heart, the +
 * and edit tags, for the server's owner only. It asks first, in the
 * confirmation the shell keeps (DeleteMusic.tsx), as the row menus' delete
 * does. */
export function DeleteNodeButton({ node }: { node: { id: number; type: string; title: string } }) {
  const owner = useAccount()?.role === 'owner'
  if (!owner || (node.type !== 'recording' && node.type !== 'release')) return null
  const kind = node.type === 'release' ? 'album' : 'track'
  return (
    <IconButton
      icon="delete"
      label={kind === 'album' ? 'Delete this album' : 'Delete this track'}
      onClick={() => requestDelete({ kind, id: node.id, title: node.title })}
    />
  )
}
