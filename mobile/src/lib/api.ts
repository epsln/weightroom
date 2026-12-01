/** Typed client for the Weightroom API. All weights are kg on the wire. */

export type Lift = 'squat' | 'bench' | 'deadlift'
export type Units = 'kg' | 'lb'
export type SetType = 'working' | 'amrap' | 'dropset'

export interface Profile {
  name: string | null
  units: Units
  plate_step_kg: number
}

export type ProgressionType = 'rpe' | 'rir' | 'pct_1rm' | 'linear' | 'double'

export interface LibraryExercise {
  id: number
  name: string
  lift: Lift | null
  equipment: string | null
  notes: string | null
  training_max_kg: number | null
  sets: number
}

export interface TrainingMax {
  exercise_id: number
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
  exercise_id?: number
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
  rest_sec?: number | null
  notes?: string | null
}

export interface ProgramInput {
  name: string
  description?: string | null
  weeks: { days: { title?: string | null; prescriptions: PrescriptionInput[] }[] }[]
}

export interface Prescription extends Required<Omit<PrescriptionInput, 'exercise' | 'sets'>> {
  id: number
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
  id: number
  program_id: number
  started_at: string
  current_week: number
  current_day: number
  active: number
}

export interface ProgramSummary {
  id: number
  name: string
  description: string | null
  weeks_count: number
  days_per_week: number
  updated_at: string
  enrollment: Enrollment | null
}

export interface Program extends ProgramSummary {
  weeks: { week_num: number; days: { id: number; week_num: number; day_num: number; title: string | null; prescriptions: Prescription[] }[] }[]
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
}

export interface NextWorkout {
  enrollment_id: number
  program_id: number
  program: string
  weeks_count: number
  program_day_id: number
  week_num: number
  day_num: number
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
  enrollment_id?: number | null
  program_day_id?: number | null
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

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
  /** Not worth retrying: the server understood and rejected the request. */
  get permanent() {
    return this.status >= 400 && this.status < 500 && this.status !== 401 && this.status !== 408 && this.status !== 429
  }
}

const TIMEOUT_MS = 15000

export function normalizeServer(url: string): string {
  let u = url.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`
  return u
}

async function call<T>(server: string, path: string, token: string | null, init: RequestInit = {}): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(`${server}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    })
  } catch (e) {
    // Network failure or timeout: status 0, always retryable.
    throw new ApiError(controller.signal.aborted ? 'Request timed out' : `Network error: ${String(e)}`, 0)
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) {
    let detail = `${res.status}`
    try {
      const body = await res.json()
      if (body?.detail) detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail)
    } catch {
      /* not json */
    }
    // The server's catch-all for unknown API routes: an older server without this feature.
    if (res.status === 404 && detail === 'Not found') {
      detail = 'The server does not support this yet. Update and restart the Weightroom server.'
    }
    throw new ApiError(detail, res.status)
  }
  return (await res.json()) as T
}

export function createApi(server: string, token: string | null) {
  const get = <T>(path: string) => call<T>(server, path, token)
  const send = <T>(method: string, path: string, body?: unknown) =>
    call<T>(server, path, token, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return {
    updateProfile: (fields: Partial<Pick<Profile, 'units' | 'plate_step_kg'>>) => send<Profile>('PUT', '/api/profile', fields),
    library: () => get<LibraryExercise[]>('/api/exercises/library'),
    trainingMaxes: () => get<TrainingMax[]>('/api/training-maxes'),
    setTrainingMax: (exerciseId: number, body: { weight_kg?: number; from_estimate?: boolean; pct?: number }) =>
      send<TrainingMax>('PUT', `/api/training-maxes/${exerciseId}`, body),
    deleteTrainingMax: (exerciseId: number) => send<{ ok: boolean }>('DELETE', `/api/training-maxes/${exerciseId}`),
    programs: () => get<ProgramSummary[]>('/api/programs'),
    program: (id: number) => get<Program>(`/api/programs/${id}`),
    createProgram: (body: ProgramInput) => send<Program>('POST', '/api/programs', body),
    updateProgram: (id: number, body: ProgramInput) => send<Program>('PUT', `/api/programs/${id}`, body),
    deleteProgram: (id: number) => send<{ ok: boolean }>('DELETE', `/api/programs/${id}`),
    importProgram: (json: unknown) => send<Program>('POST', '/api/programs/import', json),
    exportProgram: (id: number) => get<ProgramInput & { format: string }>(`/api/programs/${id}/export`),
    enroll: (id: number, week = 1, day = 1) => send<Enrollment>('POST', `/api/programs/${id}/enroll`, { week, day }),
    unenroll: () => send<{ ok: boolean }>('DELETE', '/api/enrollments/active'),
    nextWorkout: () => get<NextWorkout | null>('/api/workouts/next'),
    profile: () => get<Profile>('/api/profile'),
    exercises: () => get<ExerciseName[]>('/api/exercises'),
    sessions: (limit = 30, offset = 0) =>
      get<{ total: number; items: SessionSummary[] }>(`/api/sessions?limit=${limit}&offset=${offset}`),
    session: (id: string) => get<SessionDetail>(`/api/sessions/${encodeURIComponent(id)}`),
    previous: (exercise: string, exclude?: string) =>
      get<PreviousPerformance | null>(
        `/api/workouts/previous?exercise=${encodeURIComponent(exercise)}${exclude ? `&exclude=${encodeURIComponent(exclude)}` : ''}`,
      ),
    putWorkout: (id: string, body: WorkoutUpload) =>
      call<SessionDetail>(server, `/api/workouts/${encodeURIComponent(id)}`, token, {
        method: 'PUT',
        body: JSON.stringify(body),
      }),
    deleteWorkout: (id: string) =>
      call<{ ok: boolean }>(server, `/api/workouts/${encodeURIComponent(id)}`, token, { method: 'DELETE' }),
    logout: () => call<{ ok: boolean }>(server, '/api/auth/logout', token, { method: 'POST' }),
  }
}

export type Api = ReturnType<typeof createApi>

export async function login(server: string, password: string, deviceName: string) {
  const status = await call<{ required: boolean }>(server, '/api/auth/status', null).catch((e) => {
    if (e instanceof ApiError && e.status === 404) {
      throw new ApiError('This Weightroom server is too old for the app. Update it to a version with mobile support.', 404)
    }
    throw e
  })
  if (!status.required) {
    // Server without WEIGHTROOM_PASSWORD: no token needed.
    return { token: null as string | null }
  }
  const r = await call<{ token: string }>(server, '/api/auth/login', null, {
    method: 'POST',
    body: JSON.stringify({ password, device_name: deviceName, cookie: false }),
  })
  return { token: r.token as string | null }
}
