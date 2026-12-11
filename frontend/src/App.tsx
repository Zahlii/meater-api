import { timeFormat } from 'd3-time-format'
import { useEffect, useState } from 'react'
import { listCooks, type CookSummary } from './api'
import { CookView } from './CookView'
import { PlanView } from './PlanView'

const formatDay = timeFormat('%Y-%m-%d %H:%M')

function formatCookTitle(cook: CookSummary): string {
  if (cook.is_live) return `LIVE ${cook.name}`
  const seconds = Math.round((+new Date(cook.ended_at) - +new Date(cook.started_at)) / 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${cook.cut} (${Math.floor(seconds / 3600)}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)})`
}

export default function App() {
  const [cooks, setCooks] = useState<CookSummary[]>([])
  /** A cook id, or null for the plan view. */
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    listCooks()
      .then((list) => {
        setCooks(list)
        // A running cook is what one wants to see; otherwise start with planning.
        const live = list.find((c) => c.is_live)
        if (live) setSelectedId(live.id)
      })
      .catch((e: Error) => setError(e.message))
  }, [])

  return (
    <div className="layout">
      <aside>
        <h1>MEATER forecast</h1>
        <button className={`plan ${selectedId === null ? 'selected' : ''}`} onClick={() => setSelectedId(null)}>
          Plan a new cook
        </button>
        <h2 className="cooks-title">Cooks</h2>
        <ul className="cooks">
          {cooks.map((cook) => (
            <li key={cook.id}>
              <button className={cook.id === selectedId ? 'selected' : ''} onClick={() => setSelectedId(cook.id)}>
                <span className="when">{formatDay(new Date(cook.started_at))}</span>
                <span>{formatCookTitle(cook)}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <main>
        {error && <div className="error">{error}</div>}
        {selectedId === null ? (
          <PlanView onError={setError} />
        ) : (
          <CookView key={selectedId} cookId={selectedId} onError={setError} />
        )}
      </main>
    </div>
  )
}
