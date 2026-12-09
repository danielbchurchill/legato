import type { Settings } from '../hooks/useSettings'
import { InsightsPanel } from '../panels/InsightsPanel'
import { useMapDraws } from '../panels/mapShow'
import { TouchLayoutContext } from '../ui/touchLayout'
import { PageScroller } from './PhonePage'

/* Insights on the phone (Legato v4, #644), from You: the desktop's Insights
 * panel (#468) in the pushed-page frame, under "Insights" in text-display,
 * its cards the page's width as the phone's grouped cards. A name opens its
 * details over the page, and back comes back to it; "Show on map" shows the
 * map tab, lighting what the card names (PhoneShell). The map's chips say
 * what it leaves out, so a person is read by their roles (#592). */

type InsightsPageProps = {
  settings: Settings
  onOpenNode: (id: number) => void
  onShowOnMap: (ids: number[]) => void
}

export function InsightsPage({ settings, onOpenNode, onShowOnMap }: InsightsPageProps) {
  const drawsNode = useMapDraws(settings)
  return (
    <TouchLayoutContext.Provider value={true}>
      <PageScroller className="px-[16px]">
        <h1 className="pb-[4px] text-display text-[var(--color-ink)]">Insights</h1>
        <InsightsPanel phone onOpenNode={onOpenNode} onShowOnMap={onShowOnMap} drawsNode={drawsNode} />
      </PageScroller>
    </TouchLayoutContext.Provider>
  )
}
