import { randomUUID } from 'expo-crypto'
import type { NextWorkout, SetType, Units, WorkoutUpload } from './api'
import { localIso, parseNum, toKg } from './format'
import { persistedStore } from './store'
import { stopRest } from './timer'

export interface DraftSet {
  key: string
  /** As typed, in the draft's display units. */
  weight: string
  reps: string
  rpe: string
  rir: string
  type: SetType
  done: boolean
  /** Program targets: reps as text ("5", "8-12", "5+"), weight in kg. */
  targetReps?: string | null
  targetWeightKg?: number | null
}

export interface DraftExercise {
  key: string
  name: string
  restSec: number
  /** Which effort column the exercise shows. */
  effort: 'rpe' | 'rir'
  sets: DraftSet[]
  /** Program prescription summary, e.g. "RPE 8" or "+2.5 kg: all sets hit 5 reps". */
  targetNote?: string | null
}

export interface Draft {
  id: string
  startedAt: number
  units: Units
  title: string
  notes: string
  exercises: DraftExercise[]
  /** Set when the workout follows a program day. */
  program?: string | null
  enrollmentId?: number | null
  programDayId?: number | null
}

export const DEFAULT_REST_SEC = 180

/** The in-progress workout survives app restarts. */
export const draftStore = persistedStore<Draft | null>('weightroom.draft', null)

/** Last fetched program day, so "Today" works offline. Cleared when a program workout is finished. */
export const nextStore = persistedStore<NextWorkout | null>('weightroom.next', null)

export const newKey = () => randomUUID()

/** Drop the workout in progress without saving anything. */
export function abandonDraft() {
  draftStore.set(null)
  void stopRest()
}

export function newDraft(units: Units): Draft {
  const d = new Date()
  return {
    id: `wr-${randomUUID()}`,
    startedAt: d.getTime(),
    units,
    title: `Workout ${d.toLocaleDateString(undefined, { weekday: 'long' })}`,
    notes: '',
    exercises: [],
  }
}

export function emptySet(from?: DraftSet): DraftSet {
  return {
    key: newKey(),
    weight: from?.weight ?? '',
    reps: from?.reps ?? '',
    rpe: '',
    rir: '',
    type: from?.type ?? 'working',
    done: false,
    targetReps: from?.targetReps,
    targetWeightKg: from?.targetWeightKg,
  }
}

/** A draft pre-filled with the program day's targets (shown as placeholders). */
export function newDraftFromNext(next: NextWorkout, units: Units): Draft {
  return {
    ...newDraft(units),
    title: `${next.title}`,
    program: next.program,
    enrollmentId: next.enrollment_id,
    programDayId: next.program_day_id,
    exercises: next.exercises.map((e) => ({
      key: newKey(),
      name: e.exercise,
      restSec: e.rest_sec ?? DEFAULT_REST_SEC,
      effort: e.progression_type === 'rir' ? 'rir' : 'rpe',
      targetNote: e.reason,
      sets: e.sets.map((t) => ({
        ...emptySet(),
        type: t.set_type,
        targetReps: t.target_reps,
        targetWeightKg: t.target_weight_kg,
      })),
    })),
  }
}

export function newExercise(name: string, sets = 3): DraftExercise {
  return { key: newKey(), name, restSec: DEFAULT_REST_SEC, effort: 'rpe', sets: Array.from({ length: sets }, () => emptySet()) }
}

/** A set counts when it is checked off with a valid weight and at least one rep. */
export function validSet(s: DraftSet): boolean {
  const w = parseNum(s.weight)
  const r = parseNum(s.reps)
  return s.done && w != null && w >= 0 && r != null && r >= 1 && Number.isInteger(r)
}

export function doneCount(d: Draft): number {
  return d.exercises.reduce((n, e) => n + e.sets.filter(validSet).length, 0)
}

function clampOpt(s: string, lo: number, hi: number): number | null {
  const n = parseNum(s)
  return n == null || n < lo || n > hi ? null : n
}

/** Build the upload body. Only completed sets are sent; exercises without any are dropped. */
export function toUpload(d: Draft, finishedAt: Date): WorkoutUpload {
  return {
    finished_at: localIso(finishedAt),
    title: d.title.trim() || null,
    program: d.program ?? null,
    enrollment_id: d.enrollmentId ?? null,
    program_day_id: d.programDayId ?? null,
    notes: d.notes.trim() || null,
    duration_sec: Math.max(0, Math.round((finishedAt.getTime() - d.startedAt) / 1000)),
    exercises: d.exercises
      .map((e) => ({
        name: e.name.trim(),
        sets: e.sets.filter(validSet).map((s) => ({
          weight_kg: Math.round(toKg(parseNum(s.weight)!, d.units) * 100) / 100,
          reps: parseNum(s.reps)!,
          rpe: clampOpt(s.rpe, 1, 10),
          rir: clampOpt(s.rir, 0, 10),
          set_type: s.type,
          target_reps: s.targetReps ?? null,
          target_weight_kg: s.targetWeightKg ?? null,
        })),
      }))
      .filter((e) => e.name && e.sets.length > 0),
  }
}

// --- draft mutations ---------------------------------------------------------------

export function updateExercise(exKey: string, fn: (e: DraftExercise) => DraftExercise | null) {
  draftStore.set((d) =>
    d && {
      ...d,
      exercises: d.exercises.flatMap((e) => {
        if (e.key !== exKey) return [e]
        const next = fn(e)
        return next ? [next] : []
      }),
    },
  )
}

export function updateSet(exKey: string, setKey: string, fn: (s: DraftSet) => DraftSet | null) {
  updateExercise(exKey, (e) => ({
    ...e,
    sets: e.sets.flatMap((s) => {
      if (s.key !== setKey) return [s]
      const next = fn(s)
      return next ? [next] : []
    }),
  }))
}

export function addExercise(name: string) {
  draftStore.set((d) => d && { ...d, exercises: [...d.exercises, newExercise(name)] })
}

export function moveExercise(exKey: string, delta: -1 | 1) {
  draftStore.set((d) => {
    if (!d) return d
    const i = d.exercises.findIndex((e) => e.key === exKey)
    const j = i + delta
    if (i < 0 || j < 0 || j >= d.exercises.length) return d
    const list = [...d.exercises]
    ;[list[i], list[j]] = [list[j], list[i]]
    return { ...d, exercises: list }
  })
}

export const SET_TYPES: SetType[] = ['working', 'amrap', 'dropset']
export const REST_CHOICES = [60, 90, 120, 150, 180, 240, 300]
