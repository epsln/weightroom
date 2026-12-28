/** Workouts logged on the phone (backend `workouts.py`). */
import { brzycki, liftFor, pyRound } from '../domain/config'
import { isoCalendar } from '../domain/dates'
import type { PreviousPerformance, StageChange, WorkoutUpload } from '../types'
import { ensure } from './exercises'
import { advance, applyAmrapTms, applyStagedProgression, type TmChange } from './programs'
import { exerciseToLift, plateStep } from './profile'
import { insert, nowIso, outbox, RepoError, scalar, type Sql } from './sql'

export const SOURCE = 'companion'
export const WORKOUT_ID = /^wr-[A-Za-z0-9-]{8,64}$/

export interface SaveResult {
  /** First log of a program day in its enrollment (or any log in a repeating program). */
  advanced: boolean
  tm_changes: TmChange[]
  stage_changes: StageChange[]
}

function validate(id: string, w: WorkoutUpload) {
  if (!WORKOUT_ID.test(id)) throw new RepoError('Invalid workout id', 422)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(?:[+-]\d{2}:\d{2}|Z)?$/.test(w.finished_at) || Number.isNaN(new Date(w.finished_at).getTime())) throw new RepoError('Invalid finished_at', 422)
  if (!w.exercises.length || w.exercises.length > 50) throw new RepoError('A workout needs 1-50 exercises', 422)
  for (const e of w.exercises) {
    if (!e.name.trim() || e.name.length > 120) throw new RepoError('Invalid exercise name', 422)
    for (const s of e.sets) {
      if (!(Number.isFinite(s.weight_kg) && s.weight_kg >= 0 && s.weight_kg <= 1000)) throw new RepoError('Weight must be 0-1000 kg', 422)
      if (!(Number.isInteger(s.reps) && s.reps >= 1 && s.reps <= 100)) throw new RepoError('Reps must be 1-100', 422)
      if (s.rpe != null && !(Number.isFinite(s.rpe) && s.rpe >= 1 && s.rpe <= 10)) throw new RepoError('RPE must be 1-10', 422)
      if (s.rir != null && !(Number.isFinite(s.rir) && s.rir >= 0 && s.rir <= 10)) throw new RepoError('RIR must be 0-10', 422)
    }
  }
}

/**
 * Insert or replace a workout. `finished_at` is the phone's local time (offset ignored, like
 * the server). Program effects (advancing the enrollment, AMRAP training maxes) only apply on
 * the first save, so edits never apply them twice.
 */
export async function saveWorkout(db: Sql, id: string, w: WorkoutUpload): Promise<SaveResult> {
  validate(id, w)
  const mapping = await exerciseToLift(db)
  const local = w.finished_at.slice(0, 19).replace('T', ' ')
  const finishedAt = local.length === 16 ? `${local}:00` : local
  const date = finishedAt.slice(0, 10)
  const iso = isoCalendar(date)
  const existing = await db.getFirstAsync<{ source: string; revision: number; enrollment_id: string | null; program_day_id: string | null; program: string | null; duration_sec: number | null; upload_destination: string | null }>('SELECT source, revision, enrollment_id, program_day_id, program, duration_sec, upload_destination FROM sessions WHERE id = ?', [id])
  if (existing && existing.source !== SOURCE) throw new RepoError('Session id belongs to a Boostcamp session')

  await db.runAsync('DELETE FROM sets WHERE session_id = ?', [id])
  await db.runAsync('DELETE FROM sessions WHERE id = ?', [id])
  await insert(db, 'sessions', [
    {
      id,
      finished_at: finishedAt,
      date,
      iso_year: iso.year,
      iso_week: iso.week,
      program: existing?.program ?? w.program ?? null,
      title: w.title ?? null,
      source: SOURCE,
      duration_sec: existing?.duration_sec ?? w.duration_sec ?? null,
      notes: w.notes ?? null,
      enrollment_id: existing?.enrollment_id ?? w.enrollment_id ?? null,
      program_day_id: existing?.program_day_id ?? w.program_day_id ?? null,
      revision: existing ? existing.revision + 1 : 0,
      upload_destination: existing?.upload_destination ?? null,
      updated_at: nowIso(),
    },
  ])
  const names: string[] = []
  for (const [exIdx, ex] of w.exercises.entries()) {
    const name = ex.name.trim()
    if (ex.sets.length) names.push(name)
    const lift = liftFor(name, mapping)
    await insert(
      db,
      'sets',
      ex.sets.map((s, setIdx) => ({
        session_id: id,
        exercise_idx: exIdx,
        exercise: name,
        lift,
        set_idx: setIdx,
        weight_kg: s.weight_kg,
        reps: s.reps,
        volume_kg: pyRound(s.weight_kg * s.reps, 2),
        e1rm_kg: s.weight_kg > 0 ? brzycki(s.weight_kg, s.reps) : null,
        rpe: s.rpe ?? null,
        rir: s.rir ?? null,
        set_type: s.set_type ?? 'working',
        notes: null,
        target_reps: s.target_reps ?? null,
        target_weight_kg: s.target_weight_kg ?? null,
      })),
    )
  }
  await ensure(db, names)

  const result: SaveResult = { advanced: false, tm_changes: [], stage_changes: [] }
  if (!existing && w.enrollment_id != null) {
    result.advanced = await advance(db, w.enrollment_id, w.program_day_id ?? null, id)
    if (result.advanced) {
      const logged: Record<string, { weight_kg: number; reps: number; set_type?: string | null }[]> = {}
      for (const ex of w.exercises) (logged[ex.name.trim().toLowerCase()] ??= []).push(...ex.sets)
      const step = await plateStep(db)
      result.tm_changes = await applyAmrapTms(db, w.program_day_id!, logged, step)
      result.stage_changes = await applyStagedProgression(db, w.enrollment_id!, w.program_day_id!, logged, step)
    }
  }
  // The server re-applies the program effects itself; they ride along for reconciliation.
  await outbox(db, 'session', id, 'upsert', { workout: w, effects: result })
  return result
}

/** Delete a workout logged on the phone (Boostcamp sessions are read-only). */
export async function deleteWorkout(db: Sql, id: string): Promise<boolean> {
  const src = await scalar<string>(db, 'SELECT source FROM sessions WHERE id = ?', [id])
  if (src !== SOURCE) return false
  await db.runAsync('DELETE FROM sets WHERE session_id = ?', [id])
  await db.runAsync('DELETE FROM sessions WHERE id = ?', [id])
  await outbox(db, 'session', id, 'delete')
  return true
}

/** Sets from the most recent session (any source) containing `exercise`. */
export async function previous(db: Sql, exercise: string, exclude?: string | null): Promise<PreviousPerformance | null> {
  const params: string[] = [exercise.trim()]
  let where = ''
  if (exclude) {
    where = 'AND ss.id != ?'
    params.push(exclude)
  }
  const row = await db.getFirstAsync<{ id: string; date: string; title: string | null; source: string }>(
    `SELECT ss.id, ss.date, ss.title, ss.source FROM sessions ss
     JOIN sets s ON s.session_id = ss.id
     WHERE s.exercise = ? COLLATE NOCASE ${where}
     ORDER BY ss.date DESC, ss.finished_at DESC LIMIT 1`,
    params,
  )
  if (!row) return null
  const sets = await db.getAllAsync<PreviousPerformance['sets'][number]>(
    `SELECT weight_kg, reps, rpe, rir, set_type, e1rm_kg FROM sets
     WHERE session_id = ? AND exercise = ? COLLATE NOCASE ORDER BY exercise_idx, set_idx`,
    [row.id, exercise.trim()],
  )
  return { session_id: row.id, date: row.date, title: row.title, source: row.source, sets }
}
