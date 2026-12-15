import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import {
  LIFTS, LIFT_LABEL, ZONES,
  type ActualMax, type BodyweightEntry, type IntensityWeek, type Lift, type LiftEstimate, type LiftHistoryPoint,
  type Prs, type PrTimeline, type RepCurvePoint, type SetRef, type TotalPoint, type Units, type WeekVolume, type Zone,
} from '@/lib/api'
import { mutate, query, useDataVersion, useProfile } from '@/lib/local'
import * as st from '@/lib/repo/stats'
import { fmtDate, fmtWeight, fromKg, parseNum, toKg } from '@/lib/format'
import { ChartCard, LIFT_COLOR, LineChart, StackedBars, type Series } from '@/components/charts'
import { Button, Chip, Field, T, colors, styles } from '@/components/ui'

const DAY = 86400000
const RANGES = [
  { label: '3M', days: 91 },
  { label: '6M', days: 182 },
  { label: '1Y', days: 365 },
  { label: '2Y', days: 730 },
  { label: 'All', days: null },
] as const

/** ISO date -> ms at local midnight. */
const ts = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00`).getTime()

/** Loads `fn` on mount and whenever deps (incl. the refresh version) change. */
function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    let alive = true
    fn().then(
      (d) => {
        if (!alive) return
        setData(d)
        setError(undefined)
      },
      (e) => alive && setError(e instanceof Error ? e.message : String(e)),
    )
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return { data, error }
}

/** Statistics computed on the phone, with the shape of the server's endpoints. */
function localStats(sex: 'm' | 'f') {
  return {
    prs: () => query((db) => st.prs(db)),
    estimate: (l: Lift) => query((db) => st.liftEstimate(db, l)),
    liftHistory: (l: Lift) => query((db) => st.liftHistory(db, l)),
    actualMaxes: (l: Lift) => query((db) => st.actualMaxes(db, l)),
    repCurve: (l: Lift) => query((db) => st.repMaxCurve(db, l)),
    total: () => query((db) => st.totalSeries(db, sex)),
    weekly: (weeks: number) => query((db) => st.weeklyVolume(db, weeks)),
    intensity: (weeks: number, lift?: Lift) => query((db) => st.intensityDistribution(db, weeks, lift ?? null)),
    prTimeline: () => query((db) => st.prTimeline(db)),
    bodyweight: () => query((db) => st.listBodyweight(db)),
    addBodyweight: (date: string, kg: number) => mutate((db) => st.setBodyweight(db, date, kg)),
    deleteBodyweight: (date: string) => mutate((db) => st.deleteBodyweight(db, date)),
  }
}

interface Ctx {
  api: ReturnType<typeof localStats>
  version: number
  units: Units
  from: number | null
  now: number
  open: (id: string) => void
}

export default function Stats() {
  const { units, dots_formula } = useProfile()
  const api = localStats(dots_formula)
  const router = useRouter()
  // Bumped by every local write (a logged workout, a bodyweight entry...).
  const version = useDataVersion()
  const [range, setRange] = useState<number | null>(365)

  // Fixed for the screen's lifetime: ranges are whole days, so it doesn't need to tick.
  const [now] = useState(() => Date.now())
  const from = range == null ? null : now - range * DAY
  const ctx: Ctx = { api, version, units, from, now, open: (id) => router.push({ pathname: '/session/[id]', params: { id } }) }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <View style={styles.wrap}>
        {RANGES.map((r) => (
          <Chip key={r.label} label={r.label} active={range === r.days} onPress={() => setRange(r.days)} />
        ))}
      </View>
      <Section title="Strength" />
      <PrCards {...ctx} />
      <E1rmChart {...ctx} />
      <HeaviestChart {...ctx} />
      <RepCurve {...ctx} />
      <TotalChart {...ctx} />
      <Section title="Volume & intensity" />
      <WeeklyVolume {...ctx} />
      <Intensity {...ctx} />
      <Section title="PRs & body" />
      <PrTimelineCard {...ctx} />
      <Bodyweight {...ctx} onChanged={() => {}} />
    </ScrollView>
  )
}

function Section({ title }: { title: string }) {
  return <Text style={[styles.h2, { marginTop: 8 }]}>{title}</Text>
}

function LiftChips({ value, onChange, all }: { value: Lift | null; onChange: (l: Lift | null) => void; all?: boolean }) {
  return (
    <View style={styles.wrap}>
      {all && <Chip label="All" active={value == null} onPress={() => onChange(null)} />}
      {LIFTS.map((l) => (
        <Chip key={l} label={LIFT_LABEL[l]} active={value === l} onPress={() => onChange(l)} />
      ))}
    </View>
  )
}

const Err = ({ e }: { e?: string }) => (e ? <T style={styles.error}>{e}</T> : null)
const within = (from: number | null, t: number) => from == null || t >= from
const domain = (from: number | null, now: number): [number | null, number | null] => [from, from == null ? null : now]

function PrRow({ label, value, sub, id, open }: { label: string; value: string; sub?: string; id?: string; open: (id: string) => void }) {
  return (
    <Pressable disabled={!id} onPress={() => id && open(id)} style={s.prRow}>
      <Text style={s.prLabel}>{label}</Text>
      <View style={{ alignItems: 'flex-end', flex: 1 }}>
        <Text style={s.prValue}>{value}</Text>
        {sub && <Text style={[s.prSub, id ? { color: colors.accent } : null]}>{sub}</Text>}
      </View>
    </Pressable>
  )
}

// --- PR cards ---------------------------------------------------------------------------

function PrCards({ api, version, units, open }: Ctx) {
  const [lift, setLift] = useState<Lift>('squat')
  const { data, error } = useLoad<Prs>(() => api.prs(), [version])
  const w = (kg: number) => `${fmtWeight(kg, units)} ${units}`
  const set = (x: SetRef | null) => (x ? `${fmtWeight(x.weight_kg, units)} × ${x.reps}` : '–')
  const p = data?.[lift]
  return (
    <ChartCard title="Personal records" right={<LiftChips value={lift} onChange={(l) => l && setLift(l)} />}>
      <Err e={error} />
      {p && (
        <View style={{ gap: 8 }}>
          <View style={[styles.row, { alignItems: 'baseline' }]}>
            <Text style={[s.hero, { color: LIFT_COLOR[lift] }]}>{p.estimated_1rm ? fmtWeight(p.estimated_1rm.e1rm_kg, units) : '–'}</Text>
            <T muted>{units} estimated 1RM</T>
          </View>
          <PrRow open={open} label="Heaviest" value={set(p.heaviest)} sub={p.heaviest ? fmtDate(p.heaviest.date) : undefined} id={p.heaviest?.session_id} />
          <PrRow open={open} label="Best e1RM" value={p.best_e1rm?.e1rm_kg != null ? w(p.best_e1rm.e1rm_kg) : '–'}
            sub={p.best_e1rm ? `${set(p.best_e1rm)}, ${fmtDate(p.best_e1rm.date)}` : undefined} id={p.best_e1rm?.session_id} />
          <PrRow open={open} label="Set volume" value={p.best_set_volume ? w(p.best_set_volume.volume_kg) : '–'}
            sub={p.best_set_volume ? fmtDate(p.best_set_volume.date) : undefined} id={p.best_set_volume?.session_id} />
          <PrRow open={open} label="Session volume" value={p.best_session_volume ? w(p.best_session_volume.volume_kg) : '–'}
            sub={p.best_session_volume ? fmtDate(p.best_session_volume.date) : undefined} id={p.best_session_volume?.session_id} />
          <PrRow open={open} label="Last PR" value={p.days_since_pr != null ? `${p.days_since_pr} days ago` : '–'} />
          <View style={s.rmTable}>
            {Object.entries(p.rep_maxes).map(([n, x]) => (
              <Pressable key={n} style={s.rmCell} disabled={!x} onPress={() => x && open(x.session_id)}>
                <Text style={s.prLabel}>{n}RM</Text>
                <Text style={[s.rmValue, x ? null : { color: colors.muted }]}>{x ? fmtWeight(x.weight_kg, units) : '–'}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}
    </ChartCard>
  )
}

// --- Estimated 1RM ------------------------------------------------------------------------

function E1rmChart({ api, version, units, from, now, open }: Ctx) {
  const [shown, setShown] = useState<Record<Lift, boolean>>({ squat: true, bench: true, deadlift: true })
  const [perSet, setPerSet] = useState(false)
  const { data, error } = useLoad(async () => {
    const out = {} as Record<Lift, { est: LiftEstimate; hist: LiftHistoryPoint[]; singles: ActualMax[] }>
    await Promise.all(
      LIFTS.map(async (l) => {
        const [est, hist, singles] = await Promise.all([api.estimate(l), api.liftHistory(l), api.actualMaxes(l)])
        out[l] = { est, hist, singles }
      }),
    )
    return out
  }, [version])
  const v = (kg: number) => fromKg(kg, units)
  const series: Series[] = []
  if (data) {
    for (const l of LIFTS.filter((x) => shown[x])) {
      const d = data[l]
      if (perSet) {
        series.push({
          name: `${LIFT_LABEL[l]} sets`, color: LIFT_COLOR[l], kind: 'dots', opacity: 0.35, noLegend: true,
          points: d.hist.filter((h) => h.best_e1rm_kg != null && within(from, ts(h.date))).map((h) => ({
            x: ts(h.date), y: v(h.best_e1rm_kg!), sessionId: h.session_id,
            label: `best set e1RM ${fmtWeight(h.best_e1rm_kg!, units)} ${units}${h.top_set ? ` · top ${fmtWeight(h.top_set.weight_kg, units)}×${h.top_set.reps}` : ''}`,
          })),
        })
      }
      series.push({
        name: LIFT_LABEL[l], color: LIFT_COLOR[l],
        points: d.est.series.filter((p) => within(from, ts(p.date))).map((p) => ({ x: ts(p.date), y: v(p.e1rm_kg), label: `rolling estimate ${fmtWeight(p.e1rm_kg, units)} ${units}` })),
      })
      series.push({
        name: `${LIFT_LABEL[l]} heaviest`, color: LIFT_COLOR[l], kind: 'dots', emphasis: true, noLegend: true,
        points: d.singles.filter((x) => x.is_pr && within(from, ts(x.date))).map((x) => ({
          x: ts(x.date), y: v(x.weight_kg), sessionId: x.session_id, label: `new heaviest ${fmtWeight(x.weight_kg, units)}×${x.reps}`,
        })),
      })
    }
  }
  return (
    <ChartCard
      title="Estimated 1RM"
      subtitle="Line: rolling estimate (last 6 weeks). Diamonds: new heaviest weight. Per-set: best set e1RM of each session."
      right={
        <View style={styles.wrap}>
          {LIFTS.map((l) => (
            <Chip key={l} label={LIFT_LABEL[l]} active={shown[l]} onPress={() => setShown((x) => ({ ...x, [l]: !x[l] }))} />
          ))}
          <Chip label="Per-set" active={perSet} onPress={() => setPerSet((x) => !x)} />
        </View>
      }
    >
      <Err e={error} />
      {data && <LineChart series={series} yUnit={units} xDomain={domain(from, now)} onOpenSession={open} />}
    </ChartCard>
  )
}

// --- Heaviest sets -------------------------------------------------------------------------

function HeaviestChart({ api, version, units, from, now, open }: Ctx) {
  const [lift, setLift] = useState<Lift>('squat')
  const { data, error } = useLoad(() => api.actualMaxes(lift), [lift, version])
  const color = LIFT_COLOR[lift]
  const pts = (data ?? []).filter((m) => within(from, ts(m.date)))
  const pt = (m: ActualMax, y: number) => ({
    x: ts(m.date), y: fromKg(y, units), sessionId: m.session_id,
    label: `${fmtWeight(m.weight_kg, units)} × ${m.reps}${m.is_pr ? ' · new best' : ''} · running best ${fmtWeight(m.running_best_kg, units)}`,
  })
  const best = data?.at(-1)?.running_best_kg
  return (
    <ChartCard
      title="Heaviest sets"
      subtitle={best != null ? `Best ${fmtWeight(best, units)} ${units}` : undefined}
      right={<LiftChips value={lift} onChange={(l) => l && setLift(l)} />}
    >
      <Err e={error} />
      {data && (
        <LineChart
          yUnit={units}
          xDomain={domain(from, now)}
          onOpenSession={open}
          series={[
            { name: 'Running best', color, kind: 'step', dashed: true, points: pts.map((m) => pt(m, m.running_best_kg)) },
            { name: 'Heaviest set', color, kind: 'dots', opacity: 0.45, points: pts.filter((m) => !m.is_pr).map((m) => pt(m, m.weight_kg)) },
            { name: 'New best', color, kind: 'dots', emphasis: true, points: pts.filter((m) => m.is_pr).map((m) => pt(m, m.weight_kg)) },
          ]}
        />
      )}
    </ChartCard>
  )
}

// --- Rep-max curve ---------------------------------------------------------------------------

function RepCurve({ api, version, units }: Ctx) {
  const [lift, setLift] = useState<Lift>('squat')
  const { data, error } = useLoad<RepCurvePoint[]>(() => api.repCurve(lift), [lift, version])
  const color = LIFT_COLOR[lift]
  const line = (key: 'all' | 'd90' | 'd30') =>
    (data ?? []).filter((p) => p[key] != null).map((p) => ({ x: p.reps, y: fromKg(p[key]!, units) }))
  return (
    <ChartCard title="Rep-max curve" subtitle="Heaviest weight lifted for at least N reps." right={<LiftChips value={lift} onChange={(l) => l && setLift(l)} />}>
      <Err e={error} />
      {data && (
        <LineChart
          time={false}
          xLabel={(r) => `${r}RM`}
          yUnit={units}
          series={[
            { name: 'All time', color, points: line('all') },
            { name: 'Last 90 days', color, dashed: true, opacity: 0.7, points: line('d90') },
            { name: 'Last 30 days', color: colors.muted, dashed: true, points: line('d30') },
          ]}
        />
      )}
    </ChartCard>
  )
}

// --- SBD total and DOTS ------------------------------------------------------------------------

function TotalChart({ api, version, units, from, now }: Ctx) {
  const { data, error } = useLoad<TotalPoint[]>(() => api.total(), [version])
  const pts = (data ?? []).filter((p) => within(from, ts(p.date)))
  const last = data?.at(-1)
  const hasDots = pts.some((p) => p.dots_estimated != null)
  const sub = last?.estimated.total != null
    ? `Est. ${fmtWeight(last.estimated.total, units)} ${units}` +
      (last.actual.total != null ? ` · actual ${fmtWeight(last.actual.total, units)} ${units}` : '') +
      (last.dots_estimated != null ? ` · ${Math.round(last.dots_estimated)} DOTS` : '')
    : undefined
  return (
    <ChartCard title="SBD total" subtitle={sub}>
      <Err e={error} />
      {data && (
        <LineChart
          yUnit={units}
          xDomain={domain(from, now)}
          series={[
            { name: 'Estimated total', color: '#22c55e', points: pts.filter((p) => p.estimated.total != null).map((p) => ({ x: ts(p.date), y: fromKg(p.estimated.total!, units) })) },
            { name: 'Actual total (heaviest sets)', color: '#eab308', kind: 'step', dashed: true, points: pts.filter((p) => p.actual.total != null).map((p) => ({ x: ts(p.date), y: fromKg(p.actual.total!, units) })) },
          ]}
        />
      )}
      {data && hasDots && (
        <>
          <Text style={s.subTitle}>DOTS</Text>
          <LineChart
            height={160}
            xDomain={domain(from, now)}
            series={[
              { name: 'DOTS (est.)', color: '#94a3b8', points: pts.filter((p) => p.dots_estimated != null).map((p) => ({ x: ts(p.date), y: p.dots_estimated! })) },
              { name: 'DOTS (actual)', color: '#eab308', dashed: true, points: pts.filter((p) => p.dots_actual != null).map((p) => ({ x: ts(p.date), y: p.dots_actual! })) },
            ]}
          />
        </>
      )}
      {data && !hasDots && <T small muted>Log your bodyweight below to see DOTS.</T>}
    </ChartCard>
  )
}

// --- Weekly volume ---------------------------------------------------------------------------------

const WEEK_CHOICES = [12, 26, 52] as const
const shortDate = (iso: string) => fmtDate(iso).replace(/^\w+,?\s*/, '')

function WeeklyVolume({ api, version, units }: Ctx) {
  const [weeks, setWeeks] = useState<number>(12)
  const { data, error } = useLoad<WeekVolume[]>(() => api.weekly(weeks), [weeks, version])
  const keys = [...LIFTS.map((l) => ({ key: l, name: LIFT_LABEL[l], color: LIFT_COLOR[l] })), { key: 'other', name: 'Other', color: LIFT_COLOR.other }]
  const avg = data?.length ? data.reduce((n, w) => n + w.total, 0) / data.length : 0
  return (
    <ChartCard
      title="Weekly volume"
      subtitle={data ? `Average ${fmtWeight(avg, units)} ${units}/week · ${data.reduce((n, w) => n + w.sessions, 0)} sessions` : undefined}
      right={<View style={styles.wrap}>{WEEK_CHOICES.map((w) => <Chip key={w} label={`${w}w`} active={weeks === w} onPress={() => setWeeks(w)} />)}</View>}
    >
      <Err e={error} />
      {data && (
        <StackedBars
          data={data.map((w) => ({ x: w.week_start, values: Object.fromEntries(keys.map((k) => [k.key, fromKg(w[k.key as keyof WeekVolume] as number, units)])) }))}
          keys={keys}
          label={shortDate}
          fmtValue={(v) => `${Math.round(v).toLocaleString()} ${units}`}
        />
      )}
    </ChartCard>
  )
}

// --- Intensity ----------------------------------------------------------------------------------------

const ZONE_COLOR: Record<Zone, string> = { '<70': '#334155', '70-80': '#0ea5e9', '80-90': '#f59e0b', '90+': '#ef4444' }

function Intensity({ api, version }: Ctx) {
  const [weeks, setWeeks] = useState<number>(12)
  const [lift, setLift] = useState<Lift | null>(null)
  const { data, error } = useLoad<IntensityWeek[]>(() => api.intensity(weeks, lift ?? undefined), [weeks, lift, version])
  return (
    <ChartCard
      title="Intensity"
      subtitle="Sets per week by % of estimated 1RM."
      right={
        <View style={{ gap: 6 }}>
          <LiftChips value={lift} onChange={setLift} all />
          <View style={styles.wrap}>{WEEK_CHOICES.map((w) => <Chip key={w} label={`${w}w`} active={weeks === w} onPress={() => setWeeks(w)} />)}</View>
        </View>
      }
    >
      <Err e={error} />
      {data && (
        <StackedBars
          data={data.map((w) => ({ x: w.week_start, values: Object.fromEntries(ZONES.map((z) => [z, w[z]])) }))}
          keys={ZONES.map((z) => ({ key: z, name: `${z}%`, color: ZONE_COLOR[z] }))}
          label={shortDate}
          fmtValue={(v) => `${v} sets`}
        />
      )}
    </ChartCard>
  )
}

// --- PR timeline ------------------------------------------------------------------------------------------

function PrTimelineCard({ api, version, units, from, open }: Ctx) {
  const [lift, setLift] = useState<Lift | null>(null)
  const [limit, setLimit] = useState(15)
  const { data, error } = useLoad<PrTimeline>(() => api.prTimeline(), [version])
  const events = (data?.events ?? []).filter((e) => (!lift || e.lift === lift) && within(from, ts(e.date)))
  return (
    <ChartCard
      title="PR timeline"
      subtitle={data ? LIFTS.map((l) => `${LIFT_LABEL[l]} ${data.days_since[l] ?? '–'}d`).join(' · ') + ' since last PR' : undefined}
      right={<LiftChips value={lift} onChange={setLift} all />}
    >
      <Err e={error} />
      {data && events.length === 0 && <T muted>No PRs in this range.</T>}
      {events.slice(0, limit).map((e, i) => (
        <Pressable key={`${e.session_id}-${e.kind}-${i}`} onPress={() => open(e.session_id)} style={s.prEvent}>
          <View style={[s.dot, { backgroundColor: LIFT_COLOR[e.lift] }]} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: colors.text }}>
              {LIFT_LABEL[e.lift]} · {e.kind} · <Text style={{ fontWeight: '700' }}>{fmtWeight(e.value, units)} {units}</Text>
            </Text>
            <Text style={s.prSub}>
              {fmtDate(e.date)} · {fmtWeight(e.weight_kg, units)} × {e.reps}
              {e.previous != null ? ` · was ${fmtWeight(e.previous, units)} (+${fmtWeight(e.value - e.previous, units)})` : ' · first'}
            </Text>
          </View>
        </Pressable>
      ))}
      {events.length > limit && <Button variant="ghost" title={`Show more (${events.length - limit} left)`} onPress={() => setLimit((n) => n + 15)} />}
    </ChartCard>
  )
}

// --- Bodyweight -------------------------------------------------------------------------------------------

function Bodyweight({ api, version, units, from, now, onChanged }: Ctx & { onChanged: () => void }) {
  const { data, error } = useLoad<BodyweightEntry[]>(() => api.bodyweight(), [version])
  const [value, setValue] = useState('')
  const [err, setErr] = useState<string>()
  const [busy, setBusy] = useState(false)
  const sorted = [...(data ?? [])].sort((a, b) => a.date.localeCompare(b.date))
  const pts = sorted.filter((e) => within(from, ts(e.date)))

  const add = async () => {
    const v = parseNum(value)
    if (v == null || v <= 0) return setErr('Enter your weight.')
    const kg = toKg(v, units)
    if (kg <= 20 || kg >= 400) return setErr('That weight looks wrong.')
    setBusy(true)
    setErr(undefined)
    const today = new Date()
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    try {
      await api.addBodyweight(iso, Math.round(kg * 100) / 100)
      setValue('')
      onChanged()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const remove = (date: string) =>
    Alert.alert(`Delete the entry for ${fmtDate(date)}?`, undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => void api.deleteBodyweight(date).then(onChanged, (e) => setErr(String(e))) },
    ])

  const last = sorted.at(-1)
  return (
    <ChartCard title="Bodyweight" subtitle={last ? `Latest ${fmtWeight(last.kg, units)} ${units} on ${fmtDate(last.date)}` : 'Used for DOTS.'}>
      <Err e={error ?? err} />
      {pts.length > 0 && (
        <LineChart yUnit={units} xDomain={domain(from, now)} series={[{ name: 'Bodyweight', color: colors.accent, points: pts.map((e) => ({ x: ts(e.date), y: fromKg(e.kg, units) })) }]} />
      )}
      <View style={[styles.row, { alignItems: 'flex-end' }]}>
        <View style={{ flex: 1 }}>
          <Field label={`Today (${units})`} value={value} onChangeText={setValue} keyboardType="decimal-pad" />
        </View>
        <Button title="Save" loading={busy} onPress={add} />
      </View>
      {sorted.slice(-5).reverse().map((e) => (
        <Pressable key={e.date} onLongPress={() => remove(e.date)} style={[styles.row, { justifyContent: 'space-between' }]}>
          <T small muted>{fmtDate(e.date)}</T>
          <T small>{fmtWeight(e.kg, units)} {units}</T>
        </Pressable>
      ))}
      {sorted.length > 0 && <T small muted>Long-press an entry to delete it.</T>}
    </ChartCard>
  )
}

const s = StyleSheet.create({
  hero: { fontSize: 36, fontWeight: '800', fontVariant: ['tabular-nums'] },
  prRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingVertical: 2 },
  prLabel: { color: colors.muted, fontSize: 13 },
  prValue: { color: colors.text, fontSize: 15, fontWeight: '600' },
  prSub: { color: colors.muted, fontSize: 12 },
  rmTable: { flexDirection: 'row', borderTopWidth: 1, borderColor: colors.border, paddingTop: 8 },
  rmCell: { flex: 1, alignItems: 'center', gap: 2 },
  rmValue: { color: colors.text, fontWeight: '600', fontVariant: ['tabular-nums'] },
  subTitle: { color: colors.muted, fontSize: 13, fontWeight: '600', marginTop: 4 },
  prEvent: { flexDirection: 'row', gap: 10, alignItems: 'flex-start', paddingVertical: 4 },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 6 },
})
