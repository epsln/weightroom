/**
 * Training programs, enrollment and next-workout targets (backend `programs.py`).
 *
 * Differences from the server, on purpose:
 * - ids are uuids;
 * - saving an existing program keeps the ids of days that still exist (same week/day), so
 *   logged days and queued workouts stay linked after an edit.
 */
import * as P from '../domain/progression'
import type {
  AmrapRule,
  Enrollment,
  Id,
  NextExercise,
  NextWorkout,
  Prescription,
  PrescriptionInput,
  PrescriptionSet,
  Program,
  ProgramInput,
  ProgramSummary,
  ResolvedSet,
  StageChange,
  StagedRule,
} from '../types'
import { estimated1rm, getExercise, idFor, trainingMax, writeTrainingMax } from './exercises'
import { plateStep } from './profile'
import { newId, nowIso, outbox, RepoError, scalar, type Sql } from './sql'
import { previous } from './workouts'

export const EXPORT_FORMAT = 'weightroom.program/v1'

// --- validation (pydantic models of the server) -----------------------------------------

const SET_TYPES = ['working', 'amrap', 'dropset']
const SET_LOADS = ['rpe', 'rir', 'pct_1rm']
const PROGRESSIONS = ['rpe', 'rir', 'pct_1rm', 'linear', 'double', 'staged']

function bad(msg: string): never {
  throw new RepoError(msg, 422)
}

type Num = number | null | undefined

function num(v: unknown, name: string, { min, max, gt, int = false }: { min?: number; max?: number; gt?: number; int?: boolean }): Num {
  if (v == null) return v as null | undefined
  if (typeof v !== 'number' || !Number.isFinite(v)) bad(`${name} must be a number`)
  if (int && !Number.isInteger(v)) bad(`${name} must be a whole number`)
  if (min != null && v < min) bad(`${name} must be >= ${min}`)
  if (gt != null && v <= gt) bad(`${name} must be > ${gt}`)
  if (max != null && v > max) bad(`${name} must be <= ${max}`)
  return v
}

function str(v: unknown, name: string, maxLen: number, minLen = 0): string | null | undefined {
  if (v == null) return v as null | undefined
  if (typeof v !== 'string') bad(`${name} must be text`)
  if (v.length > maxLen) bad(`${name} is too long (max ${maxLen})`)
  if (v.length < minLen) bad(`${name} is required`)
  return v
}

function oneOf<T extends string>(v: unknown, name: string, allowed: string[], dflt: T): T {
  if (v == null) return dflt
  if (!allowed.includes(v as string)) bad(`${name} must be one of ${allowed.join(', ')}`)
  return v as T
}

function checkLoad(kind: string, rpe: Num, rir: Num, pct: Num) {
  if (kind === 'rpe' && rpe == null) bad("progression 'rpe' needs target_rpe")
  if (kind === 'rir' && rir == null) bad("progression 'rir' needs target_rir")
  if (kind === 'pct_1rm' && pct == null) bad("progression 'pct_1rm' needs target_pct_1rm")
}

function validSet(raw: Record<string, unknown>): PrescriptionSet {
  const s: PrescriptionSet = {
    rep_min: num(raw.rep_min, 'rep_min', { min: 1, max: 100, int: true }) ?? bad('rep_min is required'),
    rep_max: num(raw.rep_max, 'rep_max', { min: 1, max: 100, int: true }) ?? null,
    set_type: oneOf(raw.set_type, 'set_type', SET_TYPES, 'working'),
    progression_type: oneOf(raw.progression_type, 'progression_type', SET_LOADS, 'pct_1rm'),
    target_rpe: num(raw.target_rpe, 'target_rpe', { min: 1, max: 10 }) ?? null,
    target_rir: num(raw.target_rir, 'target_rir', { min: 0, max: 10 }) ?? null,
    target_pct_1rm: num(raw.target_pct_1rm, 'target_pct_1rm', { gt: 0, max: 1.5 }) ?? null,
  }
  if (s.rep_max != null && s.rep_max < s.rep_min) bad('rep_max must be >= rep_min')
  checkLoad(s.progression_type, s.target_rpe, s.target_rir, s.target_pct_1rm)
  return s
}

function validRule(raw: unknown): AmrapRule | null {
  if (raw == null) return null
  const r = raw as Record<string, unknown>
  const mode = oneOf<'tm' | 'load'>(r.mode, 'amrap_rule.mode', ['tm', 'load'], undefined as never)
  if (!mode) bad('amrap_rule.mode is required')
  const tiersRaw = (r.tiers as Record<string, unknown>[] | undefined) ?? P.DEFAULT_AMRAP_TIERS.map(([min_reps, increment_kg]) => ({ min_reps, increment_kg }))
  if (!Array.isArray(tiersRaw) || tiersRaw.length < 1 || tiersRaw.length > 10) bad('amrap_rule needs 1-10 tiers')
  const tiers = tiersRaw.map((t) => ({
    min_reps: num(t.min_reps, 'min_reps', { min: 0, max: 100, int: true }) ?? bad('min_reps is required'),
    increment_kg: num(t.increment_kg, 'increment_kg', { min: -50, max: 50 }) ?? bad('increment_kg is required'),
  }))
  if (new Set(tiers.map((t) => t.min_reps)).size !== tiers.length) bad('AMRAP tiers need distinct min_reps')
  tiers.sort((a, b) => a.min_reps - b.min_reps)
  return { mode, tiers }
}

/** Normalized prescription, as stored. */
export interface RxIn {
  exercise_id?: Id
  exercise?: string
  sets: PrescriptionSet[] | null
  sets_count: number
  rep_min: number
  rep_max: number | null
  set_type: 'working' | 'amrap' | 'dropset'
  progression_type: NonNullable<PrescriptionInput['progression_type']>
  target_rpe: number | null
  target_rir: number | null
  target_pct_1rm: number | null
  increment_kg: number | null
  double_trigger: 'all' | 'first' | 'total' | null
  amrap_rule: AmrapRule | null
  staged_rule: StagedRule | null
  rest_sec: number | null
  notes: string | null
}

function validStagedRule(raw: unknown): StagedRule | null {
  if (raw == null) return null
  const r = raw as Record<string, unknown>
  if (!Array.isArray(r.stages) || r.stages.length < 1 || r.stages.length > 10) bad('staged_rule needs 1-10 stages')
  const stages = r.stages.map((x) => {
    const s = x as Record<string, unknown>
    return {
      sets: num(s.sets, 'stage.sets', { min: 1, max: 20, int: true }) ?? bad('stage.sets is required'),
      reps: num(s.reps, 'stage.reps', { min: 1, max: 100, int: true }) ?? bad('stage.reps is required'),
      amrap: s.amrap === true,
    }
  })
  const increment_kg = num(r.increment_kg, 'staged_rule.increment_kg', { gt: 0, max: 50 }) ?? bad('staged_rule.increment_kg is required')
  const start_pct_1rm = num(r.start_pct_1rm, 'start_pct_1rm', { gt: 0, max: 1.5 }) ?? null
  const start_weight_kg = num(r.start_weight_kg, 'start_weight_kg', { min: 0, max: 1000 }) ?? null
  if (start_pct_1rm == null && start_weight_kg == null) bad('staged_rule needs start_pct_1rm or start_weight_kg')
  const reset = oneOf<'restart' | 'add'>(r.reset, 'reset', ['restart', 'add'], 'restart')
  const reset_add_kg = num(r.reset_add_kg, 'reset_add_kg', { gt: 0, max: 50 }) ?? null
  const amrap_target_reps = num(r.amrap_target_reps, 'amrap_target_reps', { min: 1, max: 100, int: true }) ?? null
  const fail_deload_pct = num(r.fail_deload_pct, 'fail_deload_pct', { gt: 0, min: 0, max: 0.99 }) ?? null
  return { stages, increment_kg, start_pct_1rm, start_weight_kg, reset, reset_add_kg, amrap_target_reps, fail_deload_pct }
}

function validRx(raw: Record<string, unknown>): RxIn {
  const hasId = raw.exercise_id != null
  const hasName = raw.exercise != null
  if (hasId === hasName) bad('Give exactly one of exercise_id or exercise')
  const progression_type = oneOf<NonNullable<PrescriptionInput['progression_type']>>(raw.progression_type, 'progression_type', PROGRESSIONS, 'rpe')
  const staged_rule = raw.staged_rule != null ? validStagedRule(raw.staged_rule) : null
  const amrap_rule = validRule(raw.amrap_rule)
  const rx: RxIn = {
    ...(hasId ? { exercise_id: String(raw.exercise_id) } : { exercise: str(raw.exercise, 'exercise', 120, 1)! }),
    sets: null,
    sets_count: num(raw.sets_count, 'sets_count', { min: 1, max: 20, int: true }) as number,
    rep_min: num(raw.rep_min, 'rep_min', { min: 1, max: 100, int: true }) as number,
    rep_max: num(raw.rep_max, 'rep_max', { min: 1, max: 100, int: true }) ?? null,
    set_type: oneOf(raw.set_type, 'set_type', SET_TYPES, 'working'),
    progression_type,
    target_rpe: num(raw.target_rpe, 'target_rpe', { min: 1, max: 10 }) ?? null,
    target_rir: num(raw.target_rir, 'target_rir', { min: 0, max: 10 }) ?? null,
    target_pct_1rm: num(raw.target_pct_1rm, 'target_pct_1rm', { gt: 0, max: 1.5 }) ?? null,
    increment_kg: num(raw.increment_kg, 'increment_kg', { gt: 0, max: 50 }) ?? null,
    double_trigger: raw.double_trigger == null ? null : oneOf(raw.double_trigger, 'double_trigger', ['all', 'first', 'total'], 'all'),
    amrap_rule,
    staged_rule,
    rest_sec: num(raw.rest_sec, 'rest_sec', { min: 0, max: 1800, int: true }) ?? null,
    notes: str(raw.notes, 'notes', 500) ?? null,
  }
  if (progression_type === 'staged') {
    if (!staged_rule) bad("progression 'staged' needs staged_rule")
    if (raw.sets != null) bad('staged progression needs straight stages, not set-by-set rows')
    if (amrap_rule) bad('staged progression does not use amrap_rule')
    const first = staged_rule!.stages[0]
    return {
      ...rx,
      staged_rule,
      sets: null,
      sets_count: first.sets,
      rep_min: first.reps,
      rep_max: null,
      set_type: first.amrap ? 'amrap' : 'working',
      increment_kg: staged_rule!.increment_kg,
    }
  }
  if (staged_rule) bad("staged_rule needs progression 'staged'")
  const rule = rx.amrap_rule
  if (raw.sets != null) {
    if (!Array.isArray(raw.sets) || raw.sets.length < 1 || raw.sets.length > 20) bad('A prescription needs 1-20 sets')
    const sets = raw.sets.map((s) => validSet(s as Record<string, unknown>))
    if (rule?.mode === 'load') bad('AMRAP load progression needs straight sets with linear progression')
    if (rule && !(sets.some((x) => x.set_type === 'amrap') && sets.some((x) => x.progression_type === 'pct_1rm'))) {
      bad('AMRAP training-max progression needs an AMRAP set and % of TM sets')
    }
    // Summary columns mirror the sets so older readers still make sense of the row.
    return {
      ...rx,
      sets,
      sets_count: sets.length,
      rep_min: Math.min(...sets.map((s) => s.rep_min)),
      rep_max: Math.max(...sets.map((s) => s.rep_max || s.rep_min)),
      progression_type: sets[0].progression_type,
      set_type: 'working',
    }
  }
  if (rx.sets_count == null || rx.rep_min == null) bad('Give sets_count and rep_min, or a list of sets')
  if (rx.rep_max != null && rx.rep_max < rx.rep_min) bad('rep_max must be >= rep_min')
  const p = rx.progression_type
  checkLoad(p, rx.target_rpe, rx.target_rir, rx.target_pct_1rm)
  if (rule && rx.set_type !== 'amrap') bad('AMRAP progression needs the last set to be AMRAP')
  if (rule?.mode === 'tm' && p !== 'pct_1rm') bad('AMRAP training-max progression needs % of TM sets')
  if (rule?.mode === 'load' && p !== 'linear') bad('AMRAP load progression needs linear progression')
  if (rule?.mode === 'load') {
    return { ...rx, increment_kg: rx.increment_kg || rule.tiers[rule.tiers.length - 1].increment_kg || null }
  }
  if ((p === 'linear' || p === 'double') && rx.increment_kg == null) bad(`progression '${p}' needs increment_kg`)
  if (p === 'double' && (rx.rep_max == null || rx.rep_max <= rx.rep_min)) bad("progression 'double' needs a rep range (rep_max > rep_min)")
  return rx
}

export interface ProgramIn {
  name: string
  description: string | null
  repeat: boolean
  weeks: { days: { title: string | null; prescriptions: RxIn[] }[] }[]
}

/** Validate a program body (also accepts the export format; unknown keys are ignored). */
export function validateProgram(raw: unknown): ProgramIn {
  if (raw == null || typeof raw !== 'object') bad('A program must be a JSON object')
  const r = raw as Record<string, unknown>
  const name = str(r.name, 'name', 120, 1)
  if (name == null) bad('name is required')
  const weeks = r.weeks as Record<string, unknown>[]
  if (!Array.isArray(weeks) || weeks.length < 1 || weeks.length > 52) bad('A program needs 1-52 weeks')
  return {
    name,
    description: str(r.description, 'description', 2000) ?? null,
    repeat: r.repeat === true,
    weeks: weeks.map((w) => {
      const days = w?.days as Record<string, unknown>[]
      if (!Array.isArray(days) || days.length < 1 || days.length > 14) bad('A week needs 1-14 days')
      return {
        days: days.map((d) => {
          const rxs = d?.prescriptions as Record<string, unknown>[]
          if (!Array.isArray(rxs) || rxs.length < 1 || rxs.length > 30) bad('A day needs 1-30 exercises')
          return { title: str(d.title, 'title', 120) ?? null, prescriptions: rxs.map(validRx) }
        }),
      }
    }),
  }
}

// --- CRUD -----------------------------------------------------------------------------

/** Create (id undefined) or fully replace a program. Returns its id. */
export async function saveProgram(db: Sql, input: ProgramInput | ProgramIn | unknown, programId?: Id, dayIds?: (Id | undefined)[][]): Promise<Id> {
  const body = validateProgram(input)
  if (dayIds && (dayIds.length !== body.weeks.length || dayIds.some((w, i) => w.length !== body.weeks[i].days.length))) bad('Invalid day identity layout')
  const now = nowIso()
  if (programId != null && dayIds) {
    const knownRows = await db.getAllAsync<{ id: Id }>('SELECT id FROM program_days WHERE program_id = ?', [programId])
    const knownIds = new Set(knownRows.map((r) => r.id))
    const ids = dayIds.flat().filter((id): id is Id => id != null)
    if (ids.some((id) => !knownIds.has(id)) || new Set(ids).size !== ids.length) bad('Unknown or repeated program day identity')
  }
  for (const w of body.weeks)
    for (const d of w.days)
      for (const p of d.prescriptions) {
        if (p.exercise_id != null) {
          if (!(await getExercise(db, p.exercise_id))) throw new RepoError(`Unknown exercise_id ${p.exercise_id}`, 422)
        } else {
          p.exercise_id = (await idFor(db, p.exercise!, true))!
        }
      }
  const meta = [body.name.trim(), body.description, body.weeks.length, Math.max(...body.weeks.map((w) => w.days.length)), body.repeat ? 1 : 0]
  const keepDays = new Map<string, Id>()
  let selectedDay: Id | null = null
  if (programId == null && dayIds?.some((w) => w.some((id) => id != null))) bad('New programs cannot reuse existing day identities')
  if (programId == null) {
    programId = newId()
    await db.runAsync(
      `INSERT INTO programs (id, name, description, weeks_count, days_per_week, repeat, updated_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [programId, ...(meta as (string | number | null)[]), now, now],
    )
  } else {
    const r = await db.runAsync(
      `UPDATE programs SET name = ?, description = ?, weeks_count = ?, days_per_week = ?, repeat = ?, updated_at = ?,
       revision = revision + 1 WHERE id = ?`,
      [...(meta as (string | number | null)[]), now, programId],
    )
    if (!r.changes) throw new RepoError('Program not found', 404)
    for (const d of await db.getAllAsync<{ id: Id; week_num: number; day_num: number }>(
      'SELECT id, week_num, day_num FROM program_days WHERE program_id = ?',
      [programId],
    )) {
      keepDays.set(`${d.week_num}/${d.day_num}`, d.id)
    }
    selectedDay = await scalar<Id>(db, `SELECT d.id FROM program_days d JOIN enrollments e ON e.program_id = d.program_id
      WHERE e.program_id = ? AND e.active = 1 AND d.week_num = e.current_week AND d.day_num = e.current_day`, [programId]) ?? null
  }
  const known = new Set(keepDays.values())
  const requested = dayIds?.flat().filter((id): id is Id => id != null) ?? []
  if (requested.some((id) => !known.has(id)) || new Set(requested).size !== requested.length) bad('Unknown or repeated program day identity')
  const retained = new Set(dayIds ? requested : [...keepDays.values()].filter((id) => {
    const position = [...keepDays.entries()].find(([, v]) => v === id)?.[0]
    if (!position) return false
    const [wi, di] = position.split('/').map(Number)
    return !!body.weeks[wi - 1]?.days[di - 1]
  }))
  for (const id of known) if (!retained.has(id)) await db.runAsync('DELETE FROM program_days WHERE id = ?', [id])
  // Temporarily move retained rows out of the occupied positive range before renumbering.
  for (const [i, id] of [...retained].entries()) {
    await db.runAsync('UPDATE program_days SET week_num = ?, day_num = 1 WHERE id = ?', [1000 + i, id])
  }
  for (const [wi, w] of body.weeks.entries()) {
    for (const [di, d] of w.days.entries()) {
      let dayId = dayIds ? dayIds[wi][di] : keepDays.get(`${wi + 1}/${di + 1}`)
      if (dayId) {
        await db.runAsync('UPDATE program_days SET week_num = ?, day_num = ?, title = ? WHERE id = ?', [wi + 1, di + 1, d.title, dayId])
        await db.runAsync('DELETE FROM program_prescriptions WHERE program_day_id = ?', [dayId])
      } else {
        dayId = newId()
        await db.runAsync('INSERT INTO program_days (id, program_id, week_num, day_num, title) VALUES (?, ?, ?, ?, ?)', [
          dayId,
          programId,
          wi + 1,
          di + 1,
          d.title,
        ])
      }
      for (const [oi, p] of d.prescriptions.entries()) {
        await db.runAsync(
          `INSERT INTO program_prescriptions (id, program_day_id, order_idx, exercise_id, sets_count,
           rep_min, rep_max, set_type, progression_type, target_rpe, target_rir, target_pct_1rm,
           increment_kg, rest_sec, notes, sets_json, double_trigger, amrap_rule_json, staged_rule_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newId(),
            dayId,
            oi,
            p.exercise_id!,
            p.sets_count,
            p.rep_min,
            p.rep_max,
            p.set_type,
            p.progression_type,
            p.target_rpe,
            p.target_rir,
            p.target_pct_1rm,
            p.increment_kg,
            p.rest_sec,
            p.notes,
            p.sets ? JSON.stringify(p.sets.map(dropNulls)) : null,
            p.progression_type === 'double' && !p.sets ? (p.double_trigger ?? 'all') : null,
            p.amrap_rule ? JSON.stringify(p.amrap_rule) : null,
            p.staged_rule ? JSON.stringify(p.staged_rule) : null,
          ],
        )
      }
    }
  }
  if (selectedDay) {
    const position = await db.getFirstAsync<{ week_num: number; day_num: number }>('SELECT week_num, day_num FROM program_days WHERE id = ?', [selectedDay])
    if (position) await db.runAsync('UPDATE enrollments SET current_week = ?, current_day = ?, updated_at = ? WHERE program_id = ? AND active = 1', [position.week_num, position.day_num, now, programId])
  }
  await outbox(db, 'program', programId, 'upsert')
  return programId
}

const dropNulls = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null)) as T

export async function activeEnrollment(db: Sql): Promise<Enrollment | null> {
  const row = await db.getFirstAsync<Enrollment & Record<string, unknown>>(
    'SELECT id, program_id, started_at, current_week, current_day, active, finished_at FROM enrollments WHERE active = 1',
    [],
  )
  if (!row) return null
  return { ...row, completed_day_ids: [...(await completedDayIds(db, row.id))].sort() }
}

export async function listPrograms(db: Sql): Promise<ProgramSummary[]> {
  const active = await activeEnrollment(db)
  const rows = await db.getAllAsync<Omit<ProgramSummary, 'enrollment'>>(
    'SELECT id, name, description, weeks_count, days_per_week, repeat, updated_at FROM programs ORDER BY updated_at DESC',
    [],
  )
  return rows.map((r) => ({ ...r, enrollment: active && active.program_id === r.id ? active : null }))
}

const RX_COLS = [
  'sets_count',
  'rep_min',
  'rep_max',
  'set_type',
  'progression_type',
  'target_rpe',
  'target_rir',
  'target_pct_1rm',
  'increment_kg',
  'rest_sec',
  'notes',
  'double_trigger',
] as const

type Day = Program['weeks'][number]['days'][number]

async function days(db: Sql, programId: Id, dayId?: Id): Promise<Day[]> {
  const rows = await db.getAllAsync<Record<string, unknown>>(
    `SELECT d.id AS day_id, d.week_num, d.day_num, d.title, p.id AS prescription_id, p.order_idx,
            p.exercise_id, e.name AS exercise, e.lift, p.sets_json, p.amrap_rule_json, p.staged_rule_json, ${RX_COLS.map((c) => 'p.' + c).join(', ')}
     FROM program_days d
     LEFT JOIN program_prescriptions p ON p.program_day_id = d.id
     LEFT JOIN exercises e ON e.id = p.exercise_id
     WHERE d.program_id = ? ${dayId != null ? 'AND d.id = ?' : ''} ORDER BY d.week_num, d.day_num, p.order_idx`,
    dayId != null ? [programId, dayId] : [programId],
  )
  const out = new Map<Id, Day>()
  for (const r of rows) {
    let day = out.get(r.day_id as Id)
    if (!day) {
      day = { id: r.day_id as Id, week_num: r.week_num as number, day_num: r.day_num as number, title: r.title as string | null, prescriptions: [] }
      out.set(day.id, day)
    }
    if (r.prescription_id != null) {
      day.prescriptions.push({
        id: r.prescription_id,
        exercise_id: r.exercise_id,
        exercise: r.exercise,
        lift: r.lift,
        ...Object.fromEntries(RX_COLS.map((c) => [c, r[c]])),
        sets: r.sets_json ? JSON.parse(r.sets_json as string) : null,
        amrap_rule: r.amrap_rule_json ? JSON.parse(r.amrap_rule_json as string) : null,
        staged_rule: r.staged_rule_json ? JSON.parse(r.staged_rule_json as string) : null,
      } as unknown as Prescription)
    }
  }
  return [...out.values()]
}

export async function getProgram(db: Sql, id: Id): Promise<Program | null> {
  const row = await db.getFirstAsync<Omit<ProgramSummary, 'enrollment'>>(
    'SELECT id, name, description, weeks_count, days_per_week, repeat, updated_at FROM programs WHERE id = ?',
    [id],
  )
  if (!row) return null
  const weeks = new Map<number, Day[]>()
  for (const d of await days(db, id)) weeks.set(d.week_num, [...(weeks.get(d.week_num) ?? []), d])
  const active = await activeEnrollment(db)
  return {
    ...row,
    enrollment: active && active.program_id === id ? active : null,
    weeks: [...weeks.entries()].sort((a, b) => a[0] - b[0]).map(([week_num, ds]) => ({ week_num, days: ds })),
  }
}

export async function deleteProgram(db: Sql, id: Id): Promise<boolean> {
  const r = await db.runAsync('DELETE FROM programs WHERE id = ?', [id])
  if (r.changes) await outbox(db, 'program', id, 'delete')
  return r.changes > 0
}

/** Portable JSON: exercise names instead of ids; accepted by importProgram. */
export async function exportProgram(db: Sql, id: Id): Promise<(ProgramInput & { format: string }) | null> {
  const p = await getProgram(db, id)
  if (!p) return null
  return {
    format: EXPORT_FORMAT,
    name: p.name,
    description: p.description,
    ...(p.repeat ? { repeat: true } : {}),
    weeks: p.weeks.map((w) => ({
      days: w.days.map((d) => ({ title: d.title, prescriptions: d.prescriptions.map(exportRx) })),
    })),
  }
}

function exportRx(rx: Prescription): PrescriptionInput {
  const extra = {
    ...(rx.amrap_rule ? { amrap_rule: rx.amrap_rule } : {}),
    ...(rx.staged_rule ? { staged_rule: rx.staged_rule } : {}),
  }
  const keep = (cols: readonly string[]) =>
    Object.fromEntries(cols.filter((c) => (rx as unknown as Record<string, unknown>)[c] != null).map((c) => [c, (rx as unknown as Record<string, unknown>)[c]]))
  if (rx.sets) return { exercise: rx.exercise, sets: rx.sets, ...keep(['rest_sec', 'notes']), ...extra }
  return { exercise: rx.exercise, ...keep(RX_COLS), ...extra }
}

export const importProgram = (db: Sql, json: unknown) => saveProgram(db, json)

type Spec = PrescriptionSet

/** The prescription as one spec per set (straight sets are repeated). */
export function setSpecs(rx: Prescription | RxIn): Spec[] {
  if (rx.sets) return rx.sets.map((x) => ({ ...x }))
  const one: Spec = {
    rep_min: rx.rep_min,
    rep_max: rx.rep_max,
    set_type: rx.set_type,
    progression_type: rx.progression_type as Spec['progression_type'],
    target_rpe: rx.target_rpe,
    target_rir: rx.target_rir,
    target_pct_1rm: rx.target_pct_1rm,
  }
  const out = Array.from({ length: rx.sets_count }, () => ({ ...one }))
  // Straight sets marked AMRAP: only the last set is AMRAP.
  for (const spec of out.slice(0, -1)) if (spec.set_type === 'amrap') spec.set_type = 'working'
  return out
}

// --- enrollment ------------------------------------------------------------------------

function needsTrainingMax(rx: Prescription): boolean {
  if (rx.progression_type === 'staged') return rx.staged_rule?.start_pct_1rm != null
  return setSpecs(rx).some((x) => x.progression_type === 'pct_1rm')
}

/** Exercises with a %-of-TM set or staged %-of-TM start but no training max. */
export async function missingTrainingMaxes(db: Sql, programId: Id): Promise<string[]> {
  const missing = new Set<string>()
  for (const day of await days(db, programId)) {
    for (const rx of day.prescriptions) {
      if (needsTrainingMax(rx) && (await trainingMax(db, rx.exercise_id)) == null) missing.add(rx.exercise)
    }
  }
  return [...missing].sort()
}

/** Start a program. Any other active enrollment is ended. */
export async function enroll(db: Sql, programId: Id, week = 1, day = 1): Promise<Enrollment> {
  if (!(await db.getFirstAsync('SELECT 1 FROM programs WHERE id = ?', [programId]))) throw new RepoError('Program not found', 404)
  const missing = await missingTrainingMaxes(db, programId)
  if (missing.length) throw new RepoError(`Set a training max first for: ${missing.join(', ')}`, 422)
  if ((await dayId(db, programId, week, day)) == null) throw new RepoError(`Program has no week ${week} day ${day}`, 422)
  await endActive(db)
  const now = nowIso()
  const id = newId()
  await db.runAsync(
    `INSERT INTO enrollments (id, program_id, started_at, current_week, current_day, active, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, ?)`,
    [id, programId, now, week, day, now],
  )
  await outbox(db, 'enrollment', id, 'upsert')
  return (await activeEnrollment(db))!
}

async function endActive(db: Sql): Promise<boolean> {
  const id = await scalar<string>(db, 'SELECT id FROM enrollments WHERE active = 1')
  if (id == null) return false
  await db.runAsync('UPDATE enrollments SET active = 0, finished_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ?', [
    nowIso(),
    nowIso(),
    id,
  ])
  await outbox(db, 'enrollment', id, 'upsert')
  return true
}

export const unenroll = endActive

async function dayId(db: Sql, programId: Id, week: number, day: number): Promise<Id | null> {
  return scalar<string>(db, 'SELECT id FROM program_days WHERE program_id = ? AND week_num = ? AND day_num = ?', [programId, week, day])
}

async function nextPosition(db: Sql, programId: Id, week: number, day: number): Promise<[number, number] | null> {
  const r = await db.getFirstAsync<{ week_num: number; day_num: number }>(
    `SELECT week_num, day_num FROM program_days WHERE program_id = ?
     AND (week_num > ? OR (week_num = ? AND day_num > ?))
     ORDER BY week_num, day_num LIMIT 1`,
    [programId, week, week, day],
  )
  return r ? [r.week_num, r.day_num] : null
}

/** (week, day, day id) of the enrollment's current day, or the next existing one after an edit. */
async function current(db: Sql, e: Pick<Enrollment, 'program_id' | 'current_week' | 'current_day'>): Promise<[number, number, Id] | null> {
  let week = e.current_week
  let day = e.current_day
  let id = await dayId(db, e.program_id, week, day)
  if (id == null) {
    const nxt = await nextPosition(db, e.program_id, week, day)
    if (!nxt) return null
    ;[week, day] = nxt
    id = (await dayId(db, e.program_id, week, day))!
  }
  return [week, day, id]
}

export async function completedDayIds(db: Sql, enrollmentId: Id, exclude: string | null = null): Promise<Set<Id>> {
  const rows = await db.getAllAsync<{ d: Id }>(
    `SELECT DISTINCT program_day_id AS d FROM sessions
     WHERE enrollment_id = ? AND program_day_id IS NOT NULL AND id != ?`,
    [enrollmentId, exclude ?? ''],
  )
  return new Set(rows.map((r) => r.d))
}

async function dayOrder(db: Sql, programId: Id): Promise<[number, number, Id][]> {
  const rows = await db.getAllAsync<{ w: number; d: number; id: Id }>(
    'SELECT week_num AS w, day_num AS d, id FROM program_days WHERE program_id = ? ORDER BY week_num, day_num',
    [programId],
  )
  return rows.map((r) => [r.w, r.d, r.id])
}

/**
 * Record a logged program day. Days can be done in any order. Returns true when this is
 * the first session for that day in the enrollment (so AMRAP rules apply once). The current
 * day only moves when it is the one logged: to the next day not done yet, or the
 * enrollment finishes.
 */
export async function advance(db: Sql, enrollmentId: Id, programDayId: Id | null, sessionId: string | null = null): Promise<boolean> {
  const e = await db.getFirstAsync<Enrollment>('SELECT * FROM enrollments WHERE id = ? AND active = 1', [enrollmentId])
  if (!e || programDayId == null) return false
  const order = await dayOrder(db, e.program_id)
  if (!order.some((d) => d[2] === programDayId)) return false
  const repeat = !!(await scalar<number>(db, 'SELECT repeat FROM programs WHERE id = ?', [e.program_id]))
  const doneBefore = await completedDayIds(db, enrollmentId, sessionId)
  if (!repeat && doneBefore.has(programDayId)) return false
  const cur = await current(db, e)
  if (cur && cur[2] === programDayId) {
    const now = nowIso()
    if (repeat) {
      const pos = order.findIndex((d) => d[2] === cur[2])
      const nxt = order[(pos + 1) % order.length] ?? order[0]
      await db.runAsync(
        'UPDATE enrollments SET current_week = ?, current_day = ?, updated_at = ?, revision = revision + 1 WHERE id = ?',
        [nxt[0], nxt[1], now, enrollmentId],
      )
    } else {
      const done = new Set([...doneBefore, programDayId])
      const nxt = order.find((d) => (d[0] > cur[0] || (d[0] === cur[0] && d[1] > cur[1])) && !done.has(d[2]))
      if (!nxt) {
        await db.runAsync('UPDATE enrollments SET active = 0, finished_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ?', [now, now, enrollmentId])
      } else {
        await db.runAsync(
          'UPDATE enrollments SET current_week = ?, current_day = ?, updated_at = ?, revision = revision + 1 WHERE id = ?',
          [nxt[0], nxt[1], now, enrollmentId],
        )
      }
    }
  }
  return true
}

/** Set the active enrollment's current day (logged days are kept). */
export async function moveEnrollment(db: Sql, week: number, day: number): Promise<Enrollment> {
  const e = await activeEnrollment(db)
  if (!e) throw new RepoError('No active enrollment', 404)
  if ((await dayId(db, e.program_id, week, day)) == null) throw new RepoError(`Program has no week ${week} day ${day}`, 422)
  await db.runAsync('UPDATE enrollments SET current_week = ?, current_day = ?, updated_at = ?, revision = revision + 1 WHERE id = ?', [
    week,
    day,
    nowIso(),
    e.id,
  ])
  await outbox(db, 'enrollment', e.id, 'upsert')
  return (await activeEnrollment(db))!
}

export interface TmChange {
  exercise: string
  reps: number
  from_kg: number
  to_kg: number
}

/** Move training maxes from the first AMRAP set of each 'tm' prescription of the day. */
export async function applyAmrapTms(
  db: Sql,
  programDayId: Id,
  logged: Record<string, { reps: number; set_type?: string | null }[]>,
  stepKg: number,
): Promise<TmChange[]> {
  const programId = await scalar<string>(db, 'SELECT program_id FROM program_days WHERE id = ?', [programDayId])
  if (programId == null) return []
  const changes: TmChange[] = []
  for (const rx of (await days(db, programId, programDayId))[0].prescriptions) {
    const rule = rx.amrap_rule
    if (!rule || rule.mode !== 'tm') continue
    const amrap = (logged[rx.exercise.toLowerCase()] ?? []).filter((x) => x.set_type === 'amrap')
    const tm = await trainingMax(db, rx.exercise_id)
    if (!amrap.length || tm == null) continue
    const reps = Math.trunc(amrap[0].reps)
    const inc = P.amrapIncrement(
      reps,
      rule.tiers.map((t) => [t.min_reps, t.increment_kg]),
    )
    if (inc === 0) continue
    const next = P.roundStep(tm + inc, stepKg)
    await writeTrainingMax(db, rx.exercise_id, next)
    changes.push({ exercise: rx.exercise, reps, from_kg: tm, to_kg: next })
  }
  return changes
}

// --- staged progression state ----------------------------------------------------------

interface StagedStateRow {
  stage_idx: number
  weight_kg: number
  cycle_start_weight_kg: number
}

async function stagedState(db: Sql, enrollmentId: Id, programDayId: Id, exerciseId: Id, occurrence: number): Promise<StagedStateRow | null> {
  return db.getFirstAsync<StagedStateRow>(
    `SELECT stage_idx, weight_kg, cycle_start_weight_kg FROM program_progression_state
     WHERE enrollment_id = ? AND program_day_id = ? AND exercise_id = ? AND occurrence = ?`,
    [enrollmentId, programDayId, exerciseId, occurrence],
  )
}

/** Advance every staged prescription of the logged day. */
export async function applyStagedProgression(
  db: Sql,
  enrollmentId: Id,
  programDayId: Id | null,
  logged: Record<string, { weight_kg: number; reps: number; set_type?: string | null }[]>,
  stepKg: number,
): Promise<StageChange[]> {
  if (programDayId == null) return []
  const programId = await scalar<string>(db, 'SELECT program_id FROM program_days WHERE id = ?', [programDayId])
  if (programId == null) return []
  const changes: StageChange[] = []
  const occurrences = new Map<Id, number>()
  for (const rx of (await days(db, programId, programDayId))[0].prescriptions) {
    const occ = occurrences.get(rx.exercise_id) ?? 0
    occurrences.set(rx.exercise_id, occ + 1)
    if (rx.progression_type !== 'staged' || !rx.staged_rule) continue
    const sets = logged[rx.exercise.toLowerCase()] ?? []
    if (!sets.length) continue
    const rule = rx.staged_rule
    const tm = await trainingMax(db, rx.exercise_id)
    const state = await stagedState(db, enrollmentId, programDayId, rx.exercise_id, occ)
    const oldIdx = state?.stage_idx ?? 0
    const working = sets.filter((x) => x.set_type !== 'dropset')
    const oldWeight = state?.weight_kg ?? P.stagedInitial(rule, tm, stepKg) ?? Math.max(...working.map((x) => x.weight_kg), 0)
    const loggedSets: [number, number, string | null | undefined][] = sets.map((x) => [x.weight_kg, x.reps, x.set_type])
    const [idx, weight, cycleStart, outcome, message] = P.stagedAdvance(
      rule, oldIdx, state?.weight_kg ?? null, state?.cycle_start_weight_kg ?? null, loggedSets, tm, stepKg,
    )
    if (outcome === 'none') continue
    await db.runAsync(
      `INSERT INTO program_progression_state (enrollment_id, program_day_id, exercise_id, occurrence,
         stage_idx, weight_kg, cycle_start_weight_kg, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(enrollment_id, program_day_id, exercise_id, occurrence) DO UPDATE SET
         stage_idx = excluded.stage_idx, weight_kg = excluded.weight_kg,
         cycle_start_weight_kg = excluded.cycle_start_weight_kg, updated_at = excluded.updated_at`,
      [enrollmentId, programDayId, rx.exercise_id, occ, idx, weight, cycleStart, nowIso()],
    )
    if (outcome !== 'repeat') {
      changes.push({
        exercise: rx.exercise, from_stage: oldIdx, to_stage: idx, from_kg: oldWeight, to_kg: weight,
        outcome: outcome as StageChange['outcome'], message,
      })
    }
  }
  return changes
}

// --- next workout ----------------------------------------------------------------------

async function lastWorkingSets(db: Sql, exercise: string): Promise<[P.LastSets, string | null, number | null]> {
  const prev = await previous(db, exercise)
  if (!prev) return [[], null, null]
  const amrap = prev.sets.find((s) => s.set_type === 'amrap')?.reps ?? null
  const working: P.LastSets = prev.sets.filter((s) => s.set_type !== 'dropset').map((s) => [s.weight_kg, s.reps])
  return [working, prev.date, amrap]
}

function loadLabel(spec: Spec): string {
  if (spec.progression_type === 'pct_1rm') return `${P.g(spec.target_pct_1rm! * 100)}%`
  if (spec.progression_type === 'rpe') return `RPE ${P.g(spec.target_rpe!)}`
  return `${P.g(spec.target_rir!)} RIR`
}

/** Targets for one prescription, per set and summarized. */
export async function resolve(
  db: Sql,
  rx: Prescription,
  stepKg: number,
  ctx?: { enrollmentId: Id; programDayId: Id; occurrence: number },
): Promise<NextExercise> {
  const [last, lastDate, lastAmrap] = await lastWorkingSets(db, rx.exercise)
  const lastWeight = last.length ? Math.max(...last.map(([w]) => w)) : null
  const tm = await trainingMax(db, rx.exercise_id)
  if (rx.progression_type === 'staged' && rx.staged_rule) {
    const rule = rx.staged_rule
    const state = ctx ? await stagedState(db, ctx.enrollmentId, ctx.programDayId, rx.exercise_id, ctx.occurrence) : null
    const idx = Math.max(0, Math.min(state?.stage_idx ?? 0, rule.stages.length - 1))
    const stage = rule.stages[idx]
    const weight = state ? state.weight_kg : P.stagedInitial(rule, tm, stepKg)
    const sets: ResolvedSet[] = Array.from({ length: stage.sets }, (_, i) => {
      const amrap = !!stage.amrap && i === stage.sets - 1
      return {
        set_type: amrap ? 'amrap' : 'working',
        progression_type: 'staged',
        target_rpe: null,
        target_rir: null,
        target_pct_1rm: null,
        target_reps: P.repLabel(stage.reps, null, amrap),
        target_weight_kg: weight,
      }
    })
    const scheme = P.stagedScheme(stage)
    const reason = weight == null
      ? `${scheme}: ${rule.start_pct_1rm != null ? 'set a training max' : 'no starting weight'}`
      : `Stage ${idx + 1}/${rule.stages.length}: ${scheme} @ ${P.g(weight)} kg · +${P.g(rule.increment_kg)} kg on success`
    return {
      ...rx,
      sets,
      target_reps: sets[0].target_reps,
      target_weight_kg: weight,
      last_weight_kg: lastWeight,
      last_date: lastDate,
      e1rm_kg: null,
      training_max_kg: tm,
      reason,
      stage_index: idx,
      stage_count: rule.stages.length,
    }
  }
  const specs = setSpecs(rx)
  let e1rm: number | null = null
  if (specs.some((x) => x.progression_type === 'rpe' || x.progression_type === 'rir')) {
    e1rm = (await estimated1rm(db, rx.exercise_id)) || tm
  }
  const load = (spec: Spec): number | null => {
    if (spec.progression_type === 'pct_1rm') return P.pctTarget(tm, spec.target_pct_1rm!, stepKg)
    return P.effortTarget(e1rm, spec.rep_min, stepKg, { rpe: spec.target_rpe, rir: spec.target_rir })
  }
  const p = rx.progression_type
  let reason: string | null = null
  let shared: number | null = null
  const rule = rx.amrap_rule
  if (p === 'linear' && rule?.mode === 'load') {
    ;[shared, reason] = P.amrapLoad(
      lastWeight,
      lastAmrap,
      rule.tiers.map((t) => [t.min_reps, t.increment_kg]),
      stepKg,
    )
  } else if (p === 'linear') {
    ;[shared, reason] = P.linear(last, rx.sets_count, rx.rep_min, rx.increment_kg!, stepKg)
  } else if (p === 'double') {
    ;[shared, reason] = P.double(last, rx.sets_count, rx.rep_min, rx.rep_max!, rx.increment_kg!, stepKg, rx.double_trigger || 'all')
  }
  const sets: ResolvedSet[] = specs.map((spec) => ({
    set_type: spec.set_type,
    progression_type: spec.progression_type,
    target_rpe: spec.target_rpe ?? null,
    target_rir: spec.target_rir ?? null,
    target_pct_1rm: spec.target_pct_1rm ?? null,
    target_reps: P.repLabel(spec.rep_min, spec.rep_max, spec.set_type === 'amrap'),
    target_weight_kg: p === 'linear' || p === 'double' ? shared : load(spec),
  }))
  if (reason == null) {
    const labels = specs.map(loadLabel)
    const summary = new Set(labels).size === 1 ? labels[0] : labels.join(' / ')
    if (specs.some((x) => x.progression_type === 'pct_1rm') && !tm) reason = `${summary} of TM: set a training max`
    else if (specs.some((x) => x.progression_type === 'rpe' || x.progression_type === 'rir') && !e1rm) {
      reason = `${summary}: no history to suggest a load`
    } else if (specs.every((x) => x.progression_type === 'pct_1rm')) reason = `${summary} of TM`
    else reason = `${summary} from e1RM / TM`
  }
  if (rule?.mode === 'tm') reason += ' · AMRAP set updates the TM'
  return {
    ...rx,
    sets,
    target_reps: sets[0].target_reps,
    target_weight_kg: sets[0].target_weight_kg,
    last_weight_kg: lastWeight,
    last_date: lastDate,
    e1rm_kg: e1rm,
    training_max_kg: tm,
    reason,
  }
}

/** The active enrollment's current day, or `dayId` (any day of the active program). */
export async function nextWorkout(db: Sql, forDay?: Id | null): Promise<NextWorkout | null> {
  const e = await activeEnrollment(db)
  if (!e) return null
  const program = (await db.getFirstAsync<{ id: Id; name: string; weeks_count: number }>(
    'SELECT id, name, weeks_count FROM programs WHERE id = ?',
    [e.program_id],
  ))!
  let target = forDay ?? null
  if (target == null) {
    const cur = await current(db, e)
    if (!cur) return null
    target = cur[2]
  }
  const ds = await days(db, e.program_id, target)
  if (!ds.length) throw new RepoError('That day is not part of the active program', 404)
  const day = ds[0]
  const step = await plateStep(db)
  const exercises: NextExercise[] = []
  const occurrences = new Map<Id, number>()
  for (const rx of day.prescriptions) {
    const occ = occurrences.get(rx.exercise_id) ?? 0
    occurrences.set(rx.exercise_id, occ + 1)
    exercises.push(await resolve(db, rx, step, { enrollmentId: e.id, programDayId: day.id, occurrence: occ }))
  }
  return {
    enrollment_id: e.id,
    program_id: program.id,
    program: program.name,
    weeks_count: program.weeks_count,
    program_day_id: day.id,
    week_num: day.week_num,
    day_num: day.day_num,
    current_week: e.current_week,
    current_day: e.current_day,
    completed: !(await scalar<number>(db, 'SELECT repeat FROM programs WHERE id = ?', [e.program_id])) && (e.completed_day_ids ?? []).includes(day.id),
    title: day.title || `Week ${day.week_num} · Day ${day.day_num}`,
    plate_step_kg: step,
    exercises,
  }
}
