import type { ParamEstimate } from './api'

const LABELS: Record<ParamEstimate['name'], { label: string; hint: string; unit: string; digits: number }> = {
  soak_hours: {
    label: 'Soak time',
    hint: 'radius² / thermal diffusivity: how long heat takes to reach the centre',
    unit: 'h',
    digits: 1,
  },
  biot: {
    label: 'Biot number',
    hint: 'heat transfer at the surface relative to conduction inside; higher with a fan',
    unit: '',
    digits: 1,
  },
  probe_depth: {
    label: 'Probe depth',
    hint: 'radius of the coldest sensor: 0 centre, 1 surface',
    unit: '',
    digits: 2,
  },
  evaporation: {
    label: 'Evaporation',
    hint: 'air temperature evaporation takes off a surface at boiling point; causes the stall',
    unit: '°C',
    digits: 0,
  },
  water_budget: {
    label: 'Surface water',
    hint: 'evaporative cooling the skin delivers before it is down to a third of its wetness; larger means a longer stall',
    unit: '°C·h',
    digits: 0,
  },
}

const SOURCES: Record<NonNullable<ParamEstimate['source']>, { label: string; hint: string }> = {
  readings: { label: 'readings', hint: 'the fitted interval is under half as wide as the prior' },
  mixed: { label: 'readings and prior', hint: 'the readings narrowed the prior a little' },
  prior: { label: 'prior', hint: 'the readings barely tell; the value is mostly the prior' },
}

function formatInterval([low, mid, high]: [number, number, number], digits: number) {
  return (
    <>
      {mid.toFixed(digits)}{' '}
      <span className="interval">
        ({low.toFixed(digits)} to {high.toFixed(digits)})
      </span>
    </>
  )
}

/** Model parameters: the prior from the weight beside the fit to the readings, each with its
 * 68 % interval, and a tag for how much the readings decide the fitted value. */
export function ParamTable({
  estimates,
  priorCooks,
  note,
}: {
  estimates: ParamEstimate[]
  /** Finished turkeys the prior comes from; 0 for the default prior. */
  priorCooks: number
  note: string
}) {
  const fitted = estimates.some((e) => e.fitted)
  return (
    <div className="param-table">
      <table>
        <thead>
          <tr>
            <th>Parameter</th>
            <th>{priorCooks ? `Prior: your ${priorCooks} turkeys` : 'Default prior'}</th>
            {fitted && <th>Fitted to the readings</th>}
            {fitted && <th>Decided by</th>}
          </tr>
        </thead>
        <tbody>
          {estimates.map((e) => {
            const { label, hint, unit, digits } = LABELS[e.name]
            return (
              <tr key={e.name}>
                <td title={hint}>
                  {label} {unit && <span className="interval">{unit}</span>}
                </td>
                <td>{formatInterval(e.prior, digits)}</td>
                {fitted && <td>{e.fitted && formatInterval(e.fitted, digits)}</td>}
                {fitted && (
                  <td>
                    {e.source && (
                      <span className={`tag ${e.source}`} title={SOURCES[e.source].hint}>
                        {SOURCES[e.source].label}
                      </span>
                    )}
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="params">{note}</p>
    </div>
  )
}
