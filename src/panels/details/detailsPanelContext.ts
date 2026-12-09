import { createContext } from 'react'

/** Whether the details panel is open (Legato v4, #635). The map's card
 * reads it: with the panel open, a selection shows in the panel, and the
 * card would only say the same thing again over the map. */
export const DetailsPanelOpenContext = createContext(false)
