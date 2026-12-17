/** Single-row profile (backend `profile.py`, the parts the app needs). */
import { DEFAULT_LIFT_MAP } from '../domain/config'
import type { Lift, Units } from '../types'
import { LIFTS } from '../types'
import { nowIso, outbox, RepoError, type Sql } from './sql'

export type LiftMap = Record<Lift, string[]>

export type ProfileSex = 'm' | 'f' | 'other'

export interface LocalProfile {
  name: string | null
  sex: ProfileSex | null
  units: Units
  plate_step_kg: number
  dots_formula: 'm' | 'f'
  lift_map: LiftMap
  onboarded: boolean
}

interface Row {
  name: string | null
  sex: ProfileSex | null
  units: Units
  plate_step_kg: number
  dots_formula: 'm' | 'f'
  lift_map: string | null
  onboarded_at: string | null
}

export function defaultLiftMap(): LiftMap {
  const out: LiftMap = { squat: [], bench: [], deadlift: [] }
  for (const [name, lift] of Object.entries(DEFAULT_LIFT_MAP)) out[lift].push(name)
  return out
}

function parseLiftMap(raw: string | null): LiftMap {
  if (!raw) return defaultLiftMap()
  const stored = JSON.parse(raw) as Partial<LiftMap>
  return { squat: [...(stored.squat ?? [])], bench: [...(stored.bench ?? [])], deadlift: [...(stored.deadlift ?? [])] }
}

async function row(db: Sql): Promise<Row> {
  const r = await db.getFirstAsync<Row>('SELECT * FROM profile WHERE id = 1', [])
  if (!r) throw new Error('Profile row missing')
  return r
}

export async function getProfile(db: Sql): Promise<LocalProfile> {
  const r = await row(db)
  return {
    name: r.name,
    sex: r.sex ?? null,
    units: r.units,
    plate_step_kg: r.plate_step_kg || 2.5,
    dots_formula: r.dots_formula,
    lift_map: parseLiftMap(r.lift_map),
    onboarded: r.onboarded_at != null,
  }
}

export async function liftMap(db: Sql): Promise<LiftMap> {
  return parseLiftMap((await row(db)).lift_map)
}

/** Exercise name -> lift. */
export async function exerciseToLift(db: Sql): Promise<Record<string, Lift>> {
  const out: Record<string, Lift> = {}
  for (const [lift, names] of Object.entries(await liftMap(db)) as [Lift, string[]][]) {
    for (const n of names) out[n.trim()] = lift
  }
  return out
}

export async function plateStep(db: Sql): Promise<number> {
  return (await row(db)).plate_step_kg || 2.5
}

export interface ProfilePatch {
  name?: string | null
  sex?: ProfileSex | null
  units?: Units
  plate_step_kg?: number | null
  dots_formula?: 'm' | 'f'
  lift_map?: LiftMap
  complete?: boolean
}

/**
 * Partial update. A lift-map change re-tags sets and the exercise library (the server's
 * `normalize.rebuild()`): returns true in that case.
 */
export async function updateProfile(db: Sql, patch: ProfilePatch): Promise<boolean> {
  const fields: Record<string, string | number | null> = {}
  if ('name' in patch) fields.name = patch.name?.trim() || null
  if ('sex' in patch) {
    if (patch.sex != null && !['m', 'f', 'other'].includes(patch.sex)) throw new RepoError('Invalid gender', 422)
    fields.sex = patch.sex ?? null
  }
  if (patch.units) fields.units = patch.units
  if (patch.plate_step_kg != null) {
    if (!(patch.plate_step_kg > 0 && patch.plate_step_kg <= 50)) throw new Error('Plate step must be between 0 and 50 kg')
    fields.plate_step_kg = patch.plate_step_kg
  }
  if (patch.dots_formula) fields.dots_formula = patch.dots_formula
  // Same rule as the backend: M/F determines the DOTS formula; Other needs an explicit one.
  if (patch.sex === 'm' || patch.sex === 'f') fields.dots_formula = patch.sex
  else if (patch.sex === 'other' && !patch.dots_formula) throw new RepoError("Choose a DOTS formula (m or f) when sex is 'other'", 422)
  let liftChanged = false
  if (patch.lift_map) {
    const assigned = new Set<string>()
    for (const lift of LIFTS) for (const name of patch.lift_map[lift] ?? []) {
      const normalized = name.trim().toLowerCase()
      if (assigned.has(normalized)) throw new Error(`Exercise ${name} is assigned to multiple lifts`)
      assigned.add(normalized)
    }
    const clean = Object.fromEntries(
      LIFTS.map((l) => [l, [...new Set((patch.lift_map![l] ?? []).map((n) => n.trim()).filter(Boolean))].sort()]),
    )
    const json = JSON.stringify(clean)
    const current = await liftMap(db)
    liftChanged = json !== JSON.stringify(Object.fromEntries(LIFTS.map((l) => [l, [...current[l]].sort()])))
    fields.lift_map = json
  }
  if (patch.complete) {
    fields.onboarded_at = (await row(db)).onboarded_at ?? nowIso()
  }
  fields.updated_at = nowIso()
  const cols = Object.keys(fields)
  await db.runAsync(`UPDATE profile SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = 1`, cols.map((c) => fields[c]))
  await outbox(db, 'profile', '1', 'upsert')
  if (liftChanged) await applyLiftMap(db)
  return liftChanged
}

/** Re-apply the lift mapping to every set and library exercise. */
export async function applyLiftMap(db: Sql): Promise<void> {
  const mapping = await exerciseToLift(db)
  await db.runAsync('UPDATE sets SET lift = NULL', [])
  await db.runAsync('UPDATE exercises SET lift = NULL', [])
  for (const [name, lift] of Object.entries(mapping)) {
    // Exact match like the server (names are stored trimmed).
    await db.runAsync('UPDATE sets SET lift = ? WHERE exercise = ?', [lift, name])
    await db.runAsync('UPDATE exercises SET lift = ? WHERE name = ? COLLATE BINARY', [lift, name])
  }
}
