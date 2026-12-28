/**
 * Progression math, ported from `backend/app/progression.py`: pure functions that turn a
 * prescription into a target load. All weights are kg, rounded to the plate step.
 */
import { E1RM_MAX_REPS, pyRound } from './config'
import type { StageDef, StagedRule } from '../types'

export type { StageDef, StagedRule } from '../types'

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

export type StagedLogged = [weightKg: number, reps: number, setType: string | null | undefined]

export function stagedScheme(stage: StageDef): string {
  const reps = stage.amrap ? `${stage.reps}+` : String(stage.reps)
  return `${stage.sets}×${reps}`
}

/** Starting working weight: explicit kg wins over a percentage of the training max. */
export function stagedInitial(rule: StagedRule, tmKg: number | null, stepKg: number): number | null {
  if (rule.start_weight_kg != null) return roundStep(rule.start_weight_kg, stepKg)
  if (rule.start_pct_1rm != null && tmKg) return roundStep(tmKg * rule.start_pct_1rm, stepKg)
  return null
}

/** Advance a staged progression from the logged working sets. */
export function stagedAdvance(
  rule: StagedRule,
  stageIdx: number,
  weightKg: number | null,
  cycleStartKg: number | null,
  logged: StagedLogged[],
  tmKg: number | null,
  stepKg: number,
): [number, number, number, string, string] {
  const stages = rule.stages
  const idx = Math.max(0, Math.min(stageIdx, stages.length - 1))
  const work = logged.filter(([, , t]) => t !== 'dropset')
  const initial = stagedInitial(rule, tmKg, stepKg)
  if (!work.length) {
    const w = weightKg ?? initial
    if (w == null) return [idx, 0, 0, 'none', 'No sets logged']
    const c = cycleStartKg ?? w
    return [idx, w, c, 'none', 'No sets logged']
  }
  const load = Math.max(...work.map(([w]) => w))
  const current = weightKg ?? initial ?? load
  const cycleStart = cycleStartKg ?? current
  const stage = stages[idx]
  const needed = stage.sets
  const top = work.filter(([w]) => w === load).map(([, r, t]) => [r, t] as [number, string | null | undefined])
  const baseHit = top.length >= needed && top.slice(0, needed).reduce((a, [r]) => a + r, 0) >= needed * stage.reps
  const amrapReps = top.find(([, t]) => t === 'amrap')?.[0] ?? null
  const target = rule.amrap_target_reps
  const deload = rule.fail_deload_pct
  const scheme = stagedScheme(stage)
  const inc = rule.increment_kg
  const keep = (outcome: string, msg: string): [number, number, number, string, string] => [idx, current, cycleStart, outcome, msg]

  if (target != null) {
    if (baseHit && amrapReps != null && amrapReps >= target) {
      return [idx, roundStep(load + inc, stepKg), cycleStart, 'progress', `+${g(inc)} kg: ${amrapReps} reps on the AMRAP set reached ${target}`]
    }
    if (!baseHit && deload) {
      const newW = roundStep(load * (1 - deload), stepKg)
      return [idx, newW, cycleStart, 'deload', `Failed ${scheme}: lower ${g(deload * 100)}% for next session`]
    }
    const goal = baseHit ? `${target} reps on the AMRAP set` : `${needed * stage.reps} total reps`
    return keep('repeat', `Same weight: aim for ${goal}`)
  }

  if (baseHit) return [idx, roundStep(load + inc, stepKg), cycleStart, 'progress', `+${g(inc)} kg: completed ${scheme}`]
  if (deload) {
    const newW = roundStep(load * (1 - deload), stepKg)
    return [idx, newW, cycleStart, 'deload', `Failed ${scheme}: lower ${g(deload * 100)}% for next session`]
  }
  if (idx + 1 < stages.length) {
    const nxt = stages[idx + 1]
    return [idx + 1, load, cycleStart, 'stage', `Failed ${scheme}: switch to ${stagedScheme(nxt)} at ${g(load)} kg`]
  }
  if ((rule.reset ?? 'restart') === 'add') {
    const add = rule.reset_add_kg ?? inc
    const newW = roundStep(cycleStart + add, stepKg)
    return [0, newW, newW, 'reset', `Failed ${scheme}: restart at ${stagedScheme(stages[0])} with ${g(newW)} kg`]
  }
  const newW = initial ?? cycleStart
  return [0, newW, newW, 'reset', `Failed ${scheme}: restart ${stagedScheme(stages[0])} at ${g(newW)} kg`]
}
