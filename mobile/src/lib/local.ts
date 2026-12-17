/**
 * The app's entry point to local data. Screens read with `useQuery` and write with `mutate`;
 * every committed write bumps a version so mounted queries refresh.
 */
import { randomUUID } from 'expo-crypto'
import { useCallback, useEffect, useState, useSyncExternalStore, type DependencyList } from 'react'
import { read, write } from './db'
import { getProfile, type LocalProfile } from './repo/profile'
import { setIdFactory, type Sql } from './repo/sql'

setIdFactory(randomUUID)

let version = 0
const listeners = new Set<() => void>()

function bump() {
  version++
  listeners.forEach((l) => l())
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

/** Run repository writes in one transaction, then refresh queries. */
export async function mutate<T>(fn: (db: Sql) => Promise<T>): Promise<T> {
  const out = await write(fn)
  bump()
  return out
}

export function query<T>(fn: (db: Sql) => Promise<T>): Promise<T> {
  return read(fn)
}

/** Data version: changes after every local write. */
export function useDataVersion(): number {
  return useSyncExternalStore(subscribe, () => version)
}

export interface QueryState<T> {
  data: T | undefined
  error: string | null
  loading: boolean
  reload: () => void
}

/**
 * Run `fn` against the local database; re-runs when `deps` change or data is written.
 * `deps` must be JSON-serializable (ids, numbers, flags).
 */
export function useQuery<T>(fn: (db: Sql) => Promise<T>, deps: DependencyList): QueryState<T> {
  const v = useDataVersion()
  const [nonce, setNonce] = useState(0)
  const key = JSON.stringify([...deps, v, nonce])
  const [state, setState] = useState<{ key: string | null; data: T | undefined; error: string | null }>({
    key: null,
    data: undefined,
    error: null,
  })
  useEffect(() => {
    let live = true
    read(fn).then(
      (data) => live && setState({ key, data, error: null }),
      (e: unknown) => live && setState((s) => ({ key, data: s.data, error: errorMessage(e) })),
    )
    return () => {
      live = false
    }
    // `fn` is re-created every render; `key` captures what it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  const reload = useCallback(() => setNonce((n) => n + 1), [])
  return { data: state.data, error: state.key === key ? state.error : null, loading: state.key !== key, reload }
}

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e))

const DEFAULT_PROFILE: LocalProfile = {
  name: null,
  sex: null,
  units: 'kg',
  plate_step_kg: 2.5,
  dots_formula: 'm',
  lift_map: { squat: [], bench: [], deadlift: [] },
  onboarded: false,
}

/** The local profile; startup errors are visible even when no profile has loaded yet. */
export function useProfile(): LocalProfile & { loaded: boolean; loading: boolean; error: string | null; retry: () => void } {
  const { data, error, loading, reload } = useQuery(getProfile, [])
  return { ...(data ?? DEFAULT_PROFILE), loaded: data != null, loading, error, retry: reload }
}
