/** Exercise library and training maxes (backend `exercises.py`). */
import { roundStep } from '../domain/progression'
import { estimate1rm } from '../domain/estimate'
import { DEFAULT_LIFT_MAP, pyRound } from '../domain/config'
import type { Id, LibraryExercise, Lift, TrainingMax } from '../types'
import { applyLiftMap, exerciseToLift, liftMap, updateProfile } from './profile'
import { liftEstimate } from './stats'
import { newId, nowIso, outbox, RepoError, scalar, type Sql } from './sql'

/** Add missing names to the library (case-insensitive). */
export async function ensure(db: Sql, names: Iterable<string>, opts: { outbox?: boolean } = {}): Promise<void> {
  const sync = opts.outbox ?? true
  let mapping: Record<string, Lift> | null = null
  for (const raw of names) {
    const name = raw.trim()
    if (!name) continue
    if (await db.getFirstAsync('SELECT 1 FROM exercises WHERE name = ?', [name])) continue
    mapping ??= await exerciseToLift(db)
    const id = newId()
    const now = nowIso()
    await db.runAsync('INSERT INTO exercises (id, name, lift, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [
      id,
      name,
      mapping[name] ?? null,
      now,
      now,
    ])
    if (sync) await outbox(db, 'exercise', id, 'upsert')
  }
}

/** Idempotent: add every known exercise name and refresh `lift` from the mapping. */
export async function seed(db: Sql, opts: { outbox?: boolean } = {}): Promise<void> {
  const names = (await db.getAllAsync<{ exercise: string }>('SELECT DISTINCT exercise FROM sets', [])).map((r) => r.exercise)
  const mapping = await exerciseToLift(db)
  await ensure(db, [...names, ...Object.keys(DEFAULT_LIFT_MAP), ...Object.keys(mapping)], { outbox: opts.outbox ?? false })
  for (const r of await db.getAllAsync<{ id: string; name: string; lift: Lift | null }>('SELECT id, name, lift FROM exercises', [])) {
    const lift = mapping[r.name.trim()] ?? null
    if (lift !== r.lift) await db.runAsync('UPDATE exercises SET lift = ? WHERE id = ?', [lift, r.id])
  }
}

export async function idFor(db: Sql, name: string, create = false): Promise<Id | null> {
  const find = () => scalar<string>(db, 'SELECT id FROM exercises WHERE name = ?', [name.trim()])
  let id = await find()
  if (id == null && create) {
    await ensure(db, [name])
    id = await find()
  }
  return id
}

const LIST = `
    SELECT e.id, e.name, e.lift, e.equipment, e.notes, e.created_at,
           tm.weight_kg AS training_max_kg,
           (SELECT COUNT(*) FROM sets s WHERE s.exercise = e.name COLLATE NOCASE) AS sets
    FROM exercises e LEFT JOIN training_maxes tm ON tm.exercise_id = e.id
`

export async function listLibrary(db: Sql): Promise<LibraryExercise[]> {
  return db.getAllAsync<LibraryExercise>(LIST + ' ORDER BY sets DESC, e.name COLLATE NOCASE', [])
}

export async function getExercise(db: Sql, id: Id): Promise<LibraryExercise | null> {
  return db.getFirstAsync<LibraryExercise>(LIST + ' WHERE e.id = ?', [id])
}

/** Put `name` under `lift` in the profile mapping. Returns true when it changed. */
async function setLift(db: Sql, name: string, lift: Lift | null, oldName: string | null = null): Promise<boolean> {
  const current = await liftMap(db)
  const drop = new Set([name.toLowerCase(), (oldName ?? name).toLowerCase()])
  const next = Object.fromEntries(
    Object.entries(current).map(([l, names]) => [l, names.filter((n) => !drop.has(n.toLowerCase()))]),
  ) as typeof current
  if (lift) next[lift].push(name)
  const key = (m: typeof current) => JSON.stringify(Object.values(m).map((v) => [...v].sort()))
  if (key(next) === key(current)) return false
  return updateProfile(db, { lift_map: next })
}

export interface ExerciseFields {
  name?: string
  lift?: Lift | null
  equipment?: string | null
  notes?: string | null
}

function checkFields(f: ExerciseFields) {
  if (f.name != null && (f.name.trim().length < 1 || f.name.trim().length > 120)) throw new RepoError('Name must be 1-120 characters', 422)
  if (f.equipment && f.equipment.length > 60) throw new RepoError('Equipment is too long', 422)
  if (f.notes && f.notes.length > 500) throw new RepoError('Notes are too long', 422)
}

export async function createExercise(db: Sql, fields: ExerciseFields & { name: string }): Promise<LibraryExercise> {
  checkFields(fields)
  const name = fields.name.trim()
  if ((await idFor(db, name)) != null) throw new RepoError(`An exercise named '${name}' already exists`)
  const id = newId()
  const now = nowIso()
  await db.runAsync(
    'INSERT INTO exercises (id, name, equipment, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id, name, fields.equipment ?? null, fields.notes ?? null, now, now],
  )
  await outbox(db, 'exercise', id, 'upsert')
  await setLift(db, name, fields.lift ?? null)
  await seed(db, { outbox: false })
  return (await getExercise(db, id))!
}

export async function updateExercise(db: Sql, id: Id, fields: ExerciseFields): Promise<LibraryExercise> {
  checkFields(fields)
  const ex = await getExercise(db, id)
  if (!ex) throw new RepoError('Exercise not found', 404)
  const name = (fields.name || ex.name).trim()
  if (name !== ex.name) {
    if (ex.sets) throw new RepoError("Exercises with logged sets can't be renamed")
    const other = await idFor(db, name)
    if (other != null && other !== id) throw new RepoError(`An exercise named '${name}' already exists`)
  }
  await db.runAsync(
    'UPDATE exercises SET name = ?, equipment = ?, notes = ?, updated_at = ?, revision = revision + 1 WHERE id = ?',
    [name, 'equipment' in fields ? (fields.equipment ?? null) : ex.equipment, 'notes' in fields ? (fields.notes ?? null) : ex.notes, nowIso(), id],
  )
  await outbox(db, 'exercise', id, 'upsert')
  if ('lift' in fields || name !== ex.name) {
    await setLift(db, name, 'lift' in fields ? (fields.lift ?? null) : ex.lift, ex.name)
  }
  await seed(db, { outbox: false })
  return (await getExercise(db, id))!
}

export async function deleteExercise(db: Sql, id: Id): Promise<void> {
  const ex = await getExercise(db, id)
  if (!ex) throw new RepoError('Exercise not found', 404)
  if (await db.getFirstAsync('SELECT 1 FROM program_prescriptions WHERE exercise_id = ?', [id])) {
    throw new RepoError('This exercise is used by a program')
  }
  if (ex.sets) throw new RepoError("Exercises with logged sets can't be deleted")
  await db.runAsync('DELETE FROM exercises WHERE id = ?', [id])
  await outbox(db, 'exercise', id, 'delete')
  await setLift(db, ex.name, null)
}

// --- estimates and training maxes ------------------------------------------------------

/** Rolling 1RM estimate: the lift estimate for mapped lifts, else from this exercise's sets. */
export async function estimated1rm(db: Sql, id: Id): Promise<number | null> {
  const ex = await db.getFirstAsync<{ name: string; lift: Lift | null }>('SELECT name, lift FROM exercises WHERE id = ?', [id])
  if (!ex) return null
  if (ex.lift) return (await liftEstimate(db, ex.lift)).current?.e1rm_kg ?? null
  const obs = await db.getAllAsync<{ date: string; weight_kg: number; reps: number }>(
    `SELECT ss.date, s.weight_kg, s.reps FROM sets s JOIN sessions ss ON ss.id = s.session_id
     WHERE s.exercise = ? COLLATE NOCASE AND s.weight_kg > 0`,
    [ex.name],
  )
  if (!obs.length) return null
  return estimate1rm(obs, obs.reduce((m, o) => (o.date > m ? o.date : m), obs[0].date))
}

export async function trainingMax(db: Sql, id: Id): Promise<number | null> {
  return scalar<number>(db, 'SELECT weight_kg FROM training_maxes WHERE exercise_id = ?', [id])
}

export async function listTrainingMaxes(db: Sql): Promise<TrainingMax[]> {
  const rows = await db.getAllAsync<Omit<TrainingMax, 'estimated_1rm_kg'>>(
    `SELECT tm.exercise_id, e.name AS exercise, e.lift, tm.weight_kg, tm.updated_at
     FROM training_maxes tm JOIN exercises e ON e.id = tm.exercise_id
     ORDER BY e.name COLLATE NOCASE`,
    [],
  )
  const out: TrainingMax[] = []
  for (const r of rows) out.push({ ...r, estimated_1rm_kg: await estimated1rm(db, r.exercise_id) })
  return out
}

/** Writes a training max (no outbox: callers decide; see setTrainingMax). */
export async function writeTrainingMax(db: Sql, id: Id, weightKg: number): Promise<void> {
  await db.runAsync(
    `INSERT INTO training_maxes (exercise_id, weight_kg, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(exercise_id) DO UPDATE SET weight_kg = excluded.weight_kg,
     updated_at = excluded.updated_at, revision = revision + 1`,
    [id, weightKg, nowIso()],
  )
}

export async function setTrainingMax(
  db: Sql,
  id: Id,
  opts: { weight_kg?: number | null; from_estimate?: boolean; pct?: number; step_kg?: number | null },
): Promise<TrainingMax> {
  if (!(await getExercise(db, id))) throw new RepoError('Exercise not found', 404)
  let weight = opts.weight_kg ?? null
  if (opts.from_estimate) {
    const pct = opts.pct ?? 1
    if (!(pct > 0 && pct <= 1.2)) throw new RepoError('Percentage must be between 0 and 120%', 422)
    const est = await estimated1rm(db, id)
    if (est == null) throw new RepoError('No 1RM estimate for this exercise yet; enter the training max by hand', 422)
    weight = est * pct
    if (opts.step_kg) weight = roundStep(weight, opts.step_kg)
  }
  if (weight == null || !(weight > 0) || weight > 1000) throw new RepoError('weight_kg or from_estimate is required', 422)
  await writeTrainingMax(db, id, pyRound(weight, 2))
  await outbox(db, 'training_max', id, 'upsert')
  return (await listTrainingMaxes(db)).find((t) => t.exercise_id === id)!
}

export async function deleteTrainingMax(db: Sql, id: Id): Promise<boolean> {
  const r = await db.runAsync('DELETE FROM training_maxes WHERE exercise_id = ?', [id])
  if (r.changes) await outbox(db, 'training_max', id, 'delete')
  return r.changes > 0
}

export { applyLiftMap }
