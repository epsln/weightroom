/** Hands a picker screen's result back to the screen that opened it (in memory only). */
type Handler<T> = (value: T) => void

function channel<T>() {
  let handler: Handler<T> | null = null
  return {
    open(h: Handler<T>) {
      handler = h
    },
    resolve(value: T) {
      handler?.(value)
      handler = null
    },
  }
}

export const exercisePick = channel<string>()
export const presetPick = channel<{ presetId: string; load: 'pct_1rm' | 'rpe' }>()
