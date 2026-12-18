/** AbortSignal helpers preserving DSH AgentCancelCause reasons and preventing hanging tool calls. */

export function createAbortError(message = 'Aborted'): Error {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

/**
 * Return the exact abort reason (e.g. DSH's plain `{ kind: 'user' }` object) so
 * `@deepseek-ai/dsh-tools`'s `error === signal.reason` check recognizes cancellation.
 */
export function abortReasonOf(signal?: AbortSignal): unknown {
  if (signal && signal.reason !== undefined) {
    return signal.reason
  }
  return createAbortError()
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw abortReasonOf(signal)
  }
}

export function raceWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  onAbort?: () => void,
): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    try {
      onAbort?.()
    } catch {
      // ignore abort hook errors
    }
    promise.catch(() => undefined)
    return Promise.reject(abortReasonOf(signal))
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false

    const handleAbort = (): void => {
      if (settled) return
      settled = true
      try {
        onAbort?.()
      } catch {
        // ignore abort hook errors
      }
      reject(abortReasonOf(signal))
    }

    signal.addEventListener('abort', handleAbort, { once: true })

    promise.then(
      (value) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', handleAbort)
        resolve(value)
      },
      (err) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', handleAbort)
        reject(err)
      },
    )
  })
}
