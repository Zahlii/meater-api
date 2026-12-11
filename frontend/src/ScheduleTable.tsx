import { timeFormat } from 'd3-time-format'
import type { ScheduleStep } from './api'

const formatClock = timeFormat('%H:%M')

type Props = {
  steps: ScheduleStep[]
  onChange: (steps: ScheduleStep[]) => void
  /** Shown above the rows: what the oven does before the first step and how to add steps. */
  hint: string
  /** Time of a step added to an empty table; later ones come an hour after the last step. */
  firstAt: Date
}

/** Oven steps as rows of clock time and °C in the given order, which stays put while a time is
 * typed (re-sorting would move the row being edited); edits keep each step's day. */
export function ScheduleTable({ steps, onChange, hint, firstAt }: Props) {
  const last = steps.at(-1)
  const update = (index: number, change: Partial<ScheduleStep>) =>
    onChange(steps.map((s, i) => (i === index ? { ...s, ...change } : s)))

  const setClock = (index: number, clock: string) => {
    const [hours, minutes] = clock.split(':').map(Number)
    const at = new Date(steps[index].at)
    at.setHours(hours, minutes, 0, 0)
    update(index, { at })
  }

  return (
    <div className="schedule">
      <h2>Oven schedule</h2>
      <p>{hint}</p>
      {steps.map((step, i) => (
        <div key={i} className="schedule-row">
          <input type="time" value={formatClock(step.at)} onChange={(e) => setClock(i, e.target.value)} />
          <input
            type="number"
            min={0}
            max={300}
            step={5}
            value={step.celsius}
            onChange={(e) => update(i, { celsius: Number(e.target.value) })}
          />
          °C
          <button onClick={() => onChange(steps.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button
        onClick={() =>
          onChange([
            ...steps,
            last ? { at: new Date(+last.at + 3_600_000), celsius: last.celsius } : { at: firstAt, celsius: 90 },
          ])
        }
      >
        Add step
      </button>
    </div>
  )
}
