import { useEffect, useState } from 'react'

/**
 * Runs `send` once `send` stops changing for 120 ms, aborts it when `send` changes meanwhile, and returns
 * the latest result. A null `send` sends nothing. The caller memoizes `send` on the inputs of the request.
 */
export function useDebouncedRequest<T>(
  send: ((signal: AbortSignal) => Promise<T>) | null,
  onError: (message: string | null) => void,
): T | null {
  const [result, setResult] = useState<T | null>(null)

  useEffect(() => {
    if (!send) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      send(controller.signal)
        .then((value) => {
          setResult(value)
          onError(null)
        })
        .catch((e: Error) => {
          if (e.name !== 'AbortError') onError(e.message)
        })
    }, 120)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [send, onError])

  return result
}
