import { scaleLinear, scaleTime } from 'd3-scale'
import { area, curveStepAfter, line } from 'd3-shape'
import { timeFormat } from 'd3-time-format'
import { useEffect, useRef, useState } from 'react'
import type { ScheduleStep } from './api'

export type Series = { times: Date[]; values: number[] }
export type Marker = { at: Date; label: string; kind: 'forecast' | 'actual' }

type Props = {
  measuredAir?: Series
  measuredCore?: Series
  fitCore?: Series
  simulatedAir?: Series
  simulatedCore?: Series
  /** Likely range of the simulated core, drawn as a shaded area. */
  band?: { times: Date[]; low: number[]; high: number[] }
  target: number
  /** Vertical line where the simulation starts. */
  start: { at: Date; label: string }
  markers: Marker[]
  /** Oven steps drawn as draggable points; null hides them. */
  schedule: ScheduleStep[] | null
  /** A click on the chart (not on a point): its time, and the oven step it would add there. */
  onClick: (at: Date, step: ScheduleStep) => void
  onScheduleChange: (steps: ScheduleStep[]) => void
  cursor: 'col-resize' | 'crosshair'
}

const HEIGHT = 520
const MARGIN = { left: 44, right: 16, top: 12, bottom: 28 }
const FIVE_MINUTES = 5 * 60 * 1000
const formatClock = timeFormat('%H:%M')

function getNearestIndex(times: Date[], at: Date): number {
  let best = 0
  for (let i = 1; i < times.length; i++) {
    if (Math.abs(+times[i] - +at) < Math.abs(+times[best] - +at)) best = i
  }
  return best
}

function getValueAt(series: Series | undefined, at: Date): number | null {
  if (!series?.times.length || at < series.times[0] || at > series.times[series.times.length - 1]) return null
  return series.values[getNearestIndex(series.times, at)]
}

export function Chart(props: Props) {
  const { target, start, schedule } = props
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(900)
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null)
  const [dragged, setDragged] = useState<number | null>(null)
  const pressedAt = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    const element = container.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const all = [props.measuredAir, props.measuredCore, props.simulatedAir, props.simulatedCore].filter(
    (s): s is Series => !!s && s.times.length > 0,
  )
  const first = Math.min(...all.map((s) => +s.times[0]), +start.at)
  // 5 % room on the right for the labels of markers at the very end.
  const last = Math.max(...all.map((s) => +s.times[s.times.length - 1]))
  const x = scaleTime()
    .domain([new Date(first), new Date(last + (last - first) * 0.05)])
    .range([MARGIN.left, width - MARGIN.right])
  const highest = Math.max(...all.flatMap((s) => s.values), ...(schedule ?? []).map((s) => s.celsius), target)
  const y = scaleLinear()
    .domain([0, Math.ceil((highest + 10) / 20) * 20])
    .range([HEIGHT - MARGIN.bottom, MARGIN.top])

  const path = (series: Series | undefined, step = false) => {
    if (!series) return ''
    const generator = line<number>()
      .x((_, i) => x(series.times[i]))
      .y((v) => y(v))
    if (step) generator.curve(curveStepAfter)
    return generator(series.values) ?? ''
  }

  const band = props.band
  const bandPath = band
    ? (area<number>()
        .x((i) => x(band.times[i]))
        .y0((i) => y(band.low[i]))
        .y1((i) => y(band.high[i]))(band.times.map((_, i) => i)) ?? '')
    : ''

  const getPointer = (event: React.PointerEvent) => {
    const box = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }
  const getStepAt = (px: number, py: number): ScheduleStep => ({
    at: new Date(Math.max(+start.at, Math.round(+x.invert(px) / FIVE_MINUTES) * FIVE_MINUTES)),
    celsius: Math.min(300, Math.max(0, Math.round(y.invert(py)))),
  })

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const pointer = getPointer(event)
    setHover(pointer)
    if (dragged !== null && schedule) {
      props.onScheduleChange(schedule.map((s, i) => (i === dragged ? getStepAt(pointer.x, pointer.y) : s)))
    }
  }
  const handlePointerUp = (event: React.PointerEvent<SVGSVGElement>) => {
    const pointer = getPointer(event)
    const pressed = pressedAt.current
    pressedAt.current = null
    if (dragged !== null) {
      setDragged(null)
      return
    }
    if (!pressed || Math.hypot(pointer.x - pressed.x, pointer.y - pressed.y) > 4) return
    props.onClick(x.invert(pointer.x), getStepAt(pointer.x, pointer.y))
  }

  const hoverTime = hover ? x.invert(hover.x) : null
  const tooltipRows = hoverTime
    ? [
        ['air', getValueAt(props.measuredAir, hoverTime)],
        ['core', getValueAt(props.measuredCore, hoverTime)],
        ['simulated air', getValueAt(props.simulatedAir, hoverTime)],
        ['simulated core', getValueAt(props.simulatedCore, hoverTime)],
        ['likely from', getValueAt(band && { times: band.times, values: band.low }, hoverTime)],
        ['likely to', getValueAt(band && { times: band.times, values: band.high }, hoverTime)],
      ].filter((row): row is [string, number] => row[1] !== null)
    : []

  return (
    <div className="chart" ref={container}>
      <svg
        width={width}
        height={HEIGHT}
        style={{ cursor: dragged !== null ? 'grabbing' : props.cursor }}
        onPointerDown={(event) => {
          pressedAt.current = getPointer(event)
        }}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => setHover(null)}
      >
        {y.ticks(8).map((t) => (
          <g key={`y${t}`}>
            <line x1={MARGIN.left} x2={width - MARGIN.right} y1={y(t)} y2={y(t)} className="grid" />
            <text x={MARGIN.left - 6} y={y(t)} className="tick" textAnchor="end" dominantBaseline="middle">
              {t}
            </text>
          </g>
        ))}
        {x.ticks(10).map((t) => (
          <text key={`x${+t}`} x={x(t)} y={HEIGHT - 8} className="tick" textAnchor="middle">
            {formatClock(t)}
          </text>
        ))}

        <path d={bandPath} className="band" />
        <path d={path(props.measuredAir)} className="line air" />
        <path d={path(props.measuredCore)} className="line core" />
        <path d={path(props.fitCore)} className="line fit" />
        <path d={path(props.simulatedAir, true)} className="line air-forecast" />
        <path d={path(props.simulatedCore)} className="line core-forecast" />

        <line x1={MARGIN.left} x2={width - MARGIN.right} y1={y(target)} y2={y(target)} className="target" />
        <text x={width - MARGIN.right - 4} y={y(target) - 5} className="label" textAnchor="end">
          target {target} °C
        </text>
        <line x1={x(start.at)} x2={x(start.at)} y1={MARGIN.top} y2={HEIGHT - MARGIN.bottom} className="sim-from" />
        <text x={x(start.at) + 4} y={MARGIN.top + 12} className="label">
          {start.label} {formatClock(start.at)}
        </text>
        {props.markers.map((m, i) => (
          <g key={m.label} className={`marker ${m.kind}`}>
            <line x1={x(m.at)} x2={x(m.at)} y1={y(target) - 14} y2={y(target) + 14} strokeWidth={3} />
            <text x={x(m.at)} y={y(target) + 28 + i * 14} className="label" textAnchor="middle">
              {m.label} {formatClock(m.at)}
            </text>
          </g>
        ))}

        {schedule?.map((step, i) => (
          <circle
            key={i}
            cx={x(step.at)}
            cy={y(step.celsius)}
            r={7}
            className="handle"
            onPointerDown={(event) => {
              event.stopPropagation()
              event.currentTarget.ownerSVGElement?.setPointerCapture(event.pointerId)
              setDragged(i)
            }}
            onDoubleClick={() => props.onScheduleChange(schedule.filter((_, j) => j !== i))}
          >
            <title>
              {formatClock(step.at)}: {step.celsius} °C. Drag to move, double-click to remove.
            </title>
          </circle>
        ))}

        {hover && <line x1={hover.x} x2={hover.x} y1={MARGIN.top} y2={HEIGHT - MARGIN.bottom} className="hover" />}
      </svg>
      {hover && hoverTime && (
        <div className="tooltip" style={{ left: Math.min(hover.x + 12, width - 240), top: 40 }}>
          <strong>{formatClock(hoverTime)}</strong>
          {tooltipRows.map(([label, value]) => (
            <div key={label}>
              {label} {value.toFixed(1)} °C
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
