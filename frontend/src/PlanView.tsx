import { timeFormat } from 'd3-time-format'
import { useMemo, useState } from 'react'
import { createPlan, formatLocalIso, type PlanStep, type ScheduleStep } from './api'
import { Chart, type Marker } from './Chart'
import { DrynessMetric } from './DrynessMetric'
import { NumberField } from './NumberField'
import { ParamTable } from './ParamTable'
import { ScheduleTable } from './ScheduleTable'
import { useDebouncedRequest } from './useDebouncedRequest'

const formatClock = timeFormat('%H:%M')
const formatDay = timeFormat('%a %d.%m. %H:%M')
const HOUR = 3_600_000

type Settings = {
  weightKg: number
  startCore: number
  target: number
  restMinutes: number
  roomCelsius: number
  restInFoil: boolean
  /** When the roast goes in, as a datetime-local value; the plan and its steps hang off it. */
  start: string
  /** When dinner should be served; only used to suggest a start. */
  serveBy: string
  steps: PlanStep[]
}

function getDefaultSettings(): Settings {
  const start = new Date()
  start.setDate(start.getDate() + 1)
  start.setHours(10, 0, 0, 0)
  const serveBy = new Date(start)
  serveBy.setHours(18, 0, 0, 0)
  return {
    weightKg: 7.5,
    startCore: 5,
    target: 74,
    // 6 min per kg of the default weight.
    restMinutes: 45,
    roomCelsius: 21,
    restInFoil: true,
    start: formatLocalIso(start).slice(0, 16),
    serveBy: formatLocalIso(serveBy).slice(0, 16),
    steps: [{ after_hours: 0, celsius: 90 }],
  }
}

function formatHours(hours: number): string {
  return `${Math.floor(hours)} h ${String(Math.round((hours % 1) * 60)).padStart(2, '0')} min`
}

/** Plan a roast that has not started: times from weight and oven schedule. */
export function PlanView({ onError }: { onError: (message: string | null) => void }) {
  const [settings, setSettings] = useState<Settings>(() => {
    const stored = localStorage.getItem('plan-settings')
    // Defaults first, so settings stored before a field existed still get it.
    return { ...getDefaultSettings(), ...(stored ? (JSON.parse(stored) as Partial<Settings>) : {}) }
  })

  const update = (change: Partial<Settings>) => {
    const next = { ...settings, ...change }
    setSettings(next)
    localStorage.setItem('plan-settings', JSON.stringify(next))
  }

  const sendPlan = useMemo(
    () =>
      settings.steps.length
        ? (signal: AbortSignal) =>
            createPlan(
              {
                weight_kg: settings.weightKg,
                start_core: settings.startCore,
                schedule: settings.steps,
                target: settings.target,
                rest_minutes: settings.restMinutes,
                room_celsius: settings.roomCelsius,
                rest_in_foil: settings.restInFoil,
              },
              signal,
            )
        : null,
    [settings],
  )
  const plan = useDebouncedRequest(sendPlan, onError)

  const startAt = new Date(settings.start)
  const rest = settings.restMinutes / 60
  const getTimeAfter = (hours: number) => new Date(+startAt + hours * HOUR)
  const ovenHours = plan?.ready_after_hours ?? null
  const [likelyEarliestHours, likelyLatestHours] = plan ? plan.ready_range_hours : [null, null]
  const ovenOutAt = ovenHours === null ? null : getTimeAfter(ovenHours)
  const serveAt = ovenHours === null ? null : getTimeAfter(ovenHours + rest)
  // The start that makes the plan serve at `serveBy`: for the expected time, and for the latest likely case.
  const serveByAt = new Date(settings.serveBy)
  const suggestedStart = ovenHours === null ? null : new Date(+serveByAt - (ovenHours + rest) * HOUR)
  const safeStart = likelyLatestHours === null ? null : new Date(+serveByAt - (likelyLatestHours + rest) * HOUR)

  const absoluteSteps: ScheduleStep[] = settings.steps.map((s) => ({
    at: getTimeAfter(s.after_hours),
    celsius: s.celsius,
  }))
  const setAbsoluteSteps = (steps: ScheduleStep[]) =>
    update({
      steps: steps.map((s) => ({
        after_hours: Math.max(0, (+s.at - +startAt) / HOUR),
        celsius: s.celsius,
      })),
    })

  const markers: Marker[] = []
  if (ovenOutAt) markers.push({ at: ovenOutAt, label: 'out of the oven', kind: 'forecast' })
  if (serveAt) markers.push({ at: serveAt, label: 'serve', kind: 'actual' })
  const planTimes = plan ? plan.hours.map(getTimeAfter) : []

  return (
    <>
      <div className="controls">
        <fieldset>
          <legend>Roast</legend>
          <NumberField
            label="weight"
            unit="kg"
            step={0.25}
            value={settings.weightKg}
            onChange={(value) => update({ weightKg: Number(value) })}
          />
          <NumberField
            label="from"
            unit="°C"
            step={1}
            value={settings.startCore}
            onChange={(value) => update({ startCore: Number(value) })}
          />
          <NumberField
            label="target"
            unit="°C"
            step={0.5}
            value={settings.target}
            onChange={(value) => update({ target: Number(value) })}
          />
        </fieldset>
        <fieldset>
          <legend>Rest</legend>
          <NumberField
            label=""
            unit="min"
            step={5}
            value={settings.restMinutes}
            onChange={(value) => update({ restMinutes: Number(value) })}
          />
          <NumberField
            label="at"
            unit="°C"
            step={1}
            value={settings.roomCelsius}
            onChange={(value) => update({ roomCelsius: Number(value) })}
          />
          <label>
            <input
              type="checkbox"
              checked={settings.restInFoil}
              onChange={(e) => update({ restInFoil: e.target.checked })}
            />
            in foil
          </label>
          <button className="link" onClick={() => update({ restMinutes: Math.round(settings.weightKg * 6) })}>
            6 min/kg
          </button>
        </fieldset>
        <fieldset>
          <legend>Into the oven</legend>
          <input
            type="datetime-local"
            value={settings.start}
            onChange={(e) => e.target.value && update({ start: e.target.value })}
          />
        </fieldset>
        <fieldset>
          <legend>Serve by</legend>
          <input
            type="datetime-local"
            value={settings.serveBy}
            onChange={(e) => e.target.value && update({ serveBy: e.target.value })}
          />
          {suggestedStart && (
            <button className="link" onClick={() => update({ start: formatLocalIso(suggestedStart).slice(0, 16) })}>
              start {formatClock(suggestedStart)}
            </button>
          )}
          {safeStart && (
            <button className="link" onClick={() => update({ start: formatLocalIso(safeStart).slice(0, 16) })}>
              safe: start {formatClock(safeStart)}
            </button>
          )}
        </fieldset>
      </div>

      <div className="metrics">
        <div>
          <span>Into the oven</span>
          <strong>{formatDay(startAt)}</strong>
        </div>
        <div>
          <span>Out of the oven</span>
          <strong>{ovenOutAt ? formatClock(ovenOutAt) : 'not within 24 h'}</strong>
          {likelyEarliestHours !== null && (
            <em>
              likely {formatClock(getTimeAfter(likelyEarliestHours))} to{' '}
              {likelyLatestHours === null ? 'not within 24 h' : formatClock(getTimeAfter(likelyLatestHours))}
            </em>
          )}
        </div>
        <div>
          <span>Serve</span>
          <strong>{serveAt ? formatClock(serveAt) : '–'}</strong>
          {plan?.serve_core != null && (
            <em>
              core peaks at {plan.rest_peak_core} °C, {plan.serve_core} °C when served
            </em>
          )}
        </div>
        <div>
          <span>Oven time</span>
          <strong>{ovenHours === null ? '–' : formatHours(ovenHours)}</strong>
          {ovenHours !== null && <em>{((ovenHours * 60) / settings.weightKg).toFixed(0)} min/kg</em>}
        </div>
        <DrynessMetric dryness={plan?.dryness ?? null} />
      </div>

      {plan && (
        <Chart
          simulatedAir={{ times: planTimes, values: plan.air }}
          simulatedCore={{ times: planTimes, values: plan.core }}
          band={{ times: planTimes.slice(0, plan.core_low.length), low: plan.core_low, high: plan.core_high }}
          target={settings.target}
          start={{ at: startAt, label: 'into the oven' }}
          markers={markers}
          schedule={absoluteSteps}
          cursor="crosshair"
          onClick={(_, step) => setAbsoluteSteps([...absoluteSteps, step].sort((a, b) => +a.at - +b.at))}
          onScheduleChange={setAbsoluteSteps}
        />
      )}

      <ScheduleTable
        steps={absoluteSteps}
        firstAt={startAt}
        onChange={(steps) => (steps.length ? setAbsoluteSteps(steps) : undefined)}
        hint={
          'The first step is the oven temperature from the start. A click on the chart adds a step; drag a ' +
          'point to move it, double-click it to remove it. After the roast reaches the target it rests at the ' +
          'rest temperature.'
        }
      />

      {plan && (
        <ParamTable
          estimates={plan.estimates}
          priorCooks={plan.prior_cooks}
          note={
            'Without readings the model runs on its prior: the mean and spread of the fits of all finished ' +
            'turkeys in the MEATER Cloud, scaled to this weight. Intervals hold 68 % of it. The shaded band and ' +
            'the likely range come from parameter sets drawn from the prior (10th to 90th percentile).'
          }
        />
      )}
    </>
  )
}
