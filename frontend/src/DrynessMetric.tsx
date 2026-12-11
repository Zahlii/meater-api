import type { Dryness } from './api'

/** Metric card with the two ways a roast dries out: meat cooked above 80 °C, and water evaporated
 * from the surface. */
export function DrynessMetric({ dryness }: { dryness: Dryness | null }) {
  return (
    <div
      title={
        'Meat above 80 °C: share of the mass whose peak went above 80 °C, where the muscle proteins have ' +
        'squeezed out much of their juice. Mean peak: mass-weighted peak temperature. Evaporated: water lost ' +
        'from the surface, only good to about ±30-50 %.'
      }
    >
      <span>Dryness</span>
      <strong>{dryness ? `${Math.round(dryness.overheated_share * 100)} % above 80 °C` : '–'}</strong>
      {dryness && (
        <em>
          mean peak {dryness.mean_peak} °C, about {dryness.evaporated_g} g evaporated (
          {(dryness.evaporated_share * 100).toFixed(1)} %)
        </em>
      )}
    </div>
  )
}
