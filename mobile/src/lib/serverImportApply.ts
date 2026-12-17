/** Apply an already fetched server snapshot; kept separate from networking so tests can use a local DB. */
import { isoCalendar } from './domain/dates'
import { idFor, seed, writeTrainingMax } from './repo/exercises'
import { activeEnrollment, enroll, saveProgram } from './repo/programs'
import { getProfile, updateProfile, type ProfilePatch } from './repo/profile'
import { insert, nowIso, scalar, type Sql } from './repo/sql'
import type { ServerData } from './serverFetch'

export interface ImportResult {
  sessions: number
  programs: number
  trainingMaxes: number
  bodyweight: number
  /** Categories the connected server does not provide (an older Weightroom server). */
  unsupported: string[]
}

/** Apply an already fetched server snapshot; exported separately so it can be tested without networking. */
export async function applyServerImport(db: Sql, data: ServerData): Promise<ImportResult> {
  // Imported data came from the server: nothing to send back.
  const seqBefore = (await scalar<number>(db, 'SELECT COALESCE(MAX(seq), 0) FROM outbox')) ?? 0
  const result: ImportResult = { sessions: 0, programs: 0, trainingMaxes: 0, bodyweight: 0, unsupported: data.unsupported }

  // Before onboarding the server provides the defaults; afterwards it only fills gaps and
  // never replaces local choices. Values entered during onboarding are saved afterwards.
  const local = await getProfile(db)
  const patch: ProfilePatch = {}
  if (!local.onboarded) {
    patch.name = data.profile.name
    if (data.profile.sex && (data.profile.sex !== 'other' || data.profile.dots_formula)) patch.sex = data.profile.sex
    patch.units = data.profile.units
    patch.plate_step_kg = data.profile.plate_step_kg
    if (data.profile.dots_formula) patch.dots_formula = data.profile.dots_formula
    if (data.profile.lift_map) patch.lift_map = data.profile.lift_map
  } else {
    if (local.name == null && data.profile.name) patch.name = data.profile.name
    if (local.sex == null && data.profile.sex) {
      patch.sex = data.profile.sex
      if (data.profile.sex === 'other' && data.profile.dots_formula) patch.dots_formula = data.profile.dots_formula
    }
  }
  if (Object.keys(patch).length) await updateProfile(db, patch)

  for (const d of data.sessions) {
    const iso = isoCalendar(d.date)
    await insert(db, 'sessions', [
      {
        id: d.id,
        finished_at: d.finished_at,
        date: d.date,
        iso_year: iso.year,
        iso_week: iso.week,
        program: d.program,
        title: d.title,
        source: d.source,
        duration_sec: d.duration_sec,
        notes: d.notes,
        updated_at: nowIso(),
      },
    ])
    for (const [exIdx, ex] of d.exercises.entries()) {
      await insert(
        db,
        'sets',
        ex.sets.map((s) => ({
          session_id: d.id,
          exercise_idx: exIdx,
          exercise: ex.exercise,
          lift: ex.lift,
          set_idx: s.set_idx,
          weight_kg: s.weight_kg,
          reps: s.reps,
          volume_kg: s.volume_kg,
          e1rm_kg: s.e1rm_kg,
          rpe: s.rpe,
          rir: s.rir,
          set_type: s.set_type,
          notes: s.notes,
          target_reps: s.target_reps ?? null,
          target_weight_kg: s.target_weight_kg ?? null,
        })),
      )
    }
    result.sessions++
  }
  await seed(db, { outbox: false })

  for (const b of data.bodyweight) {
    const r = await db.runAsync('INSERT OR IGNORE INTO bodyweight (date, kg, updated_at) VALUES (?, ?, ?)', [b.date, b.kg, nowIso()])
    result.bodyweight += r.changes
  }

  for (const t of data.trainingMaxes) {
    const id = (await idFor(db, t.exercise, true))!
    if ((await scalar(db, 'SELECT 1 FROM training_maxes WHERE exercise_id = ?', [id])) == null) {
      await writeTrainingMax(db, id, t.weight_kg)
      result.trainingMaxes++
    }
  }

  let toEnroll: { id: string; week: number; day: number } | null = null
  for (const { summary, body } of data.programs) {
    const serverId = Number(summary.id)
    const existing = await scalar<string>(db, 'SELECT id FROM programs WHERE server_id = ?', [serverId])
    const id = existing ?? (await saveProgram(db, body))
    if (!existing) {
      await db.runAsync('UPDATE programs SET server_id = ? WHERE id = ?', [serverId, id])
      result.programs++
    }
    if (summary.enrollment) toEnroll = { id, week: summary.enrollment.current_week, day: summary.enrollment.current_day }
  }
  if (toEnroll && !(await activeEnrollment(db))) {
    await enroll(db, toEnroll.id, toEnroll.week, toEnroll.day).catch(() => null)
  }

  await db.runAsync('DELETE FROM outbox WHERE seq > ?', [seqBefore])
  return result
}
