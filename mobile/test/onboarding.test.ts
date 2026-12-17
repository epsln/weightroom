/// <reference types="node" />
/**
 * First-launch onboarding and local seeding (#38/#39): migration, default exercises,
 * profile fields, transactional/idempotent completion, server-import merging and the
 * program-start training-max prompt data.
 */
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { collectBackup, parseBackup, replaceBackup } from '../src/lib/backup'
import { MIGRATIONS } from '../src/lib/db/schema'
import { todayLocal } from '../src/lib/domain/dates'
import { LB_PER_KG } from '../src/lib/format'
import * as ex from '../src/lib/repo/exercises'
import { completeOnboarding } from '../src/lib/repo/onboarding'
import * as pg from '../src/lib/repo/programs'
import * as prof from '../src/lib/repo/profile'
import { scalar } from '../src/lib/repo/sql'
import * as st from '../src/lib/repo/stats'
import { applyServerImport } from '../src/lib/serverImportApply'
import type { ServerData } from '../src/lib/serverFetch'
import type { Lift, Profile } from '../src/lib/types'
import { memoryDb } from './helpers'

const round2 = (v: number) => Math.round(v * 100) / 100
const lbToKg = (v: number) => round2(v / LB_PER_KG)

test('migration v3 adds nullable sex without changing an existing profile', () => {
  const raw = new DatabaseSync(':memory:')
  raw.exec(MIGRATIONS[0])
  raw.exec(MIGRATIONS[1])
  raw.exec("UPDATE profile SET name = 'Old', units = 'lb', dots_formula = 'f' WHERE id = 1")
  raw.exec(MIGRATIONS[2])
  const row = raw.prepare('SELECT name, sex, units, dots_formula FROM profile WHERE id = 1').get() as Record<string, unknown>
  assert.equal(row.name, 'Old')
  assert.equal(row.sex, null)
  assert.equal(row.units, 'lb')
  assert.equal(row.dots_formula, 'f')
  raw.prepare("UPDATE profile SET sex = 'other' WHERE id = 1").run()
  assert.throws(() => raw.prepare("UPDATE profile SET sex = 'x' WHERE id = 1").run())
  raw.close()
})

test('fresh seed exposes default lift exercises without writing outbox rows', async () => {
  const db = memoryDb()
  await ex.seed(db, { outbox: false })
  const library = await ex.listLibrary(db)
  const names = library.map((e) => e.name)
  for (const expected of ['Squat', 'Bench Press', 'Deadlift']) assert.ok(names.includes(expected), expected)
  assert.ok(library.filter((e) => e.lift).length >= 6)
  assert.equal(await scalar<number>(db, 'SELECT COUNT(*) FROM outbox'), 0)

  const squat = library.find((e) => e.name === 'Squat')!
  await ex.setTrainingMax(db, squat.id, { weight_kg: 100 })
  const tms = await ex.listTrainingMaxes(db)
  assert.deepEqual(tms.map((t) => [t.exercise, t.weight_kg]), [['Squat', 100]])
})

test('skipping onboarding marks it complete once and seeds the library', async () => {
  const db = memoryDb()
  await completeOnboarding(db)
  const first = await prof.getProfile(db)
  assert.equal(first.onboarded, true)
  assert.equal(first.units, 'kg')
  assert.equal(first.sex, null)
  assert.ok((await ex.listLibrary(db)).length > 0)
  const onboardedAt = await scalar<string>(db, 'SELECT onboarded_at FROM profile WHERE id = 1')
  const outboxBefore = await scalar<number>(db, 'SELECT COUNT(*) FROM outbox')

  await completeOnboarding(db, { name: 'Ignored', units: 'lb' })
  assert.deepEqual(await prof.getProfile(db), first)
  assert.equal(await scalar<string>(db, 'SELECT onboarded_at FROM profile WHERE id = 1'), onboardedAt)
  assert.equal(await scalar<number>(db, 'SELECT COUNT(*) FROM outbox'), outboxBefore)
})

test('completing onboarding saves profile, bodyweight and lb-converted training maxes atomically', async () => {
  const db = memoryDb()
  await completeOnboarding(db, {
    name: 'Alex',
    sex: 'other',
    dots_formula: 'f',
    units: 'lb',
    bodyweight: 220,
    trainingMaxes: { squat: 315, bench: 225, deadlift: 405 },
  })
  const profile = await prof.getProfile(db)
  assert.equal(profile.name, 'Alex')
  assert.equal(profile.sex, 'other')
  assert.equal(profile.dots_formula, 'f')
  assert.equal(profile.units, 'lb')
  assert.equal(profile.onboarded, true)
  assert.ok(Math.abs(profile.plate_step_kg - 2.26796) < 1e-9)

  const bw = await st.listBodyweight(db)
  assert.equal(bw.length, 1)
  assert.equal(bw[0].kg, lbToKg(220))

  const tms = new Map((await ex.listTrainingMaxes(db)).map((t) => [t.exercise, t.weight_kg]))
  assert.equal(tms.get('Squat'), lbToKg(315))
  assert.equal(tms.get('Bench Press'), lbToKg(225))
  assert.equal(tms.get('Deadlift'), lbToKg(405))
  assert.equal(await scalar<number>(db, "SELECT COUNT(*) FROM outbox WHERE entity = 'exercise'"), 0)

  const backup = parseBackup(JSON.parse(JSON.stringify(await collectBackup(db, null, []))))
  const restored = memoryDb()
  await replaceBackup(restored, backup)
  assert.deepEqual(await prof.getProfile(restored), profile)
})

test('validation rejects invalid onboarding input without partial writes', async () => {
  const db = memoryDb()
  await assert.rejects(
    completeOnboarding(db, { sex: 'other' }),
    /Choose a DOTS formula/,
  )
  await assert.rejects(
    completeOnboarding(db, { trainingMaxes: { squat: -5 } }),
    /positive number/,
  )
  await assert.rejects(
    completeOnboarding(db, { bodyweight: 0 }),
    /positive number/,
  )
  const profile = await prof.getProfile(db)
  assert.equal(profile.onboarded, false)
  assert.equal(profile.sex, null)
  assert.equal((await st.listBodyweight(db)).length, 0)
  assert.equal(await scalar<number>(db, 'SELECT COUNT(*) FROM training_maxes'), 0)
})

test('profile gender follows the backend DOTS rule', async () => {
  const db = memoryDb()
  await assert.rejects(prof.updateProfile(db, { sex: 'other' }), /Choose a DOTS formula/)
  await prof.updateProfile(db, { sex: 'other', dots_formula: 'f' })
  assert.equal((await prof.getProfile(db)).dots_formula, 'f')
  assert.equal((await prof.getProfile(db)).sex, 'other')
  await prof.updateProfile(db, { sex: 'm' })
  assert.equal((await prof.getProfile(db)).dots_formula, 'm')
})

const serverProfile: Profile = {
  name: 'Server Name',
  sex: 'f',
  units: 'kg',
  plate_step_kg: 5,
  dots_formula: 'f',
  lift_map: { squat: ['Squat'], bench: ['Bench Press'], deadlift: ['Deadlift'] },
}

const serverTrainingMax = (exercise: string, lift: Lift, weight_kg: number) => ({
  exercise_id: exercise,
  exercise,
  lift,
  weight_kg,
  updated_at: '2027-01-01T00:00:00+00:00',
  estimated_1rm_kg: null,
})

function serverData(over: Partial<ServerData> = {}): ServerData {
  return {
    profile: serverProfile,
    sessions: [],
    bodyweight: [],
    trainingMaxes: [],
    programs: [],
    unsupported: [],
    ...over,
  }
}

test('server import never overwrites an onboarded user profile, bodyweight or training maxes', async () => {
  const db = memoryDb()
  await completeOnboarding(db, { name: 'Local', sex: 'm', units: 'lb', bodyweight: 220, trainingMaxes: { squat: 315 } })
  await st.setBodyweight(db, '2027-01-01', 90)

  const result = await applyServerImport(db, serverData({
    bodyweight: [{ date: '2027-01-01', kg: 80 }, { date: '2027-01-02', kg: 81 }],
    trainingMaxes: [serverTrainingMax('Squat', 'squat', 150), serverTrainingMax('Bench Press', 'bench', 100)],
  }))

  const profile = await prof.getProfile(db)
  assert.equal(profile.name, 'Local')
  assert.equal(profile.sex, 'm')
  assert.equal(profile.units, 'lb')
  assert.equal(profile.dots_formula, 'm')
  assert.ok(Math.abs(profile.plate_step_kg - 2.26796) < 1e-9)
  assert.equal(result.bodyweight, 1)
  assert.equal(result.trainingMaxes, 1)
  const weights = await st.listBodyweight(db)
  assert.equal(weights.find((b) => b.date === '2027-01-01')?.kg, 90)
  assert.equal(weights.find((b) => b.date === '2027-01-02')?.kg, 81)
  assert.equal(weights.find((b) => b.date === todayLocal())?.kg, lbToKg(220))
  const tms = new Map((await ex.listTrainingMaxes(db)).map((t) => [t.exercise, t.weight_kg]))
  assert.equal(tms.get('Squat'), lbToKg(315))
  assert.equal(tms.get('Bench Press'), 100)
})

test('server import fills missing profile fields after onboarding and full defaults before it', async () => {
  const filled = memoryDb()
  await completeOnboarding(filled)
  await applyServerImport(filled, serverData())
  const after = await prof.getProfile(filled)
  assert.equal(after.name, 'Server Name')
  assert.equal(after.sex, 'f')
  assert.equal(after.units, 'kg')
  assert.equal(after.dots_formula, 'f')

  const fresh = memoryDb()
  await applyServerImport(fresh, serverData())
  const before = await prof.getProfile(fresh)
  assert.equal(before.onboarded, false)
  assert.equal(before.name, 'Server Name')
  assert.equal(before.sex, 'f')
  assert.equal(before.units, 'kg')
  assert.equal(before.plate_step_kg, 5)
  assert.equal(before.dots_formula, 'f')
})

test('program-start training max requirements cover only percentage lifts and show current values', async () => {
  const db = memoryDb()
  const pct = { exercise: 'Squat', sets_count: 1, rep_min: 5, progression_type: 'pct_1rm', target_pct_1rm: 0.8 }
  const rpe = { exercise: 'Bench Press', sets_count: 1, rep_min: 8, progression_type: 'rpe', target_rpe: 8 }
  const id = await pg.saveProgram(db, { name: 'P', weeks: [{ days: [{ prescriptions: [pct, rpe, pct] }] }] })

  const initial = await pg.trainingMaxRequirements(db, id)
  assert.deepEqual(initial.map((r) => [r.exercise, r.weight_kg]), [['Squat', null]])
  await assert.rejects(pg.enroll(db, id), /Set a training max first for: Squat/)

  const squatId = (await ex.idFor(db, 'Squat'))!
  await ex.setTrainingMax(db, squatId, { weight_kg: 100 })
  const withTm = await pg.trainingMaxRequirements(db, id)
  assert.deepEqual(withTm.map((r) => [r.exercise, r.weight_kg]), [['Squat', 100]])

  await pg.enroll(db, id)
  await ex.setTrainingMax(db, squatId, { weight_kg: 110 })
  const next = await pg.nextWorkout(db)
  assert.equal(next?.exercises[0].target_weight_kg, 87.5)

  const rpeOnly = await pg.saveProgram(db, { name: 'RPE', weeks: [{ days: [{ prescriptions: [rpe] }] }] })
  assert.deepEqual(await pg.trainingMaxRequirements(db, rpeOnly), [])
  await pg.unenroll(db)
  assert.ok(await pg.enroll(db, rpeOnly))
})
