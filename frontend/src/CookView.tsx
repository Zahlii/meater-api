import { timeFormat } from 'd3-time-format'
import { useEffect, useMemo, useState } from 'react'
import { createForecast, getCook, type CookReadings, type ScheduleStep } from './api'
import { Chart, type Marker } from './Chart'
import { DrynessMetric } from './DrynessMetric'
import { NumberField } from './NumberField'
import { ParamTable } from './ParamTable'
import { ScheduleTable } from './ScheduleTable'
import { useDebouncedRequest } from './useDebouncedRequest'

const formatClock = timeFormat('%H:%M')

function getDefaultStart(readings: CookReadings): Date {
  const times = readings.times
  return new Date(readings.is_live ? times[times.length - 1] : times[Math.floor(times.length / 2)])
}

function toSeries(times: string[], values: number[]) {
  return { times: times.map((t) => new Date(t)), values }
}

/** One recorded cook: fit up to a chosen point, then backtest or forecast an oven schedule. */
export function CookView({ cookId, onError }: { cookId: string; onError: (message: string | null) => void }) {
  const [readings, setReadings] = useState<CookReadings | null>(null)
  const [simulateFrom, setSimulateFrom] = useState<Date | null>(null)
  const [followLatest, setFollowLatest] = useState(true)
  const [airMode, setAirMode] = useState<'measured' | 'schedule'>('measured')
  const [schedule, setSchedule] = useState<ScheduleStep[]>([])
  const [clickAction, setClickAction] = useState<'simulate' | 'step'>('simulate')
  const [hours, setHours] = useState(8)
  const [target, setTarget] = useState(70)
  const [weightKg, setWeightKg] = useState<number | null>(null)

  useEffect(() => {
    getCook(cookId)
      .then((cook) => {
        setReadings(cook)
        setSimulateFrom(getDefaultStart(cook))
        setTarget(cook.target)
        const stored = localStorage.getItem(`weight:${cook.id}`)
        setWeightKg(stored ? Number(stored) : cook.assumed_weight_kg)
        setAirMode(cook.is_live ? 'schedule' : 'measured')
      })
      .catch((e: Error) => onError(e.message))
  }, [cookId, onError])

  // log.py appends a reading every 40 s; refresh a live cook once a minute.
  useEffect(() => {
    if (!readings?.is_live) return
    const timer = setInterval(() => {
      getCook(readings.id)
        .then((cook) => {
          setReadings(cook)
          if (followLatest) setSimulateFrom(new Date(cook.times[cook.times.length - 1]))
        })
        .catch((e: Error) => onError(e.message))
    }, 60_000)
    return () => clearInterval(timer)
  }, [readings?.id, readings?.is_live, followLatest, onError])

  const lastReading = readings ? new Date(readings.times[readings.times.length - 1]) : null
  const hasFuture = !!(simulateFrom && lastReading && simulateFrom < lastReading)
  const effectiveMode = hasFuture ? airMode : 'schedule'

  // The model fit takes milliseconds; wait for a pause in dragging, cancel outdated requests.
  const sendForecast = useMemo(
    () =>
      readings && simulateFrom && weightKg
        ? (signal: AbortSignal) =>
            createForecast(
              readings.id,
              { simulateFrom, schedule: effectiveMode === 'schedule' ? schedule : null, hours, target, weightKg },
              signal,
            )
        : null,
    [readings, simulateFrom, effectiveMode, schedule, hours, target, weightKg],
  )
  const latestForecast = useDebouncedRequest(sendForecast, onError)
  // Without a weight there is no forecast, not even the last one for another weight.
  const forecast = weightKg ? latestForecast : null

  const series = useMemo(
    () =>
      readings && {
        air: toSeries(readings.times, readings.ambient),
        core: toSeries(readings.times, readings.internal),
      },
    [readings],
  )

  if (!readings || !simulateFrom || !series) return null

  // The weight is not in the MEATER data; the browser remembers it per cook.
  const updateWeight = (value: string) => {
    const kg = value === '' ? null : Number(value)
    setWeightKg(kg)
    if (kg === null) localStorage.removeItem(`weight:${readings.id}`)
    else localStorage.setItem(`weight:${readings.id}`, String(kg))
  }

  const delay =
    forecast?.ready_at && forecast.actual_ready_at
      ? Math.round((+new Date(forecast.ready_at) - +new Date(forecast.actual_ready_at)) / 60_000)
      : null
  const markers: Marker[] = []
  if (forecast?.ready_at) markers.push({ at: new Date(forecast.ready_at), label: 'forecast ready', kind: 'forecast' })
  if (effectiveMode === 'measured' && forecast?.actual_ready_at)
    markers.push({ at: new Date(forecast.actual_ready_at), label: 'actually ready', kind: 'actual' })

  return (
    <>
      <div className="controls">
        <fieldset>
          <legend>Air after the simulation start</legend>
          <label>
            <input
              type="radio"
              checked={effectiveMode === 'measured'}
              disabled={!hasFuture}
              onChange={() => setAirMode('measured')}
            />
            Measured (backtest)
          </label>
          <label>
            <input type="radio" checked={effectiveMode === 'schedule'} onChange={() => setAirMode('schedule')} />
            Oven schedule
          </label>
        </fieldset>
        <fieldset>
          <legend>Click on the chart</legend>
          <label>
            <input type="radio" checked={clickAction === 'simulate'} onChange={() => setClickAction('simulate')} />
            Sets simulation start
          </label>
          <label>
            <input
              type="radio"
              checked={clickAction === 'step'}
              onChange={() => {
                setClickAction('step')
                setAirMode('schedule')
              }}
            />
            Adds oven step
          </label>
        </fieldset>
        <fieldset>
          <legend>Simulate</legend>
          <NumberField
            label=""
            unit="hours"
            min={0.5}
            max={24}
            step={0.5}
            value={hours}
            onChange={(value) => setHours(Number(value))}
          />
          <NumberField
            label="target"
            unit="°C"
            min={30}
            max={100}
            step={0.5}
            value={target}
            onChange={(value) => setTarget(Number(value))}
          />
          <NumberField
            label="weight"
            unit="kg"
            min={0.5}
            max={20}
            step={0.25}
            placeholder="?"
            value={weightKg}
            onChange={updateWeight}
          />
          {readings.is_live && (
            <label>
              <input type="checkbox" checked={followLatest} onChange={(e) => setFollowLatest(e.target.checked)} />
              follow latest reading
            </label>
          )}
        </fieldset>
      </div>

      <div className="metrics">
        <div>
          <span>Forecast ready</span>
          <strong>
            {!weightKg
              ? 'enter the weight'
              : forecast?.ready_at
                ? formatClock(new Date(forecast.ready_at))
                : `not within ${hours} h`}
          </strong>
          {forecast?.ready_range[0] && (
            <em>
              likely {formatClock(new Date(forecast.ready_range[0]))}
              {forecast.ready_range[1]
                ? ` to ${formatClock(new Date(forecast.ready_range[1]))}`
                : ` or later; may not reach ${target} °C`}
            </em>
          )}
        </div>
        {effectiveMode === 'measured' && forecast?.actual_ready_at && (
          <div>
            <span>Actually ready</span>
            <strong>{formatClock(new Date(forecast.actual_ready_at))}</strong>
            {delay !== null && (
              <em>
                forecast {delay >= 0 ? '+' : ''}
                {delay} min
              </em>
            )}
          </div>
        )}
        {forecast?.meater_ready_at && (
          <div>
            <span>MEATER estimate</span>
            <strong>{formatClock(new Date(forecast.meater_ready_at))}</strong>
          </div>
        )}
        <DrynessMetric dryness={forecast?.dryness ?? null} />
      </div>

      <Chart
        measuredAir={series.air}
        measuredCore={series.core}
        fitCore={forecast ? toSeries(forecast.fit_times, forecast.fit_core) : undefined}
        simulatedAir={forecast ? toSeries(forecast.times, forecast.air) : undefined}
        simulatedCore={forecast ? toSeries(forecast.times, forecast.core) : undefined}
        band={
          forecast
            ? { times: forecast.times.map((t) => new Date(t)), low: forecast.core_low, high: forecast.core_high }
            : undefined
        }
        target={target}
        start={{ at: simulateFrom, label: 'simulate from' }}
        markers={markers}
        schedule={effectiveMode === 'schedule' ? schedule : null}
        cursor={clickAction === 'simulate' ? 'col-resize' : 'crosshair'}
        onClick={(at, step) => {
          if (clickAction === 'step') {
            setSchedule([...schedule, step].sort((a, b) => +a.at - +b.at))
            return
          }
          const times = series.core.times
          const clamped = Math.min(+times[times.length - 1], Math.max(+times[0], +at))
          setSimulateFrom(times.reduce((best, t) => (Math.abs(+t - clamped) < Math.abs(+best - clamped) ? t : best)))
          setFollowLatest(false)
        }}
        onScheduleChange={setSchedule}
      />

      {effectiveMode === 'schedule' && simulateFrom && (
        <ScheduleTable
          steps={schedule}
          onChange={setSchedule}
          firstAt={simulateFrom}
          hint={
            'Until the first step the oven keeps the air measured at the simulation start. With "Adds oven step" ' +
            'selected, a click on the chart adds a step; drag a point to move it, double-click it to remove it.'
          }
        />
      )}

      {forecast && (
        <ParamTable
          estimates={forecast.estimates}
          priorCooks={forecast.prior_cooks}
          note={
            `Fit on ${forecast.fit_times.length} readings; intervals hold 68 % of the belief. The shaded band ` +
            'and the likely ready range come from parameter sets drawn from the fit (10th to 90th percentile). ' +
            'They cover what the readings leave open about the parameters, not where the model itself is wrong.'
          }
        />
      )}
    </>
  )
}
