/// <reference types="node" />
/**
 * Replays the backend scenario (test/gen_scenario.py) through the local repositories and
 * compares every answer with the server's.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { collectBackup, parseBackup, replaceBackup } from '../src/lib/backup'
import * as ex from '../src/lib/repo/exercises'
import * as pg from '../src/lib/repo/programs'
import * as prof from '../src/lib/repo/profile'
import { insert, RepoError, type Param } from '../src/lib/repo/sql'
import * as st from '../src/lib/repo/stats'
import * as wk from '../src/lib/repo/workouts'
import { PROGRAM_TEMPLATES } from '../src/lib/templates'
import type { Lift } from '../src/lib/types'
import { memoryDb, strip } from './helpers'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any
const scenario: Any = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'scenario.json'), 'utf8'))
const today: string = scenario.today

const SESSION_COLS = ['id', 'finished_at', 'date', 'iso_year', 'iso_week', 'program', 'title', 'source', 'duration_sec', 'notes']

/** Floats from Python and JS may differ in the last bit after sums; compare at 1e-9. */
function same(actual: unknown, expected: unknown, path = '$'): void {
  if (typeof expected === 'number' && typeof actual === 'number') {
    assert.ok(Math.abs(actual - expected) < 1e-9, `${path}: ${actual} != ${expected}`)
    return
  }
  if (Array.isArray(expected)) {
    assert.ok(Array.isArray(actual), `${path}: not an array`)
    assert.equal((actual as unknown[]).length, expected.length, `${path}: length`)
    expected.forEach((e, i) => same((actual as unknown[])[i], e, `${path}[${i}]`))
    return
  }
  if (expected && typeof expected === 'object') {
    assert.ok(actual && typeof actual === 'object', `${path}: not an object (${JSON.stringify(actual)})`)
    const a = actual as Record<string, unknown>
    assert.deepEqual(Object.keys(a).sort(), Object.keys(expected).sort(), `${path}: keys`)
    for (const k of Object.keys(expected)) same(a[k], (expected as Record<string, unknown>)[k], `${path}.${k}`)
    return
  }
  assert.equal(actual, expected, path)
}

const check = (actual: unknown, expected: unknown, label: string) => same(strip(actual), strip(expected), label)

test('scenario parity with the backend', async () => {
  const db = memoryDb()
  const now = new Date().toISOString()
  await insert(
    db,
    'sessions',
    scenario.boostcamp.sessions.map((s: Any) => ({ ...Object.fromEntries(SESSION_COLS.map((c) => [c, s[c]])), updated_at: now })),
  )
  await insert(db, 'sets', scenario.boostcamp.sets as Record<string, Param>[])
  await ex.seed(db)

  const programs: string[] = []
  const dayId = async (pi: number, week: number, day: number) =>
    (await db.getFirstAsync<{ id: string }>('SELECT id FROM program_days WHERE program_id = ? AND week_num = ? AND day_num = ?', [
      programs[pi],
      week,
      day,
    ]))!.id
  const exId = async (name: string) => (await ex.idFor(db, name, true))!

  for (const [i, s] of (scenario.steps as Any[]).entries()) {
    const label = `step ${i} ${s.op}`
    switch (s.op) {
      case 'profile':
        await prof.updateProfile(db, s.patch)
        break
      case 'bodyweight':
        await st.setBodyweight(db, s.date, s.kg)
        break
      case 'workout': {
        const body = { ...s.body }
        if (s.program_day) {
          body.enrollment_id = (await pg.activeEnrollment(db))!.id
          body.program_day_id = await dayId(0, s.program_day.week, s.program_day.day)
        }
        await wk.saveWorkout(db, s.id, body)
        break
      }
      case 'tm':
        await ex.setTrainingMax(db, await exId(s.exercise), {
          weight_kg: s.weight_kg,
          from_estimate: s.from_estimate,
          pct: s.pct,
          step_kg: await prof.plateStep(db),
        })
        break
      case 'program': {
        const id = await pg.saveProgram(db, s.body)
        programs.push(id)
        check(await pg.exportProgram(db, id), s.expect, label)
        break
      }
      case 'invalid_program':
        await assert.rejects(pg.saveProgram(db, s.body), (e) => e instanceof RepoError && e.status === 422, label)
        break
      case 'enroll':
        check(await pg.enroll(db, programs[s.program], s.week, s.day), s.expect, label)
        break
      case 'next':
        check(await pg.nextWorkout(db), s.expect, label)
        break
      case 'next_day':
        check(await pg.nextWorkout(db, await dayId(0, s.day.week, s.day.day)), s.expect, label)
        break
      case 'tms':
        check(await ex.listTrainingMaxes(db), s.expect, label)
        break
      case 'active':
        check(await pg.activeEnrollment(db), s.expect, label)
        break
      case 'move':
        check(await pg.moveEnrollment(db, s.week, s.day), s.expect, label)
        break
      case 'unenroll':
        await pg.unenroll(db)
        check(await pg.activeEnrollment(db), s.expect, label)
        break
      case 'list_programs':
        check(await pg.listPrograms(db), s.expect, label)
        break
      case 'previous':
        check(await wk.previous(db, s.exercise), s.expect, label)
        break
      case 'library':
        check(await ex.listLibrary(db), s.expect, label)
        break
      default:
        throw new Error(`unknown op ${s.op}`)
    }
  }

  const x = scenario.stats
  const lifts: Lift[] = ['squat', 'bench', 'deadlift']
  check(await st.prs(db, today), x.prs, 'prs')
  check(await st.listSessions(db, 20, 5), x.sessions, 'sessions')
  check(await st.sessionDetail(db, 'wr-prog-0002'), x.detail, 'detail')
  check(await st.weeklyVolume(db, 16, today), x.weekly, 'weekly')
  check(await st.weekStreak(db, today, 12), x.streak, 'streak')
  for (const l of lifts) {
    check(await st.liftHistory(db, l), x.history[l], `history ${l}`)
    check(await st.liftEstimate(db, l), x.estimate[l], `estimate ${l}`)
    check(await st.actualMaxes(db, l), x.actual[l], `actual ${l}`)
    check(await st.repMaxCurve(db, l, today), x.curve[l], `curve ${l}`)
  }
  check(await st.intensityDistribution(db, 20, null, today), x.intensity, 'intensity')
  check(await st.intensityDistribution(db, 20, 'bench', today), x.intensity_bench, 'intensity bench')
  check(await st.prTimeline(db, today), x.timeline, 'timeline')
  check(await st.totalSeries(db, 'm'), x.total, 'total')
  check(await st.listBodyweight(db), x.bodyweight, 'bodyweight')
  check(await st.exerciseNames(db), x.exercise_names, 'exercise names')

  // Every change was recorded for sync.
  const ops = await db.getAllAsync<{ n: number }>('SELECT COUNT(*) AS n FROM outbox', [])
  assert.ok(ops[0].n > 0)
})

test('editing a program keeps the ids of days that still exist', async () => {
  const db = memoryDb()
  const rx = { exercise: 'Squat', sets_count: 3, rep_min: 5, progression_type: 'rpe', target_rpe: 8 }
  const id = await pg.saveProgram(db, { name: 'P', weeks: [{ days: [{ prescriptions: [rx] }, { prescriptions: [rx] }] }] })
  const before = (await pg.getProgram(db, id))!.weeks[0].days.map((d) => d.id)
  await pg.saveProgram(db, { name: 'P2', weeks: [{ days: [{ title: 'A', prescriptions: [rx, rx] }] }] }, id)
  const after = (await pg.getProgram(db, id))!
  assert.equal(after.name, 'P2')
  assert.deepEqual(
    after.weeks[0].days.map((d) => d.id),
    [before[0]],
  )
  assert.equal(after.weeks[0].days[0].prescriptions.length, 2)
})

test('reordering an active program keeps logged day identity and the next day', async () => {
  const db = memoryDb()
  const rx = { exercise: 'Squat', sets_count: 1, rep_min: 5, progression_type: 'rpe', target_rpe: 8 }
  const day = (title: string) => ({ title, prescriptions: [rx] })
  const id = await pg.saveProgram(db, { name: 'P', weeks: [{ days: [day('A'), day('B')] }, { days: [day('C')] }] })
  const initial = (await pg.getProgram(db, id))!
  const [a, b] = initial.weeks[0].days.map((d) => d.id)
  const c = initial.weeks[1].days[0].id
  const enrollment = await pg.enroll(db, id)
  await wk.saveWorkout(db, 'wr-aaaaaaaa-2', { finished_at: '2027-01-01T18:00:00', enrollment_id: enrollment.id, program_day_id: a, exercises: [{ name: 'Squat', sets: [{ weight_kg: 100, reps: 5 }] }] })
  assert.equal((await pg.nextWorkout(db))?.program_day_id, b)
  await pg.saveProgram(db, { name: 'P', weeks: [{ days: [day('C')] }, { days: [day('B'), day('A')] }] }, id, [[c], [b, a]])
  const reordered = (await pg.getProgram(db, id))!
  assert.deepEqual(reordered.weeks.map((w) => w.days.map((d) => d.id)), [[c], [b, a]])
  assert.equal((await pg.nextWorkout(db))?.program_day_id, b)
  assert.deepEqual((await pg.activeEnrollment(db))?.completed_day_ids, [a])
  assert.equal((await db.getFirstAsync<{ program_day_id: string }>('SELECT program_day_id FROM sessions WHERE id = ?', ['wr-aaaaaaaa-2']))?.program_day_id, a)
  await assert.rejects(pg.saveProgram(db, { name: 'P', weeks: [{ days: [day('A')] }] }, id, [['foreign-day']]), (e) => e instanceof RepoError && e.status === 422)
})

test('workout edits do not advance the program twice', async () => {
  const db = memoryDb()
  const rx = { exercise: 'Squat', sets_count: 1, rep_min: 5, progression_type: 'rpe', target_rpe: 8 }
  const id = await pg.saveProgram(db, { name: 'P', weeks: [{ days: [{ prescriptions: [rx] }, { prescriptions: [rx] }, { prescriptions: [rx] }] }] })
  const e = await pg.enroll(db, id)
  const next = (await pg.nextWorkout(db))!
  const body = {
    finished_at: '2027-01-01T18:00:00+01:00',
    enrollment_id: e.id,
    program_day_id: next.program_day_id,
    exercises: [{ name: 'Squat', sets: [{ weight_kg: 100, reps: 5 }] }],
  }
  assert.equal((await wk.saveWorkout(db, 'wr-aaaaaaaa-1', body)).advanced, true)
  assert.equal((await pg.activeEnrollment(db))!.current_day, 2)
  assert.equal((await wk.saveWorkout(db, 'wr-aaaaaaaa-1', body)).advanced, false)
  assert.equal((await pg.activeEnrollment(db))!.current_day, 2)
  await assert.rejects(wk.saveWorkout(db, 'bad id', body))
  assert.equal(await wk.deleteWorkout(db, 'wr-aaaaaaaa-1'), true)
  assert.equal((await st.listSessions(db)).total, 0)
})

test('backup round trip preserves program progress, history, settings and outbox', async () => {
  const source = memoryDb()
  const rx = { exercise: 'Squat', sets_count: 1, rep_min: 5, progression_type: 'rpe', target_rpe: 8 }
  const id = await pg.saveProgram(source, { name: 'Backup', weeks: [{ days: [{ prescriptions: [rx] }, { prescriptions: [rx] }] }] })
  await prof.updateProfile(source, { units: 'lb', name: 'Alex' })
  const enrollment = await pg.enroll(source, id)
  await wk.saveWorkout(source, 'wr-backup-1234', { finished_at: '2027-01-01T18:00:00', enrollment_id: enrollment.id, program_day_id: (await pg.nextWorkout(source))!.program_day_id, exercises: [{ name: 'Squat', sets: [{ weight_kg: 100, reps: 5 }] }] })
  await st.setBodyweight(source, '2027-01-01', 80)
  const backup = parseBackup(JSON.parse(JSON.stringify(await collectBackup(source, null, []))))
  const restored = memoryDb()
  await replaceBackup(restored, backup)
  assert.deepEqual((await pg.getProgram(restored, id))?.weeks, (await pg.getProgram(source, id))?.weeks)
  assert.equal((await pg.nextWorkout(restored))?.program_day_id, (await pg.nextWorkout(source))?.program_day_id)
  assert.deepEqual(await st.sessionDetail(restored, 'wr-backup-1234'), await st.sessionDetail(source, 'wr-backup-1234'))
  assert.deepEqual(await prof.getProfile(restored), await prof.getProfile(source))
  assert.deepEqual(await st.listBodyweight(restored), await st.listBodyweight(source))
  assert.equal((await collectBackup(restored, null, [])).tables.outbox.length, backup.tables.outbox.length)
  assert.ok((await collectBackup(restored, null, [])).tables.outbox.every((row) => row.failed === 1))
  assert.throws(() => parseBackup({ ...backup, schema: 99 }), /Unsupported/)
  const broken = parseBackup({ ...backup, tables: { ...backup.tables, sets: backup.tables.sets.map((set) => ({ ...set, session_id: 'missing' })) } })
  await assert.rejects(replaceBackup(memoryDb(), broken))
})

test('custom lift mappings re-tag history and reject ambiguous assignment', async () => {
  const db = memoryDb()
  await wk.saveWorkout(db, 'wr-maps-0001', { finished_at: '2027-01-01T18:00:00', exercises: [{ name: 'My Squat', sets: [{ weight_kg: 100, reps: 5 }] }] })
  assert.equal((await db.getFirstAsync<{ lift: string | null }>('SELECT lift FROM sets WHERE session_id = ?', ['wr-maps-0001']))?.lift, null)

  assert.equal(await prof.updateProfile(db, { lift_map: { squat: ['My Squat'], bench: [], deadlift: [] } }), true)
  assert.equal((await db.getFirstAsync<{ lift: string | null }>('SELECT lift FROM sets WHERE session_id = ?', ['wr-maps-0001']))?.lift, 'squat')

  // The same exercise cannot count for two lifts, whatever the spelling.
  await assert.rejects(prof.updateProfile(db, { lift_map: { squat: ['my squat'], bench: ['My Squat'], deadlift: [] } }), /multiple lifts/)

  // A repeated update with the same mapping does not claim a change.
  assert.equal(await prof.updateProfile(db, { lift_map: { squat: ['My Squat'], bench: [], deadlift: [] } }), false)
})

test('staged progression advances, changes stage, resets and applies once per workout', async () => {
  const db = memoryDb()
  const rule = {
    stages: [
      { sets: 5, reps: 3, amrap: true },
      { sets: 6, reps: 2, amrap: true },
      { sets: 10, reps: 1, amrap: true },
    ],
    increment_kg: 5,
    start_pct_1rm: 0.85,
    reset: 'restart' as const,
  }
  const id = await pg.saveProgram(db, {
    name: 'GZCLP',
    repeat: true,
    weeks: [{ days: [{ title: 'Squat', prescriptions: [{ exercise: 'Squat (Barbell)', progression_type: 'staged', staged_rule: rule }] }] }],
  })
  const exerciseId = (await ex.idFor(db, 'Squat (Barbell)', true))!
  await ex.setTrainingMax(db, exerciseId, { weight_kg: 100 })
  const enrollment = await pg.enroll(db, id)

  let next = (await pg.nextWorkout(db))!
  assert.equal(next.exercises[0].target_weight_kg, 85)
  assert.equal(next.exercises[0].sets.length, 5)
  assert.equal(next.exercises[0].sets.at(-1)?.target_reps, '3+')
  assert.equal(next.exercises[0].stage_index, 0)

  const log = async (wid: string, reps: number[], amrapLast = true) => {
    const day = (await pg.nextWorkout(db))!
    const body = {
      finished_at: `2031-01-${wid.slice(-2)}T18:00:00`,
      enrollment_id: enrollment.id,
      program_day_id: day.program_day_id,
      exercises: [{
        name: 'Squat (Barbell)',
        sets: reps.map((r, i) => ({
          weight_kg: day.exercises[0].target_weight_kg!,
          reps: r,
          set_type: (amrapLast && i === reps.length - 1 ? 'amrap' : 'working') as 'amrap' | 'working',
        })),
      }],
    }
    return wk.saveWorkout(db, wid, body)
  }

  const saved = await log('wr-staged-01', [3, 3, 3, 3, 3])
  assert.equal(saved.stage_changes.length, 1)
  assert.equal(saved.stage_changes[0].outcome, 'progress')
  next = (await pg.nextWorkout(db))!
  assert.equal(next.exercises[0].target_weight_kg, 90)
  assert.equal(next.exercises[0].sets.length, 5)
  // Editing/re-uploading the same workout must not advance twice.
  await log('wr-staged-01', [3, 3, 3, 3, 3])
  assert.equal((await pg.nextWorkout(db))!.exercises[0].target_weight_kg, 90)

  await log('wr-staged-02', [3, 3, 3, 3, 2])
  next = (await pg.nextWorkout(db))!
  assert.equal(next.exercises[0].target_weight_kg, 90)
  assert.equal(next.exercises[0].sets.length, 6)
  assert.equal(next.exercises[0].stage_index, 1)

  await log('wr-staged-03', [2, 2, 2, 2, 2, 2])
  next = (await pg.nextWorkout(db))!
  assert.equal(next.exercises[0].target_weight_kg, 95)
  assert.equal(next.exercises[0].sets.length, 6)

  await log('wr-staged-04', [2, 2, 2, 2, 2, 1])
  next = (await pg.nextWorkout(db))!
  assert.equal(next.exercises[0].target_weight_kg, 95)
  assert.equal(next.exercises[0].sets.length, 10)

  const reset = await log('wr-staged-05', [1, 1, 1, 1, 1, 1, 1, 1, 1])
  assert.equal(reset.stage_changes[0].outcome, 'reset')
  next = (await pg.nextWorkout(db))!
  assert.equal(next.exercises[0].target_weight_kg, 85)
  assert.equal(next.exercises[0].sets.length, 5)
  assert.equal(next.exercises[0].stage_index, 0)
})

test('repeating program wraps to the first day and keeps applying progression', async () => {
  const db = memoryDb()
  const rx = { exercise: 'Squat', sets_count: 1, rep_min: 5, progression_type: 'linear', increment_kg: 2.5 }
  const id = await pg.saveProgram(db, {
    name: 'Loop',
    repeat: true,
    weeks: [{ days: [{ title: 'A', prescriptions: [rx] }, { title: 'B', prescriptions: [rx] }] }],
  })
  const enrollment = await pg.enroll(db, id)
  const doDay = async (wid: string, weight: number) => {
    const day = (await pg.nextWorkout(db))!
    await wk.saveWorkout(db, wid, {
      finished_at: `2031-02-${wid.slice(-2)}T18:00:00`,
      enrollment_id: enrollment.id,
      program_day_id: day.program_day_id,
      exercises: [{ name: 'Squat', sets: [{ weight_kg: weight, reps: 5 }] }],
    })
    return day.day_num
  }
  assert.equal(await doDay('wr-loopaa-01', 100), 1)
  assert.equal(await doDay('wr-loopaa-02', 102.5), 2)
  assert.equal((await pg.nextWorkout(db))!.day_num, 1)
  assert.equal((await pg.activeEnrollment(db))?.active, 1)
})

test('program templates validate, save and round-trip', async () => {
  const db = memoryDb()
  for (const template of PROGRAM_TEMPLATES) {
    const id = await pg.saveProgram(db, template.body)
    const exported = (await pg.exportProgram(db, id))!
    assert.equal(exported.repeat, true)
    const copy = await pg.importProgram(db, exported)
    assert.equal((await pg.exportProgram(db, copy))?.name, exported.name)
  }
  const gzclp = PROGRAM_TEMPLATES.find((t) => t.id === 'gzclp')!
  const id = await pg.saveProgram(db, gzclp.body)
  const missing = await pg.missingTrainingMaxes(db, id)
  assert.deepEqual(missing, ['Bench Press (Barbell)', 'Deadlift (Barbell)', 'Overhead Press', 'Squat (Barbell)'])
})
