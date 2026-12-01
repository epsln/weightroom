import { ApiError, type Api, type WorkoutUpload } from './api'
import { persistedStore } from './store'

/**
 * Finished workouts waiting to reach the server. Uploads are PUTs keyed by the
 * workout id, so retrying after an ambiguous failure cannot create duplicates.
 */
export interface PendingUpload {
  id: string
  body: WorkoutUpload
  attempts: number
  /** Set when the server rejected the workout; it will not be retried automatically. */
  error: string | null
  lastTriedAt: number | null
}

export const queueStore = persistedStore<PendingUpload[]>('weightroom.queue', [])

export function enqueue(id: string, body: WorkoutUpload) {
  queueStore.set((q) => [...q.filter((p) => p.id !== id), { id, body, attempts: 0, error: null, lastTriedAt: null }])
}

export function discard(id: string) {
  queueStore.set((q) => q.filter((p) => p.id !== id))
}

let flushing: Promise<FlushResult> | null = null

export interface FlushResult {
  sent: number
  remaining: number
  offline: boolean
}

/** Upload pending workouts in order. Stops at the first network error. */
export function flush(api: Api, { retryFailed = false } = {}): Promise<FlushResult> {
  flushing ??= (async () => {
    await queueStore.ready
    let sent = 0
    let offline = false
    for (const item of queueStore.get()) {
      if (item.error && !retryFailed) continue
      try {
        await api.putWorkout(item.id, item.body)
        discard(item.id)
        sent++
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError(String(e), 0)
        queueStore.set((q) =>
          q.map((p) =>
            p.id === item.id
              ? { ...p, attempts: p.attempts + 1, lastTriedAt: Date.now(), error: err.permanent ? err.message : null }
              : p,
          ),
        )
        if (!err.permanent) {
          offline = true
          break
        }
      }
    }
    return { sent, remaining: queueStore.get().length, offline }
  })().finally(() => {
    flushing = null
  })
  return flushing
}
