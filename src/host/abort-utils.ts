/** AbortSignal helpers preserving DSH AgentCancelCause reasons and preventing hanging tool calls. */

export function createAbortError(message = 'Aborted'): Error {
  const err = new Error(message)
  err.name = 'AbortError'
  return err
}

export function createTimeoutError(label: string, timeoutMs: number): Error {
  const err = new Error(`操作超时 (${label}, ${timeoutMs}ms)`)
  err.name = 'TimeoutError'
  return err
}

export interface DialogWaitSource {
  readonly pendingDialog: unknown
  readonly dialogWaiters: Set<() => void>
}

export function raceWithTimeoutAndSignal<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
  signal?: AbortSignal,
  onAbortOrTimeout?: () => void,
): Promise<T> {
  if (signal?.aborted) {
    try {
      onAbortOrTimeout?.()
    } catch {
      // ignore hook errors
    }
    promise.catch(() => undefined)
    return Promise.reject(abortReasonOf(signal))
  }

  const ms = Math.max(1, timeoutMs)
  return new Promise<T>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      signal?.removeEventListener('abort', handleAbort)
    }

    const handleAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      try {
        onAbortOrTimeout?.()
      } catch {
        // ignore hook errors
      }
      promise.catch(() => undefined)
      reject(abortReasonOf(signal))
    }

    timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      try {
        onAbortOrTimeout?.()
      } catch {
        // ignore hook errors
      }
      promise.catch(() => undefined)
      reject(createTimeoutError(label, ms))
    }, ms)
    timer.unref?.()

    signal?.addEventListener('abort', handleAbort, { once: true })

    promise.then(
      (value) => {
        if (settled) return
        settled = true
        cleanup()
        resolve(value)
      },
      (err) => {
        if (settled) return
        settled = true
        cleanup()
        reject(err)
      },
    )
  })
}

export function raceWithDialogOrTimeout<T>(
  promise: Promise<T>,
  source: DialogWaitSource,
  timeoutMs: number,
  _label: string,
  signal?: AbortSignal,
): Promise<
  | { readonly status: 'ok'; readonly value: T }
  | { readonly status: 'dialog' }
  | { readonly status: 'timeout' }
> {
  if (signal?.aborted) {
    promise.catch(() => undefined)
    return Promise.reject(abortReasonOf(signal))
  }
  if (source.pendingDialog) {
    promise.catch(() => undefined)
    return Promise.resolve({ status: 'dialog' })
  }

  const ms = Math.max(1, timeoutMs)
  return new Promise((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      signal?.removeEventListener('abort', handleAbort)
      source.dialogWaiters.delete(handleDialog)
    }

    const handleAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      promise.catch(() => undefined)
      reject(abortReasonOf(signal))
    }

    const handleDialog = (): void => {
      if (settled) return
      settled = true
      cleanup()
      promise.catch(() => undefined)
      resolve({ status: 'dialog' })
    }

    timer = setTimeout(() => {
      if (settled) return
      settled = true
      cleanup()
      promise.catch(() => undefined)
      resolve({ status: 'timeout' })
    }, ms)
    timer.unref?.()

    signal?.addEventListener('abort', handleAbort, { once: true })
    source.dialogWaiters.add(handleDialog)

    promise.then(
      (value) => {
        if (settled) return
        settled = true
        cleanup()
        resolve({ status: 'ok', value })
      },
      (err) => {
        if (settled) return
        settled = true
        cleanup()
        if (source.pendingDialog) {
          resolve({ status: 'dialog' })
          return
        }
        reject(err)
      },
    )
  })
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
