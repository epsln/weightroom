/**
 * Progression math, ported from `backend/app/progression.py`: pure functions that turn a
 * prescription into a target load. All weights are kg, rounded to the plate step.
 */
import { E1RM_MAX_REPS, pyRound } from './config'

export type LastSets = [weightKg: number, reps: number][]
export type Tiers = [minReps: number, incrementKg: number][]

/** Formats a number like Python's `f"{x:g}"` for the values used here. */
export function g(x: number): string {
  return String(Number(x.toPrecision(6)))
}

export function roundStep(weightKg: number, stepKg: number): number {
  if (stepKg <= 0) return pyRound(weightKg, 2)
  return pyRound(pyRound(weightKg / stepKg) * stepKg, 2)
}

export function repLabel(repMin: number, repMax: number | null | undefined, amrap = false): string {
  const label = repMax && repMax !== repMin ? `${repMin}-${repMax}` : String(repMin)
  return amrap ? `${label}+` : label
}

/** Weight for `reps` with `rir` reps in reserve, inverting Brzycki on reps + RIR. */
export function loadFor(e1rmKg: number, reps: number, rir: number): number | null {
  const effective = reps + rir
  if (e1rmKg <= 0 || reps < 1 || effective > E1RM_MAX_REPS + 3 || effective >= 37) return null
  return (e1rmKg * (37 - effective)) / 36
}

export function rirForRpe(rpe: number): number {
  return Math.max(0, 10 - rpe)
}

export function effortTarget(
  e1rmKg: number | null,
  reps: number,
  stepKg: number,
  { rpe, rir }: { rpe?: number | null; rir?: number | null } = {},
): number | null {
  if (e1rmKg == null) return null
  const reserve = rir != null ? rir : rirForRpe(rpe != null ? rpe : 10)
  const w = loadFor(e1rmKg, reps, reserve)
  return w ? roundStep(w, stepKg) : null
}

export function pctTarget(tmKg: number | null, pct: number, stepKg: number): number | null {
  return tmKg ? roundStep(tmKg * pct, stepKg) : null
}

function workingLoad(last: LastSets): number | null {
  return last.length ? Math.max(...last.map(([w]) => w)) : null
}

/** `setsCount` sets at the working load reached `reps`. */
function allHit(last: LastSets, setsCount: number, reps: number): boolean {
  const load = workingLoad(last)
  const top = last.filter(([w]) => w === load).map(([, r]) => r)
  return top.length >= setsCount && top.slice(0, setsCount).every((r) => r >= reps)
}

/** `last`: (weight, reps) of the previous session's working sets for this exercise. */
export function linear(
  last: LastSets,
  setsCount: number,
  repMin: number,
  incrementKg: number,
  stepKg: number,
): [number | null, string] {
  const load = workingLoad(last)
  if (load == null) return [null, 'No history: pick a starting weight']
  if (allHit(last, setsCount, repMin)) {
    return [roundStep(load + incrementKg, stepKg), `+${g(incrementKg)} kg: all sets hit ${repMin} reps`]
  }
  return [load, 'Repeat: not every set hit the target reps']
}

export const DOUBLE_TRIGGERS = ['all', 'first', 'total'] as const

/** Double progression: same load until reps reach the top of the range, then add weight. */
export function double(
  last: LastSets,
  setsCount: number,
  repMin: number,
  repMax: number,
  incrementKg: number,
  stepKg: number,
  trigger: string = 'all',
): [number | null, string] {
  const load = workingLoad(last)
  if (load == null) return [null, 'No history: pick a starting weight']
  const top = last.filter(([w]) => w === load).map(([, r]) => r)
  let hit: boolean
  let goal: string
  if (trigger === 'first') {
    hit = top[0] >= repMax
    goal = `${repMax} on the first set`
  } else if (trigger === 'total') {
    const total = setsCount * repMax
    hit = top.slice(0, setsCount).reduce((a, b) => a + b, 0) >= total
    goal = `${total} total reps`
  } else {
    hit = allHit(last, setsCount, repMax)
    goal = `${repMax} on every set`
  }
  if (hit) return [roundStep(load + incrementKg, stepKg), `+${g(incrementKg)} kg: reached ${goal}`]
  return [load, `Same weight: last ${top.join(', ')}; aim for ${goal}`]
}

/** nSuns-style: reps on the AMRAP set -> weight added. Highest matching tier wins. */
export const DEFAULT_AMRAP_TIERS: Tiers = [
  [0, 0],
  [2, 2.5],
  [4, 5],
  [6, 7.5],
]

export function amrapIncrement(reps: number, tiers: Tiers): number {
  let inc = 0
  for (const [minReps, kg] of [...tiers].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (reps >= minReps) inc = kg
  }
  return inc
}

/** Next working load from the reps on last session's AMRAP set. */
export function amrapLoad(
  load: number | null,
  amrapReps: number | null,
  tiers: Tiers,
  stepKg: number,
): [number | null, string] {
  if (load == null) return [null, 'No history: pick a starting weight']
  if (amrapReps == null) return [load, 'Repeat: no AMRAP set logged last time']
  const inc = amrapIncrement(amrapReps, tiers)
  if (inc === 0) return [load, `Repeat: ${amrapReps} reps on the AMRAP set`]
  return [roundStep(load + inc, stepKg), `${inc >= 0 ? '+' : ''}${g(inc)} kg: ${amrapReps} reps on the AMRAP set`]
}
