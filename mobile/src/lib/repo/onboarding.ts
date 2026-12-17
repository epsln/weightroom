/** First-launch onboarding: profile details, bodyweight and starting training maxes in one commit. */
import { todayLocal } from '../domain/dates'
import { toKg } from '../format'
import type { Units } from '../types'
import { idFor, seed, setTrainingMax } from './exercises'
import { getProfile, updateProfile, type ProfilePatch, type ProfileSex } from './profile'
import { RepoError, type Sql } from './sql'
import { setBodyweight } from './stats'

/** Default library exercises used for the three onboarding training-max fields. */
export const ONBOARDING_EXERCISES = {
  squat: 'Squat',
  bench: 'Bench Press',
  deadlift: 'Deadlift',
} as const

export interface OnboardingTrainingMaxes {
  squat?: number | null
  bench?: number | null
  deadlift?: number | null
}

export interface OnboardingInput {
  name?: string | null
  sex?: ProfileSex | null
  dots_formula?: 'm' | 'f'
  units?: Units
  /** In the selected units. */
  bodyweight?: number | null
  /** In the selected units. */
  trainingMaxes?: OnboardingTrainingMaxes
}

const kg = (v: number, units: Units) => Math.round(toKg(v, units) * 100) / 100

function positive(v: number | null | undefined, label: string, maxKg?: number): number | null {
  if (v == null) return null
  if (!Number.isFinite(v) || v <= 0) throw new RepoError(`${label} must be a positive number`, 422)
  if (maxKg != null && v > maxKg) throw new RepoError(`${label} is too heavy`, 422)
  return v
}

/** Complete onboarding atomically; a second call after completion is a no-op. */
export async function completeOnboarding(db: Sql, input: OnboardingInput = {}): Promise<void> {
  if ((await getProfile(db)).onboarded) return
  const units: Units = input.units === 'lb' ? 'lb' : 'kg'
  if (input.sex === 'other' && !input.dots_formula) throw new RepoError("Choose a DOTS formula (m or f) when sex is 'other'", 422)

  const bodyweightRaw = positive(input.bodyweight, 'Bodyweight')
  const bodyweightKg = bodyweightRaw == null ? null : kg(bodyweightRaw, units)
  if (bodyweightKg != null && !(bodyweightKg > 0 && bodyweightKg < 500)) throw new RepoError('Bodyweight looks wrong', 422)

  const tms: [keyof typeof ONBOARDING_EXERCISES, number | null][] = []
  for (const key of Object.keys(ONBOARDING_EXERCISES) as (keyof typeof ONBOARDING_EXERCISES)[]) {
    const raw = positive(input.trainingMaxes?.[key], `${ONBOARDING_EXERCISES[key]} training max`)
    if (raw != null) {
      const value = kg(raw, units)
      if (value > 1000) throw new RepoError(`${ONBOARDING_EXERCISES[key]} training max is too heavy`, 422)
      tms.push([key, value])
    }
  }

  const patch: ProfilePatch = { complete: true }
  if (input.name !== undefined) patch.name = input.name
  if (input.sex !== undefined) patch.sex = input.sex
  if (input.dots_formula !== undefined) patch.dots_formula = input.dots_formula
  if (input.units !== undefined) {
    patch.units = units
    patch.plate_step_kg = units === 'lb' ? 2.26796 : 2.5
  }

  await updateProfile(db, patch)
  await seed(db, { outbox: false })
  for (const [key, value] of tms) {
    const id = await idFor(db, ONBOARDING_EXERCISES[key], true)
    if (id != null) await setTrainingMax(db, id, { weight_kg: value })
  }
  if (bodyweightKg != null) await setBodyweight(db, todayLocal(), bodyweightKg)
}
