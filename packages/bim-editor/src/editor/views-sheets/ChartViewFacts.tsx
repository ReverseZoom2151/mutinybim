import { CHART_SIZE_MM, chartSource, paperSizeText, type BimElement, type ChartDefinition, type UnitSystem } from '@permitzip/bim-kernel'
import Pencil from 'lucide-react/icons/pencil'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'

/** What a chart view reads, how big it prints, and the button to edit it. It has no scale, crop, discipline or linked models to set. */
export function ChartViewFacts({
  chart,
  elements,
  units,
  canEdit = true,
  blockedReason = 'Read-only',
  onEdit,
}: {
  readonly chart: ChartDefinition
  readonly elements: Readonly<Record<string, BimElement>> | undefined
  readonly units: UnitSystem
  readonly canEdit?: boolean
  readonly blockedReason?: string
  readonly onEdit?: () => void
}) {
  const size = chart.size ?? CHART_SIZE_MM.default
  const reads = chart.sources.map((s) => {
    const viewId = s.params?.viewId
    const view = typeof viewId === 'string' ? elements?.[viewId] : undefined
    return view?.kind === 'view' && !view.deleted ? view.name : (chartSource(s.source)?.label ?? s.source)
  })
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="chart-view-facts">
      <p className="min-w-0 break-words">Reads: {[...new Set(reads)].join(', ')}</p>
      <p className="text-muted-foreground">{paperSizeText(size.x, size.y, units)} on paper. Drag its corners on a sheet to resize it.</p>
      {onEdit && (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex w-fit">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canEdit}
                onClick={onEdit}
                data-testid="edit-chart-button"
              >
                <Pencil className="size-3.5" aria-hidden />
                Edit chart…
              </Button>
            </span>
          </TooltipTrigger>
          {!canEdit && <TooltipContent>{blockedReason}</TooltipContent>}
        </Tooltip>
      )}
      <p className="text-muted-foreground">It redraws when what it reads changes. Scripts can also update it with charts.update.</p>
    </div>
  )
}
