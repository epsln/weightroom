/**
 * One-off import of a server's data into the phone (history, programs, training maxes,
 * bodyweight, preferences and the active program). Uses the regular API, so it works with
 * the current server. Records that already exist on the phone are kept as they are.
 *
 * Until two-way sync lands, this is how existing users get their history onto the phone.
 */
import type { Api } from './api'
import { isoCalendar } from './domain/dates'
import { mutate, query } from './local'
import { idFor, seed, writeTrainingMax } from './repo/exercises'
import { activeEnrollment, enroll, saveProgram } from './repo/programs'
import { updateProfile } from './repo/profile'
import { insert, nowIso, scalar } from './repo/sql'
import type { BodyweightEntry, Profile, ProgramInput, ProgramSummary, SessionDetail, SessionSummary, TrainingMax } from './types'

export interface ImportResult {
  sessions: number
  programs: number
  trainingMaxes: number
  bodyweight: number
}

const PAGE = 100

export async function importFromServer(api: Api, progress?: (msg: string) => void): Promise<ImportResult> {
  progress?.('Reading profile…')
  const profile: Profile = await api.profile()

  progress?.('Reading history…')
  const summaries: SessionSummary[] = []
  for (let offset = 0; ; offset += PAGE) {
    const page = await api.sessions(PAGE, offset)
    summaries.push(...page.items)
    if (page.items.length < PAGE || summaries.length >= page.total) break
  }
  const known = new Set(await query(async (db) => (await db.getAllAsync<{ id: string }>('SELECT id FROM sessions', [])).map((r) => r.id)))
  const todo = summaries.filter((s) => !known.has(s.id))
  const details: (SessionDetail & { finished_at: string })[] = []
  for (const [i, s] of todo.entries()) {
    if (i % 10 === 0) progress?.(`Downloading workouts ${i + 1}-${Math.min(i + 10, todo.length)} of ${todo.length}…`)
    details.push({ ...(await api.session(s.id)), finished_at: s.finished_at })
  }

  progress?.('Reading programs…')
  const bodyweight: BodyweightEntry[] = await api.bodyweight().catch(() => [])
  const tms: TrainingMax[] = await api.trainingMaxes().catch(() => [])
  const programs: ProgramSummary[] = await api.programs().catch(() => [])
  const exports: { summary: ProgramSummary; body: ProgramInput }[] = []
  for (const p of programs) exports.push({ summary: p, body: await api.exportProgram(p.id) })

  progress?.('Saving on the phone…')
  return mutate(async (db) => {
    // Imported data came from the server: nothing to send back.
    const seqBefore = (await scalar<number>(db, 'SELECT COALESCE(MAX(seq), 0) FROM outbox')) ?? 0
    const result: ImportResult = { sessions: 0, programs: 0, trainingMaxes: 0, bodyweight: 0 }

    const local = await db.getFirstAsync<{ onboarded_at: string | null }>('SELECT onboarded_at FROM profile WHERE id = 1', [])
    await updateProfile(db, {
      ...(local?.onboarded_at ? {} : { units: profile.units, name: profile.name }),
      plate_step_kg: profile.plate_step_kg,
      ...(profile.dots_formula ? { dots_formula: profile.dots_formula } : {}),
      ...(profile.lift_map ? { lift_map: profile.lift_map } : {}),
    })

    for (const d of details) {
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
    await seed(db)

    for (const b of bodyweight) {
      const r = await db.runAsync('INSERT OR IGNORE INTO bodyweight (date, kg, updated_at) VALUES (?, ?, ?)', [b.date, b.kg, nowIso()])
      result.bodyweight += r.changes
    }

    for (const t of tms) {
      const id = (await idFor(db, t.exercise, true))!
      if ((await scalar(db, 'SELECT 1 FROM training_maxes WHERE exercise_id = ?', [id])) == null) {
        await writeTrainingMax(db, id, t.weight_kg)
        result.trainingMaxes++
      }
    }

    let toEnroll: { id: string; week: number; day: number } | null = null
    for (const { summary, body } of exports) {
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
  })
}
