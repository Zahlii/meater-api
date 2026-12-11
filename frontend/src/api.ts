// Client for meater_api/server.py. Times travel as naive local ISO strings ("2024-12-14T08:54:28"),
// which Date parses as local time; they are sent back the same way.

export type CookSummary = {
  id: string
  /** MEATER's cut, e.g. whole_turkey; null for live cooks. */
  cut: string | null
  /** The cook's name in the MEATER app; only live cooks have one. */
  name: string | null
  started_at: string
  /** Time of the last reading. */
  ended_at: string
  target: number
  is_live: boolean
}

export type CookReadings = CookSummary & {
  times: string[]
  ambient: number[]
  internal: number[]
  meater_ready: (string | null)[] | null
  /** Weight to forecast a finished cook with until the user enters one; null for live cooks. */
  assumed_weight_kg: number | null
}

export type ScheduleStep = { at: Date; celsius: number }

export type Forecast = {
  fit_times: string[]
  fit_core: number[]
  times: string[]
  air: number[]
  core: number[]
  core_low: number[]
  core_high: number[]
  ready_at: string | null
  ready_range: [string | null, string | null]
  actual_ready_at: string | null
  meater_ready_at: string | null
  dryness: Dryness | null
  estimates: ParamEstimate[]
  /** Finished turkeys the prior comes from; 0 for the default prior. */
  prior_cooks: number
}

/** How much the roast dried out by the end of the simulated cook; see Dryness in meater_api/thermal.py. */
export type Dryness = {
  evaporated_g: number
  evaporated_share: number
  overheated_share: number
  mean_peak: number
}

/** Low, median and high of a parameter's 68 % interval. */
type Interval = [number, number, number]

export type ParamEstimate = {
  name: 'soak_hours' | 'biot' | 'probe_depth' | 'evaporation' | 'water_budget'
  prior: Interval
  fitted: Interval | null
  source: 'readings' | 'mixed' | 'prior' | null
}

export function formatLocalIso(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  )
}

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}: ${await response.text()}`)
  return response.json() as Promise<T>
}

export async function listCooks(): Promise<CookSummary[]> {
  return readJson(await fetch('/api/cooks'))
}

export async function getCook(id: string): Promise<CookReadings> {
  return readJson(await fetch(`/api/cooks/${id}`))
}

export async function createForecast(
  id: string,
  request: {
    simulateFrom: Date
    schedule: ScheduleStep[] | null
    hours: number
    target: number
    weightKg: number
  },
  signal: AbortSignal,
): Promise<Forecast> {
  const body = {
    simulate_from: formatLocalIso(request.simulateFrom),
    schedule: request.schedule?.map((s) => ({ at: formatLocalIso(s.at), celsius: s.celsius })) ?? null,
    hours: request.hours,
    target: request.target,
    weight_kg: request.weightKg,
  }
  return readJson(
    await fetch(`/api/cooks/${id}/forecasts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    }),
  )
}

export type PlanStep = { after_hours: number; celsius: number }

export type PlanRequest = {
  weight_kg: number
  start_core: number
  schedule: PlanStep[]
  target: number
  rest_minutes: number
  room_celsius: number
  rest_in_foil: boolean
}

export type Plan = {
  hours: number[]
  air: number[]
  core: number[]
  /** Oven phase only: the first points of ``hours``. */
  core_low: number[]
  core_high: number[]
  ready_after_hours: number | null
  ready_range_hours: [number | null, number | null]
  rest_peak_core: number | null
  serve_core: number | null
  dryness: Dryness | null
  estimates: ParamEstimate[]
  prior_cooks: number
}

export async function createPlan(request: PlanRequest, signal: AbortSignal): Promise<Plan> {
  return readJson(
    await fetch('/api/plans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal,
    }),
  )
}
