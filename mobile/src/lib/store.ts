import AsyncStorage from '@react-native-async-storage/async-storage'
import { useSyncExternalStore } from 'react'

/** Minimal observable value persisted to AsyncStorage. */
export function persistedStore<T>(key: string, initial: T) {
  let value = initial
  let loaded = false
  const listeners = new Set<() => void>()
  const emit = () => listeners.forEach((l) => l())

  const ready = AsyncStorage.getItem(key)
    .then((raw) => {
      if (raw != null) value = JSON.parse(raw) as T
    })
    .catch(() => {})
    .finally(() => {
      loaded = true
      emit()
    })

  return {
    ready,
    get: () => value,
    isLoaded: () => loaded,
    set(next: T | ((prev: T) => T)) {
      value = typeof next === 'function' ? (next as (p: T) => T)(value) : next
      emit()
      void AsyncStorage.setItem(key, JSON.stringify(value))
    },
    subscribe(l: () => void) {
      listeners.add(l)
      return () => {
        listeners.delete(l)
      }
    },
  }
}

export type Store<T> = ReturnType<typeof persistedStore<T>>

export function useStore<T>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.get)
}

export function useStoreLoaded(store: Store<unknown>): boolean {
  return useSyncExternalStore(store.subscribe, store.isLoaded)
}
