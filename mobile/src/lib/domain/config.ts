/** Constants shared with the backend (`backend/app/config.py`). Keep them in sync. */
import type { Lift } from '../types'

export const DEFAULT_LIFT_MAP: Record<string, Lift> = {
  'Squat (Barbell)': 'squat',
  Squat: 'squat',
  'Bench Press (Barbell)': 'bench',
  'Bench Press': 'bench',
  'Deadlift (Barbell)': 'deadlift',
  Deadlift: 'deadlift',
}

export const E1RM_MAX_REPS = 12
export const REP_MAX_TABLE = [1, 3, 5, 8, 10] as const

export const ESTIMATE_WINDOW_DAYS = 42
export const ESTIMATE_HALF_LIFE_DAYS = 14
export const ESTIMATE_PERCENTILE = 0.9
export const ESTIMATE_MAX_REPS = 10

export const INTENSITY_ZONES: [string, number][] = [
  ['<70', 0],
  ['70-80', 0.7],
  ['80-90', 0.8],
  ['90+', 0.9],
]
export const REP_CURVE_MAX = 12

/**
 * Python's `round(x, ndigits)`: rounds the exact binary value of `x`, and exact ties go to
 * the even digit (so 2.675 -> 2.67 and 0.125 -> 0.12). `toFixed` works on the exact value
 * too, but sends ties away from zero, so ties are detected and handled separately.
 */
export function pyRound(x: number, ndigits = 0): number {
  if (!Number.isFinite(x)) return x
  const sign = x < 0 ? -1 : 1
  const abs = Math.abs(x)
  const exact = abs.toFixed(Math.min(100, ndigits + 60))
  const dot = exact.indexOf('.')
  const kept = exact.slice(0, dot + 1 + ndigits).replace(/\.$/, '')
  const rest = exact.slice(dot + 1 + ndigits)
  let r: number
  if (/^50*$/.test(rest)) {
    const lastDigit = Number(kept[kept.length - 1])
    r = Number(kept)
    if (lastDigit % 2 === 1) r = Number((r + 10 ** -ndigits).toFixed(ndigits))
  } else {
    r = Number(abs.toFixed(ndigits))
  }
  return sign * r
}

/** Estimated 1RM (Brzycki), as stored on sets. null outside 1..E1RM_MAX_REPS. */
export function brzycki(weightKg: number, reps: number): number | null {
  if (reps < 1 || reps > E1RM_MAX_REPS) return null
  return pyRound((weightKg * 36) / (37 - reps), 2)
}

export function liftFor(exercise: string, mapping: Record<string, Lift> = DEFAULT_LIFT_MAP): Lift | null {
  return mapping[exercise.trim()] ?? null
}
