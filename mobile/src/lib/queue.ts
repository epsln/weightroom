import { ApiError, validateServer, type Api, type WorkoutUpload } from './api'
import { persistedStore, type Store } from './store'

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
  /** Null for legacy entries: never guess which server owns them. */
  destination?: string | null
  /** Changes whenever the body is replaced; protects edits during in-flight requests. */
  revision?: number
  /** Restore requires an explicit resume even for a recognized destination. */
  paused?: boolean
}

export interface FlushResult {
  sent: number
  remaining: number
  offline: boolean
}

/**
 * All queue behaviour bound to one store. Exported so tests can drive it over an
 * in-memory store; the app uses the `queue` singleton below.
 */
export function createQueue(store: Store<PendingUpload[]>) {
  let flushing: Promise<FlushResult> | null = null
  let flushingDestination: string | null = null
  let generation = 0

  const enqueue = async (id: string, body: WorkoutUpload, server: string): Promise<void> => {
    await store.ready
    const destination = validateServer(server)
    store.set((q) => {
      const old = q.find((p) => p.id === id)
      if (old?.destination && old.destination !== destination) throw new Error('Workout belongs to another server')
      if (old && !old.destination) throw new Error('Assign the destination of the legacy upload before updating it')
      return [...q.filter((p) => p.id !== id), { id, body, destination, revision: (old?.revision ?? 0) + 1, attempts: 0, error: null, lastTriedAt: null }]
    })
  }

  /** Enqueue from a committed local session after an interrupted finish. */
  const enqueueIfMissing = async (id: string, body: WorkoutUpload, server: string): Promise<void> => {
    await store.ready
    if (!store.get().some((p) => p.id === id)) await enqueue(id, body, server)
  }

  const discard = (id: string) => {
    store.set((q) => q.filter((p) => p.id !== id))
  }

  /** Called only after the user explicitly confirms ownership of legacy uploads. */
  const assignLegacy = (id: string, server: string) => {
    const destination = validateServer(server)
    store.set((q) => q.map((p) => (p.id === id && !p.destination ? { ...p, destination, paused: !!p.paused, error: null } : p)))
  }

  const resumeUpload = (id: string) => {
    store.set((q) => q.map((p) => (p.id === id && p.destination ? { ...p, paused: false } : p)))
  }

  /** Local history can know the destination even if a legacy queue record does not. */
  const attachDestination = (id: string, server: string) => {
    const destination = validateServer(server)
    store.set((q) => q.map((p) => (p.id === id && !p.destination ? { ...p, destination, error: p.paused ? p.error : null } : p)))
  }

  const restoreQueue = async (items: PendingUpload[]): Promise<void> => {
    await store.ready
    store.set(items.map((p) => ({ ...p, paused: true })))
  }

  /** Editing a completed workout only uploads to the server that originally owned it. */
  const replaceUpload = async (id: string, body: WorkoutUpload, destination: string): Promise<void> => {
    await store.ready
    const target = validateServer(destination)
    store.set((q) => {
      const old = q.find((p) => p.id === id)
      if (old && old.destination && old.destination !== target) throw new Error('Pending upload belongs to a different server')
      if (old && !old.destination) return q.map((p) => (p.id === id ? { ...p, body, revision: (p.revision ?? 0) + 1, paused: true, error: 'Assign the original server before uploading this correction' } : p))
      const item: PendingUpload = { id, body, destination: target, attempts: 0, lastTriedAt: null, error: null, revision: (old?.revision ?? 0) + 1, paused: old?.paused }
      return [...q.filter((p) => p.id !== id), item]
    })
  }

  const suspendUploads = () => {
    generation++
  }
  const waitForUploads = async () => {
    if (flushing) await flushing
  }

  /** Upload pending workouts in order. Stops at the first network error. */
  const flush = async (api: Api, server: string, isActive: () => boolean, { retryFailed = false } = {}): Promise<FlushResult> => {
    const destination = validateServer(server)
    if (!isActive()) return { sent: 0, remaining: 0, offline: false }
    const currentGeneration = generation
    while (flushing) {
      const activeDestination = flushingDestination
      const result = await flushing
      if (generation !== currentGeneration) return { sent: 0, remaining: 0, offline: false }
      if (activeDestination === destination) return result
      if (!isActive()) return { sent: 0, remaining: 0, offline: false }
    }
    if (generation !== currentGeneration) return { sent: 0, remaining: 0, offline: false }
    if (!isActive()) return { sent: 0, remaining: 0, offline: false }
    const run = (async () => {
      await store.ready
      let sent = 0
      let offline = false
      for (const item of store.get()) {
        if (!isActive() || generation !== currentGeneration) break
        if (item.destination !== destination) continue
        if (item.paused) continue
        if (item.error && !retryFailed) continue
        const current = store.get().find((p) => p.id === item.id)
        if (!current || current.revision !== item.revision || current.paused || current.destination !== destination) continue
        try {
          await api.putWorkout(item.id, item.body)
          if (generation === currentGeneration) {
            store.set((q) => q.filter((p) => p.id !== item.id || p.revision !== item.revision || p.destination !== destination))
          }
          sent++
        } catch (e) {
          const err = e instanceof ApiError ? e : new ApiError(String(e), 0)
          if (generation === currentGeneration) {
            store.set((q) =>
              q.map((p) =>
                p.id === item.id && p.revision === item.revision && p.destination === destination
                  ? { ...p, attempts: p.attempts + 1, lastTriedAt: Date.now(), error: err.permanent ? err.message : null }
                  : p,
              ),
            )
          }
          if (!err.permanent) {
            offline = true
            break
          }
        }
      }
      return { sent, remaining: store.get().filter((p) => p.destination === destination).length, offline }
    })()
    flushing = run
    flushingDestination = destination
    try {
      return await run
    } finally {
      if (flushing === run) {
        flushing = null
        flushingDestination = null
      }
    }
  }

  return { store, enqueue, enqueueIfMissing, discard, assignLegacy, resumeUpload, attachDestination, restoreQueue, replaceUpload, suspendUploads, waitForUploads, flush }
}

export type Queue = ReturnType<typeof createQueue>

/** The app's queue, persisted to AsyncStorage. */
export const queue = createQueue(persistedStore<PendingUpload[]>('weightroom.queue', []))
export const queueStore = queue.store
export const {
  enqueue,
  enqueueIfMissing,
  discard,
  assignLegacy,
  resumeUpload,
  attachDestination,
  restoreQueue,
  replaceUpload,
  suspendUploads,
  waitForUploads,
  flush,
} = queue
