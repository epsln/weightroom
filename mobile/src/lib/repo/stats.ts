/** Read-side statistics, ported from `backend/app/stats.py`. Same SQL, same results. */
import { INTENSITY_ZONES, pyRound, REP_CURVE_MAX, REP_MAX_TABLE } from '../domain/config'
import { fromIsoCalendar, isoCalendar, mondayOf, todayLocal } from '../domain/dates'
import { addDays, daysBetween, dots, estimate1rm, estimateSeries, type SetObs } from '../domain/estimate'
import type {
  ActualMax,
  BodyweightEntry,
  ExerciseName,
  IntensityWeek,
  Lift,
  LiftEstimate,
  LiftHistoryPoint,
  LiftPrs,
  PrEvent,
  PrTimeline,
  Prs,
  RepCurvePoint,
  SessionDetail,
  SessionSummary,
  SetRef,
  Streak,
  TotalPoint,
  WeekVolume,
} from '../types'
import { LIFTS } from '../types'
import { nowIso, outbox, scalar, type Param, type Sql } from './sql'

const SET_COLS = `s.session_id, ss.date, ss.title, s.exercise, s.weight_kg, s.reps,
               s.volume_kg, s.e1rm_kg`

type SetRow = SetRef

const setRow = (r: SetRow | null): SetRef | null =>
  r && {
    session_id: r.session_id,
    date: r.date,
    title: r.title,
    exercise: r.exercise,
    weight_kg: r.weight_kg,
    reps: r.reps,
    volume_kg: r.volume_kg,
    e1rm_kg: r.e1rm_kg,
  }

async function bestSet(db: Sql, lift: Lift, order: string, where = '', params: Param[] = []) {
  // Ties go to the earliest date: that's when the PR was first set.
  const row = await db.getFirstAsync<SetRow>(
    `SELECT ${SET_COLS} FROM sets s JOIN sessions ss ON ss.id = s.session_id
     WHERE s.lift = ? ${where}
     ORDER BY ${order}, ss.date ASC, ss.finished_at ASC LIMIT 1`,
    [lift, ...params],
  )
  return setRow(row)
}

export async function prs(db: Sql, today = todayLocal()): Promise<Prs> {
  const daysSince = (await prTimeline(db, today)).days_since
  const out = {} as Prs
  for (const lift of LIFTS) {
    const est = (await liftEstimate(db, lift)).current
    const sessionRow = await db.getFirstAsync<NonNullable<LiftPrs['best_session_volume']>>(
      `SELECT s.session_id, ss.date, ss.title, SUM(s.volume_kg) AS volume_kg,
              COUNT(*) AS sets, SUM(s.reps) AS reps
       FROM sets s JOIN sessions ss ON ss.id = s.session_id
       WHERE s.lift = ? GROUP BY s.session_id
       ORDER BY volume_kg DESC, ss.date ASC LIMIT 1`,
      [lift],
    )
    const repMaxes: Record<string, SetRef | null> = {}
    for (const n of REP_MAX_TABLE) {
      repMaxes[String(n)] = await bestSet(db, lift, 's.weight_kg DESC, s.reps DESC', 'AND s.reps >= ?', [n])
    }
    out[lift] = {
      heaviest: await bestSet(db, lift, 's.weight_kg DESC, s.reps DESC'),
      best_e1rm: await bestSet(db, lift, 's.e1rm_kg DESC', 'AND s.e1rm_kg IS NOT NULL'),
      best_set_volume: await bestSet(db, lift, 's.volume_kg DESC'),
      best_session_volume: sessionRow ? { ...sessionRow } : null,
      estimated_1rm: est,
      days_since_pr: daysSince[lift],
      rep_maxes: repMaxes,
    }
  }
  return out
}

const SESSION_SUMMARY = `
    SELECT ss.id, ss.date, ss.finished_at, ss.title, ss.program, ss.iso_year, ss.iso_week,
           ss.source, ss.duration_sec, ss.notes,
           COALESCE(SUM(s.volume_kg), 0) AS volume_kg,
           COUNT(s.id) AS sets,
           COALESCE(SUM(s.reps), 0) AS reps
    FROM sessions ss LEFT JOIN sets s ON s.session_id = ss.id
`

async function exercisesFor(db: Sql, ids: string[]): Promise<Record<string, string[]>> {
  if (!ids.length) return {}
  const rows = await db.getAllAsync<{ session_id: string; exercise: string }>(
    `SELECT session_id, exercise, MIN(exercise_idx) AS idx FROM sets
     WHERE session_id IN (${ids.map(() => '?').join(',')}) GROUP BY session_id, exercise
     ORDER BY session_id, idx`,
    ids,
  )
  const out: Record<string, string[]> = {}
  for (const r of rows) (out[r.session_id] ??= []).push(r.exercise)
  return out
}

export async function listSessions(db: Sql, limit = 50, offset = 0) {
  const total = (await scalar<number>(db, 'SELECT COUNT(*) FROM sessions')) ?? 0
  const rows = await db.getAllAsync<Omit<SessionSummary, 'exercises'>>(
    SESSION_SUMMARY + ' GROUP BY ss.id ORDER BY ss.date DESC, ss.finished_at DESC LIMIT ? OFFSET ?',
    [limit, offset],
  )
  const ex = await exercisesFor(
    db,
    rows.map((r) => r.id),
  )
  const items: SessionSummary[] = rows.map((r) => ({ ...r, exercises: ex[r.id] ?? [] }))
  return { total, limit, offset, items }
}

export async function sessionDetail(db: Sql, id: string): Promise<SessionDetail | null> {
  const row = await db.getFirstAsync<Omit<SessionDetail, 'exercises'>>(SESSION_SUMMARY + ' WHERE ss.id = ? GROUP BY ss.id', [id])
  if (!row) return null
  const sets = await db.getAllAsync<Record<string, never>>(
    'SELECT * FROM sets WHERE session_id = ? ORDER BY exercise_idx, set_idx',
    [id],
  )
  const groups = new Map<number, SessionDetail['exercises'][number]>()
  for (const s of sets as unknown as (SessionDetail['exercises'][number]['sets'][number] & {
    exercise_idx: number
    exercise: string
    lift: Lift | null
    target_reps: string | null
    target_weight_kg: number | null
  })[]) {
    let g = groups.get(s.exercise_idx)
    if (!g) {
      g = { exercise: s.exercise, lift: s.lift, volume_kg: 0, best_e1rm_kg: null, sets: [] }
      groups.set(s.exercise_idx, g)
    }
    g.sets.push({
      set_idx: s.set_idx,
      weight_kg: s.weight_kg,
      reps: s.reps,
      volume_kg: s.volume_kg,
      e1rm_kg: s.e1rm_kg,
      rpe: s.rpe,
      rir: s.rir,
      set_type: s.set_type,
      notes: s.notes,
      target_reps: s.target_reps,
      target_weight_kg: s.target_weight_kg,
    })
    g.volume_kg = pyRound(g.volume_kg + s.volume_kg, 2)
    if (s.e1rm_kg != null && (g.best_e1rm_kg == null || s.e1rm_kg > g.best_e1rm_kg)) g.best_e1rm_kg = s.e1rm_kg
  }
  return { ...row, exercises: [...groups.values()] }
}

function recentMondays(today: string, weeks: number): string[] {
  const thisMonday = mondayOf(today)
  return Array.from({ length: weeks }, (_, i) => addDays(thisMonday, -7 * (weeks - 1 - i)))
}

export async function weeklyVolume(db: Sql, weeks = 12, today = todayLocal()): Promise<WeekVolume[]> {
  const rows = await db.getAllAsync<{ iso_year: number; iso_week: number; bucket: string; volume_kg: number }>(
    `SELECT ss.iso_year, ss.iso_week, COALESCE(s.lift, 'other') AS bucket,
            SUM(s.volume_kg) AS volume_kg
     FROM sets s JOIN sessions ss ON ss.id = s.session_id
     GROUP BY ss.iso_year, ss.iso_week, bucket`,
    [],
  )
  const byWeek = new Map<string, Record<string, number>>()
  for (const r of rows) {
    const k = `${r.iso_year}-${r.iso_week}`
    byWeek.set(k, { ...byWeek.get(k), [r.bucket]: r.volume_kg })
  }
  const counts = new Map<string, number>()
  for (const r of await db.getAllAsync<{ y: number; w: number; n: number }>(
    'SELECT iso_year AS y, iso_week AS w, COUNT(*) AS n FROM sessions GROUP BY 1, 2',
    [],
  )) {
    counts.set(`${r.y}-${r.w}`, r.n)
  }
  return recentMondays(today, weeks).map((monday) => {
    const iso = isoCalendar(monday)
    const key = `${iso.year}-${iso.week}`
    const buckets = byWeek.get(key) ?? {}
    return {
      iso_year: iso.year,
      iso_week: iso.week,
      week_start: monday,
      sessions: counts.get(key) ?? 0,
      squat: pyRound(buckets.squat ?? 0, 2),
      bench: pyRound(buckets.bench ?? 0, 2),
      deadlift: pyRound(buckets.deadlift ?? 0, 2),
      other: pyRound(buckets.other ?? 0, 2),
      total: pyRound(
        Object.values(buckets).reduce((a, b) => a + b, 0),
        2,
      ),
    }
  })
}

/** Consecutive ISO weeks with at least one session; the current week doesn't break it. */
export async function weekStreak(db: Sql, today = todayLocal(), weeks = 12): Promise<Streak> {
  const thisMonday = mondayOf(today)
  const active = new Set<string>()
  for (const r of await db.getAllAsync<{ y: number; w: number }>(
    'SELECT DISTINCT iso_year AS y, iso_week AS w FROM sessions',
    [],
  )) {
    active.add(fromIsoCalendar(r.y, r.w))
  }
  const runFrom = (monday: string) => {
    let n = 0
    while (active.has(monday)) {
      n++
      monday = addDays(monday, -7)
    }
    return n
  }
  const thisWeek = active.has(thisMonday)
  const current = runFrom(thisWeek ? thisMonday : addDays(thisMonday, -7))
  let best = 0
  let run = 0
  let prev: string | null = null
  for (const m of [...active].sort()) {
    run = prev != null && daysBetween(prev, m) === 7 ? run + 1 : 1
    best = Math.max(best, run)
    prev = m
  }
  const iso = isoCalendar(today)
  const thisWeekSessions =
    (await scalar<number>(db, 'SELECT COUNT(*) FROM sessions WHERE iso_year = ? AND iso_week = ?', [iso.year, iso.week])) ?? 0
  return {
    current,
    best,
    this_week_sessions: thisWeekSessions,
    this_week_done: thisWeek,
    weeks: recentMondays(today, weeks).map((m) => ({ week_start: m, active: active.has(m) })),
  }
}

async function liftSets(db: Sql, lift: Lift): Promise<SetRow[]> {
  return db.getAllAsync<SetRow>(
    `SELECT ${SET_COLS} FROM sets s JOIN sessions ss ON ss.id = s.session_id
     WHERE s.lift = ? ORDER BY ss.date, ss.finished_at, s.exercise_idx, s.set_idx`,
    [lift],
  )
}

type HistoryPoint = LiftHistoryPoint & { title: string | null; volume_kg: number; sets: number }

const obsOf = (rows: SetRow[]): SetObs[] => rows.map((r) => ({ date: r.date, weight_kg: r.weight_kg, reps: r.reps }))

/** Python tuple comparison (a0, a1) > (b0, b1). */
const gtPair = (a0: number, a1: number, b0: number, b1: number) => a0 > b0 || (a0 === b0 && a1 > b1)

export async function liftHistory(db: Sql, lift: Lift): Promise<HistoryPoint[]> {
  const sessions = new Map<string, HistoryPoint>()
  for (const r of await liftSets(db, lift)) {
    let h = sessions.get(r.session_id)
    if (!h) {
      h = { session_id: r.session_id, date: r.date, title: r.title, best_e1rm_kg: null, top_set: null, volume_kg: 0, sets: 0 }
      sessions.set(r.session_id, h)
    }
    h.volume_kg = pyRound(h.volume_kg + r.volume_kg, 2)
    h.sets += 1
    if (r.e1rm_kg != null && (h.best_e1rm_kg == null || r.e1rm_kg > h.best_e1rm_kg)) h.best_e1rm_kg = r.e1rm_kg
    const top = h.top_set
    if (top == null || gtPair(r.weight_kg, r.reps, top.weight_kg, top.reps)) {
      h.top_set = { weight_kg: r.weight_kg, reps: r.reps, exercise: r.exercise }
    }
  }
  return [...sessions.values()]
}

export async function liftEstimate(db: Sql, lift: Lift): Promise<LiftEstimate> {
  const series = estimateSeries(obsOf(await liftSets(db, lift)))
  return { current: series.length ? series[series.length - 1] : null, series }
}

/** Heaviest set (any reps) of each session, with a running best and PR flag. */
export async function actualMaxes(db: Sql, lift: Lift): Promise<ActualMax[]> {
  const top = new Map<string, SetRow>()
  for (const r of await liftSets(db, lift)) {
    const cur = top.get(r.session_id)
    if (!cur || gtPair(r.weight_kg, r.reps, cur.weight_kg, cur.reps)) top.set(r.session_id, r)
  }
  const out: ActualMax[] = []
  let best = 0
  for (const r of top.values()) {
    const isPr = r.weight_kg > best
    best = Math.max(best, r.weight_kg)
    out.push({ ...setRow(r)!, is_pr: isPr, running_best_kg: best })
  }
  return out
}

/** Best weight for >= N reps over all time, last 90 and last 30 days. */
export async function repMaxCurve(db: Sql, lift: Lift, today = todayLocal()): Promise<RepCurvePoint[]> {
  const rows = await liftSets(db, lift)
  const windows: [keyof Omit<RepCurvePoint, 'reps'>, string | null][] = [
    ['all', null],
    ['d90', addDays(today, -90)],
    ['d30', addDays(today, -30)],
  ]
  const out: RepCurvePoint[] = []
  for (let n = 1; n <= REP_CURVE_MAX; n++) {
    const point = { reps: n } as RepCurvePoint
    for (const [key, since] of windows) {
      const cands = rows.filter((r) => r.reps >= n && (since == null || r.date > since)).map((r) => r.weight_kg)
      point[key] = cands.length ? Math.max(...cands) : null
    }
    out.push(point)
  }
  return out
}

function zone(frac: number): string {
  let label = INTENSITY_ZONES[0][0]
  for (const [name, lo] of INTENSITY_ZONES) if (frac >= lo) label = name
  return label
}

/** Weekly set counts per intensity zone (% of the rolling 1RM estimate on that day). */
export async function intensityDistribution(
  db: Sql,
  weeks = 12,
  lift: Lift | null = null,
  today = todayLocal(),
): Promise<IntensityWeek[]> {
  const mondays = recentMondays(today, weeks)
  const buckets = new Map(mondays.map((m) => [m, Object.fromEntries(INTENSITY_ZONES.map(([z]) => [z, 0]))]))
  for (const lf of lift ? [lift] : LIFTS) {
    const obs = obsOf(await liftSets(db, lf))
    const cache = new Map<string, number | null>()
    for (const o of obs) {
      const b = buckets.get(mondayOf(o.date))
      if (!b) continue
      if (!cache.has(o.date)) cache.set(o.date, estimate1rm(obs, o.date))
      const est = cache.get(o.date)
      if (est) b[zone(o.weight_kg / est)] += 1
    }
  }
  return mondays.map((m) => ({ week_start: m, ...buckets.get(m)! }) as IntensityWeek)
}

/** Chronological feed of PR events, plus days since the last PR per lift. */
export async function prTimeline(db: Sql, today = todayLocal()): Promise<PrTimeline & { last_pr_date: Record<Lift, string | null> }> {
  const events: PrEvent[] = []
  const last = {} as Record<Lift, string | null>
  for (const lift of LIFTS) {
    let bestE1rm = 0
    let bestVol = 0
    const bestRm = new Map<number, number>(REP_MAX_TABLE.map((n) => [n, 0]))
    last[lift] = null
    for (const r of await liftSets(db, lift)) {
      const base = { lift, ...setRow(r)! }
      const found: [string, number, number][] = []
      for (const n of REP_MAX_TABLE) {
        if (r.reps >= n && r.weight_kg > bestRm.get(n)!) {
          found.push([`${n}RM`, r.weight_kg, bestRm.get(n)!])
          bestRm.set(n, r.weight_kg)
        }
      }
      if (r.e1rm_kg != null && r.e1rm_kg > bestE1rm) {
        found.push(['e1RM', r.e1rm_kg, bestE1rm])
        bestE1rm = r.e1rm_kg
      }
      if (r.volume_kg > bestVol) {
        found.push(['set volume', r.volume_kg, bestVol])
        bestVol = r.volume_kg
      }
      for (const [kind, value, prev] of found) events.push({ ...base, kind, value, previous: prev || null })
      if (found.length) last[lift] = r.date
    }
  }
  events.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
  const daysSince = Object.fromEntries(
    LIFTS.map((l) => [l, last[l] ? daysBetween(last[l]!, today) : null]),
  ) as Record<Lift, number | null>
  return { events, last_pr_date: last, days_since: daysSince }
}

// --- bodyweight ----------------------------------------------------------------------

export async function listBodyweight(db: Sql): Promise<BodyweightEntry[]> {
  return db.getAllAsync<BodyweightEntry>('SELECT date, kg FROM bodyweight ORDER BY date', [])
}

export async function setBodyweight(db: Sql, date: string, kg: number): Promise<void> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid date')
  if (!(kg > 0 && kg < 500)) throw new Error('Invalid bodyweight')
  await db.runAsync(
    `INSERT INTO bodyweight (date, kg, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET kg = excluded.kg, updated_at = excluded.updated_at`,
    [date, kg, nowIso()],
  )
  await outbox(db, 'bodyweight', date, 'upsert')
}

export async function deleteBodyweight(db: Sql, date: string): Promise<boolean> {
  const r = await db.runAsync('DELETE FROM bodyweight WHERE date = ?', [date])
  if (r.changes) await outbox(db, 'bodyweight', date, 'delete')
  return r.changes > 0
}

function bwAt(bw: BodyweightEntry[], d: string): number | null {
  if (!bw.length) return null
  const before = bw.filter((b) => b.date <= d).map((b) => b.kg)
  return before.length ? before[before.length - 1] : bw[0].kg
}

/** Per training date: estimated SBD total and best actual total, with DOTS. */
export async function totalSeries(db: Sql, sex: 'm' | 'f' = 'm'): Promise<TotalPoint[]> {
  const obs = {} as Record<Lift, SetObs[]>
  for (const l of LIFTS) obs[l] = obsOf(await liftSets(db, l))
  const bw = await listBodyweight(db)
  const dates = [...new Set(LIFTS.flatMap((l) => obs[l].map((o) => o.date)))].sort()
  type Totals = TotalPoint['estimated']
  return dates.map((d) => {
    const ests = {} as Record<Lift, number | null>
    const best = {} as Record<Lift, number | null>
    for (const l of LIFTS) {
      // Latest estimate up to d (lifts aren't all trained on the same day).
      const past = obs[l].filter((o) => o.date <= d)
      ests[l] = past.length ? estimate1rm(past, past.reduce((m, o) => (o.date > m ? o.date : m), past[0].date)) : null
      const singles = obs[l].filter((o) => o.reps >= 1 && o.date <= d).map((o) => o.weight_kg)
      best[l] = singles.length ? Math.max(...singles) : null
    }
    const sum = (v: Record<Lift, number | null>) =>
      LIFTS.every((l) => v[l]) ? pyRound(LIFTS.reduce((a, l) => a + v[l]!, 0), 2) : null
    const estTotal = sum(ests)
    const actTotal = sum(best)
    const body = bwAt(bw, d)
    return {
      date: d,
      estimated: { ...ests, total: estTotal } as Totals,
      actual: { ...best, total: actTotal } as Totals,
      bodyweight_kg: body,
      dots_estimated: estTotal && body ? dots(estTotal, body, sex) : null,
      dots_actual: actTotal && body ? dots(actTotal, body, sex) : null,
    }
  })
}

/** Distinct exercise names seen in history. */
export async function exerciseNames(db: Sql): Promise<ExerciseName[]> {
  return db.getAllAsync<ExerciseName>(
    `SELECT exercise, lift, COUNT(*) AS sets, MAX(s.date) AS last_date
     FROM sets JOIN sessions s ON s.id = sets.session_id
     GROUP BY exercise ORDER BY sets DESC`,
    [],
  )
}
