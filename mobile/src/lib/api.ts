/** Typed client for the Weightroom API. All weights are kg on the wire. */

export type Lift = 'squat' | 'bench' | 'deadlift'
export type Units = 'kg' | 'lb'
export type SetType = 'working' | 'amrap' | 'dropset'

export interface Profile {
  name: string | null
  units: Units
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
  notes?: string | null
  duration_sec?: number | null
  exercises: {
    name: string
    sets: { weight_kg: number; reps: number; rpe?: number | null; rir?: number | null; set_type?: SetType }[]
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
    throw new ApiError(detail, res.status)
  }
  return (await res.json()) as T
}

export function createApi(server: string, token: string | null) {
  const get = <T>(path: string) => call<T>(server, path, token)
  return {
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
