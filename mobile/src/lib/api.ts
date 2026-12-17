/** HTTP client for the Weightroom API. All weights are kg on the wire. */

import type {
  Id,
  ActualMax, BodyweightEntry, Enrollment, ExerciseName, IntensityWeek, LibraryExercise, Lift, LiftEstimate,
  LiftHistoryPoint, NextWorkout, PreviousPerformance, Profile, Program, ProgramInput, ProgramSummary, Prs,
  PrTimeline, RepCurvePoint, SessionDetail, SessionSummary, Streak, TotalPoint, TrainingMax, WeekVolume, WorkoutUpload,
} from './types'

export * from './types'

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

export const PLAINTEXT_HTTP_WARNING =
  'This connection is not encrypted (http://). Passwords and workout data are sent in plaintext. Only use it on a trusted network.'

export const PLAINTEXT_TLS_MESSAGE =
  'The server answered with plain HTTP on this address instead of HTTPS. Use http:// in the address for a trusted self-hosted server, or connect to the HTTPS port (usually 443, Caddy).'

export const CLEARTEXT_BLOCKED_MESSAGE =
  'This app build or network policy blocks plain HTTP. Use an https:// address, or connect to the server over HTTPS.'

export function normalizeServer(url: string): string {
  let u = url.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = `https://${u}`
  const parts = u.match(/^([a-z][a-z0-9+.-]*:\/\/)(.*)$/i)
  if (parts) u = `${parts[1]}${parts[2]!.replace(/\/+$/, '')}`
  return u
}

export function isInsecureServer(server: string): boolean {
  try {
    return new URL(normalizeServer(server)).protocol === 'http:'
  } catch {
    return false
  }
}

/** Validate and normalize a server address. Scheme-less addresses default to HTTPS. */
export function validateServer(url: string): string {
  const server = normalizeServer(url)
  let parsed: URL
  try {
    parsed = new URL(server)
  } catch {
    throw new ApiError('Enter a valid server address, for example https://weightroom.example.com', 400)
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
    throw new ApiError('Server address must be an http:// or https:// URL, for example https://weightroom.example.com', 400)
  }
  return server
}

async function call<T>(server: string, path: string, token: string | null, init: RequestInit = {}): Promise<T> {
  const base = validateServer(server)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let res: Response
  try {
    res = await fetch(`${base}${path}`, {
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
    const message = String(e)
    if (/UnknownServiceException|CLEARTEXT communication|cleartext traffic.*not permitted/i.test(message)) {
      throw new ApiError(CLEARTEXT_BLOCKED_MESSAGE, 400)
    }
    if (/unable to parse TLS packet header|first record does not look like a TLS handshake|wrong version number|SSL_ERROR.*plaintext/i.test(message)) {
      throw new ApiError(PLAINTEXT_TLS_MESSAGE, 400)
    }
    // Network failure or timeout: status 0, always retryable.
    throw new ApiError(controller.signal.aborted ? 'Request timed out' : `Network error: ${message}`, 0)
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
    setTrainingMax: (exerciseId: Id | number, body: { weight_kg?: number; from_estimate?: boolean; pct?: number }) =>
      send<TrainingMax>('PUT', `/api/training-maxes/${exerciseId}`, body),
    deleteTrainingMax: (exerciseId: Id | number) => send<{ ok: boolean }>('DELETE', `/api/training-maxes/${exerciseId}`),
    programs: () => get<ProgramSummary[]>('/api/programs'),
    program: (id: Id | number) => get<Program>(`/api/programs/${id}`),
    createProgram: (body: ProgramInput) => send<Program>('POST', '/api/programs', body),
    updateProgram: (id: Id | number, body: ProgramInput) => send<Program>('PUT', `/api/programs/${id}`, body),
    deleteProgram: (id: Id | number) => send<{ ok: boolean }>('DELETE', `/api/programs/${id}`),
    importProgram: (json: unknown) => send<Program>('POST', '/api/programs/import', json),
    exportProgram: (id: Id | number) => get<ProgramInput & { format: string }>(`/api/programs/${id}/export`),
    enroll: (id: Id | number, week = 1, day = 1) => send<Enrollment>('POST', `/api/programs/${id}/enroll`, { week, day }),
    unenroll: () => send<{ ok: boolean }>('DELETE', '/api/enrollments/active'),
    nextWorkout: (dayId?: Id | number) => get<NextWorkout | null>(`/api/workouts/next${dayId != null ? `?day_id=${dayId}` : ''}`),
    moveEnrollment: (week: number, day: number) => send<Enrollment>('PUT', '/api/enrollments/active', { week, day }),
    streak: (weeks = 12) => get<Streak>(`/api/streak?weeks=${weeks}`),
    prs: () => get<Prs>('/api/prs'),
    estimate: (lift: Lift) => get<LiftEstimate>(`/api/lifts/${lift}/estimate`),
    liftHistory: (lift: Lift) => get<LiftHistoryPoint[]>(`/api/lifts/${lift}/history`),
    actualMaxes: (lift: Lift) => get<ActualMax[]>(`/api/lifts/${lift}/actual-maxes`),
    repCurve: (lift: Lift) => get<RepCurvePoint[]>(`/api/lifts/${lift}/rep-curve`),
    weekly: (weeks: number) => get<WeekVolume[]>(`/api/volume/weekly?weeks=${weeks}`),
    intensity: (weeks: number, lift?: Lift) => get<IntensityWeek[]>(`/api/intensity?weeks=${weeks}${lift ? `&lift=${lift}` : ''}`),
    prTimeline: () => get<PrTimeline>('/api/prs/timeline'),
    total: () => get<TotalPoint[]>('/api/total'),
    bodyweight: () => get<BodyweightEntry[]>('/api/bodyweight'),
    addBodyweight: (date: string, kg: number) => send<BodyweightEntry[]>('POST', '/api/bodyweight', { date, kg }),
    deleteBodyweight: (date: string) => send<BodyweightEntry[]>('DELETE', `/api/bodyweight/${date}`),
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
