// SPDX-License-Identifier: Apache-2.0
'use client'

import { useMemo } from 'react'
import {
  CHART_SIZE_MM,
  baselineDropMm,
  chartStatusText,
  drawChart,
  fillGrey,
  lineWidthMm,
  paperSizeText,
  type ChartDefinition,
  type ChartResult,
  type Primitive,
  type Tone,
  type UnitSystem,
} from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Badge } from '../../ui/badge'

function strokeInk(tone: Tone | undefined, color: string | undefined, monochrome: boolean): string {
  if (!monochrome && color) return color
  if (tone === 'halftone' || tone === 'screened') return '#7a7a7a'
  return '#18181b'
}

function renderChartPrimitive(p: Primitive, idx: number, monochrome: boolean) {
  switch (p.kind) {
    case 'line':
      return (
        <line
          key={idx}
          x1={p.a.x}
          y1={p.a.y}
          x2={p.b.x}
          y2={p.b.y}
          stroke={strokeInk(p.tone, p.color, monochrome)}
          strokeWidth={lineWidthMm(p)}
          strokeDasharray={p.dash ? p.dash.join(' ') : undefined}
          strokeLinecap="butt"
        />
      )
    case 'stroke':
      return (
        <polyline
          key={idx}
          points={p.points.map((pt) => `${pt.x},${pt.y}`).join(' ')}
          fill="none"
          stroke={strokeInk(undefined, p.color, monochrome)}
          strokeWidth={p.widthMm}
          strokeOpacity={p.opacity}
        />
      )
    case 'rect':
      return (
        <rect
          key={idx}
          x={p.at.x}
          y={p.at.y}
          width={p.size.x}
          height={p.size.y}
          fill="none"
          stroke={strokeInk(p.tone, p.color, monochrome)}
          strokeWidth={lineWidthMm(p)}
        />
      )
    case 'circle':
      return (
        <circle
          key={idx}
          cx={p.at.x}
          cy={p.at.y}
          r={p.r}
          fill="none"
          stroke={strokeInk(p.tone, p.color, monochrome)}
          strokeWidth={lineWidthMm(p)}
          strokeDasharray={p.dash ? p.dash.join(' ') : undefined}
        />
      )
    case 'fill': {
      const g = Math.round(fillGrey(p.grey, p.tone) * 255)
        .toString(16)
        .padStart(2, '0')
      const fill = !monochrome && p.color ? p.color : `#${g}${g}${g}`
      return <polygon key={idx} points={p.points.map((pt) => `${pt.x},${pt.y}`).join(' ')} fill={fill} stroke="none" />
    }
    case 'text': {
      const fontSize = p.size / 0.72
      const baselineY = p.at.y + baselineDropMm(p)
      return (
        <text
          key={idx}
          x={p.at.x}
          y={baselineY}
          fontSize={fontSize}
          textAnchor={p.anchor}
          fontFamily={p.fontFamily ?? 'Helvetica, Arial, sans-serif'}
          fontWeight={p.bold ? 'bold' : undefined}
          fontStyle={p.italic ? 'italic' : undefined}
          fill={strokeInk(p.tone, p.color, monochrome)}
          transform={p.rotate ? `rotate(${p.rotate} ${p.at.x} ${p.at.y})` : undefined}
        >
          {p.text}
        </text>
      )
    }
    default:
      return null
  }
}

export interface ChartLivePreviewProps {
  readonly evaluated: ChartResult | null
  readonly definition: ChartDefinition | null
  readonly validationError: string | null
  readonly units: UnitSystem
  readonly monochrome: boolean
}

/**
 * Live WYSIWYG chart preview rendered directly from `@permitzip/bim-kernel`'s
 * `evaluateChart` + `drawChart` primitives — the exact geometry sheets and PDFs print.
 */
export function ChartLivePreview({ evaluated, definition, validationError, units, monochrome }: ChartLivePreviewProps) {
  const size = definition?.size ?? CHART_SIZE_MM.default
  const primitives = useMemo(() => {
    if (!evaluated) return []
    return drawChart(evaluated, { x: 0, y: 0 }, size)
  }, [evaluated, size])

  const refused = validationError ?? (evaluated && 'refused' in evaluated ? evaluated.refused : null)
  const statuses = useMemo(() => {
    if (!evaluated || 'refused' in evaluated) return []
    return evaluated.drawing.statuses.map(chartStatusText).filter((s): s is string => Boolean(s))
  }, [evaluated])

  const seriesCount = evaluated && !('refused' in evaluated) ? evaluated.drawing.series.length : 0

  return (
    <div className="flex flex-col gap-2.5" data-testid="chart-live-preview">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{paperSizeText(size.x, size.y, units)} on paper</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {!refused && evaluated && !('refused' in evaluated) && (
            <Badge variant="outline" className="text-[11px] font-normal">
              {seriesCount} series
            </Badge>
          )}
          {statuses.map((s) => (
            <Badge key={s} variant="secondary" className="text-[11px] font-normal">
              {s}
            </Badge>
          ))}
        </div>
      </div>

      <div className="overflow-hidden rounded-md border border-border bg-muted/40 p-2">
        {definition ? (
          <svg
            role="img"
            aria-label="Live chart preview"
            data-testid="chart-preview-svg"
            viewBox={`-1 -1 ${size.x + 2} ${size.y + 2}`}
            className="block h-auto max-h-[380px] w-full rounded-sm border border-border bg-white"
          >
            <rect x={0} y={0} width={size.x} height={size.y} fill="#ffffff" />
            {primitives.map((p, idx) => renderChartPrimitive(p, idx, monochrome))}
          </svg>
        ) : (
          <div className="flex h-52 items-center justify-center rounded-sm border border-dashed border-border bg-background px-4 text-center text-xs text-muted-foreground">
            Finish the chart settings on the left to preview the drawing.
          </div>
        )}
      </div>

      {refused && (
        <Alert variant="destructive" data-testid="chart-preview-refusal">
          <AlertTitle className="text-xs">Chart cannot be drawn yet</AlertTitle>
          <AlertDescription className="text-xs">{refused}</AlertDescription>
        </Alert>
      )}
    </div>
  )
}
