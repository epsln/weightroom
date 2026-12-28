/** Domain types shared by the local database, the domain logic and the HTTP client. All weights are kg. */

/** Record id. Local records use uuids; the server's integer ids are mapped during sync. */
export type Id = string

export type Lift = 'squat' | 'bench' | 'deadlift'
export type Units = 'kg' | 'lb'
export type SetType = 'working' | 'amrap' | 'dropset'

export interface Profile {
  name: string | null
  units: Units
  plate_step_kg: number
  dots_formula?: 'm' | 'f'
  /** Lift -> exercise names counted as that lift. */
  lift_map?: Record<Lift, string[]>
}

export type ProgressionType = 'rpe' | 'rir' | 'pct_1rm' | 'linear' | 'double' | 'staged'

export interface StageDef {
  sets: number
  reps: number
  amrap?: boolean
}

/** Automatic stage/rep-scheme progression (e.g. GZCLP 5x3 -> 6x2 -> 10x1). */
export interface StagedRule {
  stages: StageDef[]
  increment_kg: number
  start_pct_1rm?: number | null
  start_weight_kg?: number | null
  reset?: 'restart' | 'add'
  reset_add_kg?: number | null
  amrap_target_reps?: number | null
  fail_deload_pct?: number | null
}

export interface StageChange {
  exercise: string
  from_stage: number
  to_stage: number
  from_kg: number
  to_kg: number
  outcome: 'progress' | 'stage' | 'reset' | 'deload'
  message: string
}

export interface LibraryExercise {
  id: Id
  name: string
  lift: Lift | null
  equipment: string | null
  notes: string | null
  training_max_kg: number | null
  sets: number
}

export interface TrainingMax {
  exercise_id: Id
  exercise: string
  lift: Lift | null
  weight_kg: number
  updated_at: string
  estimated_1rm_kg: number | null
}

/** Load for one set of a set-by-set prescription. */
export type SetLoad = 'pct_1rm' | 'rpe' | 'rir'

export interface PrescriptionSet {
  rep_min: number
  rep_max?: number | null
  set_type: SetType
  progression_type: SetLoad
  target_rpe?: number | null
  target_rir?: number | null
  target_pct_1rm?: number | null
}

export type DoubleTrigger = 'all' | 'first' | 'total'

/** Reps on the first AMRAP set -> kg added. 'tm' moves the training max on upload,
 *  'load' sets the next working load (straight sets, linear). */
export interface AmrapRule {
  mode: 'tm' | 'load'
  tiers: { min_reps: number; increment_kg: number }[]
}

/** Prescription as sent to the server: `exercise` (name) or `exercise_id`.
 *  Straight sets use sets_count/rep_min/...; `sets` lists each set instead. */
export interface PrescriptionInput {
  exercise_id?: Id
  exercise?: string
  sets?: PrescriptionSet[] | null
  sets_count?: number
  rep_min?: number
  rep_max?: number | null
  set_type?: SetType
  progression_type?: ProgressionType
  target_rpe?: number | null
  target_rir?: number | null
  target_pct_1rm?: number | null
  increment_kg?: number | null
  double_trigger?: DoubleTrigger | null
  amrap_rule?: AmrapRule | null
  staged_rule?: StagedRule | null
  rest_sec?: number | null
  notes?: string | null
}

export interface ProgramInput {
  name: string
  description?: string | null
  repeat?: boolean | null
  weeks: { days: { title?: string | null; prescriptions: PrescriptionInput[] }[] }[]
}

export interface Prescription extends Required<Omit<PrescriptionInput, 'exercise' | 'sets'>> {
  id: Id
  exercise: string
  lift: Lift | null
  sets: PrescriptionSet[] | null
}

export interface ResolvedSet {
  set_type: SetType
  progression_type: ProgressionType
  target_rpe: number | null
  target_rir: number | null
  target_pct_1rm: number | null
  target_reps: string
  target_weight_kg: number | null
}

export interface Enrollment {
  id: Id
  program_id: Id
  started_at: string
  current_week: number
  current_day: number
  active: number
  /** Program days logged at least once in this enrollment (days can be done in any order). */
  completed_day_ids?: Id[]
}

export interface ProgramSummary {
  id: Id
  name: string
  description: string | null
  weeks_count: number
  days_per_week: number
  repeat: number
  updated_at: string
  enrollment: Enrollment | null
}

export interface Program extends ProgramSummary {
  weeks: { week_num: number; days: { id: Id; week_num: number; day_num: number; title: string | null; prescriptions: Prescription[] }[] }[]
}

export interface NextExercise extends Omit<Prescription, 'sets'> {
  sets: ResolvedSet[]
  target_reps: string
  target_weight_kg: number | null
  last_weight_kg: number | null
  last_date: string | null
  e1rm_kg: number | null
  training_max_kg: number | null
  reason: string | null
  stage_index?: number | null
  stage_count?: number | null
}

export interface NextWorkout {
  enrollment_id: Id
  program_id: Id
  program: string
  weeks_count: number
  program_day_id: Id
  week_num: number
  day_num: number
  /** The enrollment's current day (may differ when another day was picked). */
  current_week?: number
  current_day?: number
  /** This day was already logged in the enrollment. */
  completed?: boolean
  title: string
  plate_step_kg: number
  exercises: NextExercise[]
}

export interface ExerciseName {
  exercise: string
  lift: Lift | null
  sets: number
  last_date: string
}

export interface SessionSummary {
  id: string
  date: string
  finished_at: string
  title: string | null
  program: string | null
  source: 'boostcamp' | 'companion'
  volume_kg: number
  sets: number
  reps: number
  exercises: string[]
}

export interface SessionSet {
  set_idx: number
  weight_kg: number
  reps: number
  volume_kg: number
  e1rm_kg: number | null
  rpe: number | null
  rir: number | null
  set_type: SetType
  notes: string | null
  target_reps?: string | null
  target_weight_kg?: number | null
}

export interface SessionDetail extends Omit<SessionSummary, 'exercises'> {
  duration_sec: number | null
  notes: string | null
  exercises: {
    exercise: string
    lift: Lift | null
    volume_kg: number
    best_e1rm_kg: number | null
    sets: SessionSet[]
  }[]
}

export interface PreviousPerformance {
  session_id: string
  date: string
  title: string | null
  source: string
  sets: { weight_kg: number; reps: number; rpe: number | null; rir: number | null; set_type: SetType; e1rm_kg: number | null }[]
}

export interface WorkoutUpload {
  finished_at: string
  title?: string | null
  program?: string | null
  enrollment_id?: Id | null
  program_day_id?: Id | null
  notes?: string | null
  duration_sec?: number | null
  exercises: {
    name: string
    sets: {
      weight_kg: number
      reps: number
      rpe?: number | null
      rir?: number | null
      set_type?: SetType
      target_reps?: string | null
      target_weight_kg?: number | null
    }[]
  }[]
}

// --- statistics (same endpoints as the dashboard) --------------------------------------

export const LIFTS: Lift[] = ['squat', 'bench', 'deadlift']
export const LIFT_LABEL: Record<Lift, string> = { squat: 'Squat', bench: 'Bench', deadlift: 'Deadlift' }

export interface SetRef {
  session_id: string
  date: string
  title: string | null
  exercise: string
  weight_kg: number
  reps: number
  volume_kg: number
  e1rm_kg: number | null
}

export interface LiftPrs {
  heaviest: SetRef | null
  best_e1rm: SetRef | null
  best_set_volume: SetRef | null
  best_session_volume: { session_id: string; date: string; volume_kg: number; sets: number; reps: number } | null
  rep_maxes: Record<string, SetRef | null>
  estimated_1rm: { date: string; e1rm_kg: number } | null
  days_since_pr: number | null
}
export type Prs = Record<Lift, LiftPrs>

export interface LiftEstimate {
  current: { date: string; e1rm_kg: number } | null
  series: { date: string; e1rm_kg: number }[]
}
export interface LiftHistoryPoint {
  session_id: string
  date: string
  best_e1rm_kg: number | null
  top_set: { weight_kg: number; reps: number; exercise: string } | null
}
export interface ActualMax extends SetRef {
  is_pr: boolean
  running_best_kg: number
}
export interface RepCurvePoint {
  reps: number
  all: number | null
  d90: number | null
  d30: number | null
}
export const ZONES = ['<70', '70-80', '80-90', '90+'] as const
export type Zone = (typeof ZONES)[number]
export type IntensityWeek = { week_start: string } & Record<Zone, number>
export interface PrEvent extends SetRef {
  lift: Lift
  kind: string
  value: number
  previous: number | null
}
export interface PrTimeline {
  events: PrEvent[]
  days_since: Record<Lift, number | null>
}
type LiftTotals = Record<Lift, number | null> & { total: number | null }
export interface TotalPoint {
  date: string
  estimated: LiftTotals
  actual: LiftTotals
  bodyweight_kg: number | null
  dots_estimated: number | null
  dots_actual: number | null
}
export interface WeekVolume {
  week_start: string
  sessions: number
  squat: number
  bench: number
  deadlift: number
  other: number
  total: number
}
export interface BodyweightEntry {
  date: string
  kg: number
}
export interface Streak {
  /** Consecutive weeks with at least one session (this week counts once it has one). */
  current: number
  best: number
  this_week_sessions: number
  this_week_done: boolean
  weeks: { week_start: string; active: boolean }[]
}
