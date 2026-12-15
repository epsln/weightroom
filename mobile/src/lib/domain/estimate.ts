/**
 * Rolling 1RM estimate and DOTS, ported from `backend/app/estimate.py`.
 * Dates are ISO `YYYY-MM-DD` strings (local calendar days).
 */
import {
  ESTIMATE_HALF_LIFE_DAYS,
  ESTIMATE_MAX_REPS,
  ESTIMATE_PERCENTILE,
  ESTIMATE_WINDOW_DAYS,
  pyRound,
} from './config'

export interface SetObs {
  date: string
  weight_kg: number
  reps: number
}

export interface EstimateOptions {
  windowDays?: number
  halfLifeDays?: number
  percentile?: number
  maxReps?: number
}

const DAY_MS = 86_400_000

/** Whole days from `a` to `b` (ISO dates). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS)
}

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

export function setE1rm(weightKg: number, reps: number, maxReps = ESTIMATE_MAX_REPS): number | null {
  if (reps < 1 || weightKg <= 0 || reps > maxReps) return null
  if (reps === 1) return weightKg
  const epley = weightKg * (1 + reps / 30)
  const brz = (weightKg * 36) / (37 - reps)
  return (epley + brz) / 2
}

/** values = [value, weight]; smallest value whose cumulative weight reaches q of the total. */
export function weightedPercentile(values: [number, number][], q: number): number {
  const items = [...values].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const target = q * items.reduce((s, [, w]) => s + w, 0)
  let acc = 0
  for (const [v, w] of items) {
    acc += w
    if (acc >= target - 1e-12) return v
  }
  return items[items.length - 1][0]
}

export function estimate1rm(sets: SetObs[], asOf: string, opts: EstimateOptions = {}): number | null {
  const {
    windowDays = ESTIMATE_WINDOW_DAYS,
    halfLifeDays = ESTIMATE_HALF_LIFE_DAYS,
    percentile = ESTIMATE_PERCENTILE,
    maxReps = ESTIMATE_MAX_REPS,
  } = opts
  const start = addDays(asOf, -windowDays)
  const obs: [number, number][] = []
  let bestSingle = 0
  for (const s of sets) {
    if (!(start < s.date && s.date <= asOf)) continue
    // Any completed rep proves at least that weight as a single.
    if (s.reps >= 1) bestSingle = Math.max(bestSingle, s.weight_kg)
    const e = setE1rm(s.weight_kg, s.reps, maxReps)
    if (e == null) continue
    const age = daysBetween(s.date, asOf)
    obs.push([e, Math.pow(0.5, age / halfLifeDays) / Math.sqrt(s.reps)])
  }
  if (!obs.length) return null
  return pyRound(Math.max(weightedPercentile(obs, percentile), bestSingle), 2)
}

/** Estimate as of every training date. */
export function estimateSeries(sets: SetObs[], opts: EstimateOptions = {}): { date: string; e1rm_kg: number }[] {
  const out: { date: string; e1rm_kg: number }[] = []
  for (const d of [...new Set(sets.map((s) => s.date))].sort()) {
    const e = estimate1rm(sets, d, opts)
    if (e != null) out.push({ date: d, e1rm_kg: e })
  }
  return out
}

// DOTS coefficients (IPF, 2019+). Bodyweight is clamped to the formula's valid range.
const DOTS: Record<'m' | 'f', [number[], [number, number]]> = {
  m: [[-307.75076, 24.0900756, -0.1918759221, 0.0007391293, -0.000001093], [40, 210]],
  f: [[-57.96288, 13.6175032, -0.1126655495, 0.0005158568, -0.0000010706], [40, 150]],
}

export function dots(totalKg: number, bodyweightKg: number, sex: 'm' | 'f' = 'm'): number {
  const [[a, b, c, d, e], [lo, hi]] = DOTS[sex]
  const bw = Math.min(Math.max(bodyweightKg, lo), hi)
  const denom = a + b * bw + c * bw ** 2 + d * bw ** 3 + e * bw ** 4
  return pyRound((totalKg * 500) / denom, 2)
}
