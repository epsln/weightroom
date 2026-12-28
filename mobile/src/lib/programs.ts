import { randomUUID } from 'expo-crypto'
import type { AmrapRule, DoubleTrigger, Prescription, PrescriptionInput, PrescriptionSet, Program, ProgramInput, ProgressionType, ResolvedSet, SetLoad, SetType, StagedRule, Units } from './api'
import { fmtWeight, parseNum, toKg } from './format'

export const PROGRESSIONS: { type: ProgressionType; label: string }[] = [
  { type: 'rpe', label: 'RPE' },
  { type: 'rir', label: 'RIR' },
  { type: 'pct_1rm', label: '% TM' },
  { type: 'linear', label: 'Linear' },
  { type: 'double', label: 'Double' },
  { type: 'staged', label: 'Stages' },
]

export const SET_LOADS: { type: SetLoad; label: string }[] = [
  { type: 'pct_1rm', label: '%' },
  { type: 'rpe', label: 'RPE' },
  { type: 'rir', label: 'RIR' },
]

const round1 = (n: number) => Math.round(n * 10) / 10
const pctText = (f: number | null | undefined) => `${round1((f ?? 0) * 100)}`

function repText(min: number, max: number | null | undefined, type: SetType): string {
  const r = max && max !== min ? `${min}-${max}` : `${min}`
  return type === 'amrap' ? `${r}+` : r
}

function setLoadText(s: PrescriptionSet): string {
  if (s.progression_type === 'pct_1rm') return `${pctText(s.target_pct_1rm)}%`
  if (s.progression_type === 'rpe') return `RPE ${s.target_rpe}`
  return `${s.target_rir} RIR`
}

export const DOUBLE_TRIGGERS: { type: DoubleTrigger; label: string; help: string }[] = [
  { type: 'all', label: 'All sets', help: 'Add weight when every set reaches the top of the range.' },
  { type: 'first', label: 'First set', help: 'Add weight when the first set reaches the top of the range.' },
  { type: 'total', label: 'Total reps', help: 'Add weight when the reps of all sets add up to sets × top of range.' },
]

function amrapText(rule: AmrapRule | null | undefined, units: Units): string {
  if (!rule) return ''
  const tiers = rule.tiers.map((t) => `${t.min_reps}+:${t.increment_kg >= 0 ? '+' : ''}${fmtWeight(t.increment_kg, units)}`).join(' ')
  return ` · AMRAP → ${rule.mode === 'tm' ? 'TM' : 'load'} (${tiers} ${units})`
}

export function describe(rx: Prescription, units: Units): string {
  return describeBase(rx, units) + amrapText(rx.amrap_rule, units)
}

function describeBase(rx: Prescription, units: Units): string {
  if (rx.sets?.length) {
    return rx.sets.map((s) => `${repText(s.rep_min, s.rep_max, s.set_type)}${s.set_type === 'dropset' ? ' drop' : ''} @ ${setLoadText(s)}`).join(' · ')
  }
  const base = `${rx.sets_count}×${repText(rx.rep_min, rx.rep_max, rx.set_type)}`
  switch (rx.progression_type) {
    case 'rpe':
      return `${base} @ RPE ${rx.target_rpe}`
    case 'rir':
      return `${base} @ ${rx.target_rir} RIR`
    case 'pct_1rm':
      return `${base} @ ${pctText(rx.target_pct_1rm)}% TM`
    case 'linear':
      return rx.amrap_rule?.mode === 'load' ? `${base} · linear` : `${base} · linear +${fmtWeight(rx.increment_kg ?? 0, units)} ${units}`
    case 'double': {
      const trig = DOUBLE_TRIGGERS.find((t) => t.type === (rx.double_trigger ?? 'all'))?.label.toLowerCase()
      return `${base} · double +${fmtWeight(rx.increment_kg ?? 0, units)} ${units} (${trig})`
    }
    case 'staged': {
      const rule = rx.staged_rule
      if (!rule) return `${base} · stages`
      const stages = rule.stages.map((st) => `${st.sets}×${st.reps}${st.amrap ? '+' : ''}`).join(' → ')
      const start = rule.start_weight_kg != null
        ? `@ ${fmtWeight(rule.start_weight_kg, units)} ${units}`
        : `@ ${pctText(rule.start_pct_1rm)}% TM`
      const reset = rule.reset === 'add'
        ? `reset +${fmtWeight(rule.reset_add_kg ?? rule.increment_kg, units)} ${units}`
        : 'reset to start'
      const extra = rule.amrap_target_reps != null ? ` · AMRAP ${rule.amrap_target_reps} reps adds weight` : ''
      const deload = rule.fail_deload_pct != null ? ` · fail -${round1(rule.fail_deload_pct * 100)}%` : ''
      return `${stages} · +${fmtWeight(rule.increment_kg, units)} ${units} · ${start} · ${reset}${extra}${deload}`
    }
  }
}

/** "3×5 @ 100 kg" for identical sets, else "150×5, 170×3, 190×1+". */
export function summarizeSets(sets: ResolvedSet[], units: Units): string {
  if (!sets.length) return ''
  const w = (s: ResolvedSet) => (s.target_weight_kg != null ? fmtWeight(s.target_weight_kg, units) : '?')
  const same = sets.every((s) => s.target_reps === sets[0].target_reps && s.target_weight_kg === sets[0].target_weight_kg && s.set_type === sets[0].set_type)
  if (same) {
    const s = sets[0]
    return `${sets.length}×${s.target_reps}${s.target_weight_kg != null ? ` @ ${w(s)} ${units}` : ''}${s.set_type === 'dropset' ? ' (drop)' : ''}`
  }
  return `${sets.map((s) => `${w(s)}×${s.target_reps}${s.set_type === 'dropset' ? 'D' : ''}`).join(', ')} ${units}`
}

// --- builder drafts: everything as typed, weights in display units ------------------

export interface SetRowDraft {
  key: string
  /** "5", "8-12" */
  reps: string
  type: SetType
  load: SetLoad
  /** Percent of TM ("75"), RPE or RIR. */
  value: string
}

export interface RxDraft {
  key: string
  exercise: string
  mode: 'straight' | 'custom'
  // straight sets
  sets: string
  repMin: string
  repMax: string
  setType: SetType
  progression: ProgressionType
  /** RPE, RIR, percent (e.g. "80") or increment, depending on `progression`. */
  value: string
  doubleTrigger: DoubleTrigger
  // set by set
  rows: SetRowDraft[]
  /** Progression from the reps on the first AMRAP set. */
  amrapMode: 'off' | 'tm' | 'load'
  tiers: TierDraft[]
  // staged progression (e.g. GZCLP)
  stagedStages: StageDraft[]
  stagedIncrement: string
  stagedStartMode: 'tm' | 'weight'
  stagedStartValue: string
  stagedReset: 'restart' | 'add'
  stagedResetAdd: string
  stagedAmrapTarget: string
  stagedFailDeload: string
  restSec: string
  notes: string
}

export interface StageDraft {
  key: string
  sets: string
  reps: string
  amrap: boolean
}

export interface TierDraft {
  key: string
  minReps: string
  /** Display units, may be negative. */
  inc: string
}

/** nSuns defaults: 0-1 reps +0, 2-3 +1 step, 4-5 +2 steps, 6+ +3 steps. */
export function defaultTiers(units: Units): TierDraft[] {
  const step = units === 'lb' ? 5 : 2.5
  return [0, 2, 4, 6].map((r, i) => ({ key: key(), minReps: String(r), inc: String(step * i) }))
}

/** Whether the exercise has an AMRAP set (needed for AMRAP progression). */
export function hasAmrap(r: RxDraft): boolean {
  return r.mode === 'custom' ? r.rows.some((x) => x.type === 'amrap' || x.reps.trim().endsWith('+')) : r.setType === 'amrap'
}

/** Which AMRAP modes are valid for the exercise's current setup. */
export function amrapModes(r: RxDraft): ('tm' | 'load')[] {
  if (r.progression === 'staged') return []
  if (!hasAmrap(r)) return []
  if (r.mode === 'custom') return r.rows.some((x) => x.load === 'pct_1rm') ? ['tm'] : []
  if (r.progression === 'pct_1rm') return ['tm']
  if (r.progression === 'linear') return ['load']
  return []
}

export interface DayDraft {
  key: string
  id?: string
  title: string
  rx: RxDraft[]
}

export interface ProgramDraft {
  name: string
  description: string
  repeat: boolean
  weeks: { key: string; days: DayDraft[] }[]
}

export const key = () => randomUUID()

export function defaultStagedStages(): StageDraft[] {
  return [{ key: key(), sets: '5', reps: '3', amrap: true }]
}

export function newRx(exercise = '', units: Units = 'kg'): RxDraft {
  const step = units === 'lb' ? 5 : 2.5
  return {
    key: key(), exercise, mode: 'straight', sets: '3', repMin: '5', repMax: '', setType: 'working',
    progression: 'rpe', value: '8', doubleTrigger: 'all', rows: [], amrapMode: 'off', tiers: defaultTiers(units),
    stagedStages: defaultStagedStages(), stagedIncrement: String(step), stagedStartMode: 'tm', stagedStartValue: '85',
    stagedReset: 'restart', stagedResetAdd: String(step), stagedAmrapTarget: '', stagedFailDeload: '', restSec: '180',
    notes: '',
  }
}

export const newDay = (): DayDraft => ({ key: key(), title: '', rx: [] })

export const newProgramDraft = (): ProgramDraft => ({ name: '', description: '', repeat: false, weeks: [{ key: key(), days: [newDay()] }] })

/** Deep copy with fresh keys (for "copy week" / "duplicate day"). */
export function cloneDays(days: DayDraft[]): DayDraft[] {
  return days.map((d) => ({
    ...d,
    key: key(),
    id: undefined,
    rx: d.rx.map((r) => ({ ...r, key: key(), rows: r.rows.map((x) => ({ ...x, key: key() })), tiers: r.tiers.map((t) => ({ ...t, key: key() })), stagedStages: r.stagedStages.map((x) => ({ ...x, key: key() })) })),
  }))
}

export function valueLabel(p: ProgressionType, units: Units): string {
  return { rpe: 'RPE', rir: 'RIR', pct_1rm: '% of TM', linear: `+${units}`, double: `+${units}`, staged: 'staged' }[p]
}

export function defaultValue(p: ProgressionType, units: Units): string {
  return { rpe: '8', rir: '2', pct_1rm: '75', linear: units === 'lb' ? '5' : '2.5', double: units === 'lb' ? '5' : '2.5', staged: '' }[p]
}

export const defaultLoadValue = (l: SetLoad) => ({ pct_1rm: '75', rpe: '8', rir: '2' })[l]

export function newRow(from?: SetRowDraft): SetRowDraft {
  return from ? { ...from, key: key(), type: from.type === 'amrap' ? 'working' : from.type } : { key: key(), reps: '5', type: 'working', load: 'pct_1rm', value: '75' }
}

/** Straight sets -> equivalent set-by-set rows (linear/double become RPE 8). */
export function toRows(r: RxDraft): SetRowDraft[] {
  const n = Math.max(1, Math.min(20, Math.round(parseNum(r.sets) ?? 3)))
  const effort = r.progression === 'pct_1rm' || r.progression === 'rpe' || r.progression === 'rir'
  const load: SetLoad = effort ? (r.progression as SetLoad) : 'rpe'
  const reps = r.repMax.trim() ? `${r.repMin}-${r.repMax}` : r.repMin
  return Array.from({ length: n }, (_, i) => ({
    key: key(),
    reps,
    type: r.setType === 'amrap' && i < n - 1 ? 'working' : r.setType,
    load,
    value: effort ? r.value : '8',
  }))
}

/** Set-by-set -> straight sets, from the first row. */
export function fromRows(r: RxDraft): Partial<RxDraft> {
  const first = r.rows[0]
  if (!first) return { mode: 'straight' }
  const [min, max] = first.reps.split('-')
  return {
    mode: 'straight', sets: String(r.rows.length), repMin: min?.trim() || '5', repMax: max?.trim() ?? '',
    setType: r.rows.some((x) => x.type === 'amrap') ? 'amrap' : 'working', progression: first.load, value: first.value,
  }
}

// --- presets ---------------------------------------------------------------------

export interface Preset {
  id: string
  label: string
  group: '5/3/1' | 'nSuns' | 'Ramp' | 'Pyramid' | 'Other'
  /** [reps, % of TM, RPE, type] per set. */
  sets: [string, number, number, SetType][]
  /** Turn on "AMRAP updates TM" (when applied as % of TM). */
  amrapTm?: boolean
}

type Row = Preset['sets'][number]
const w = (reps: string, pct: number, rpe: number): Row => [reps, pct, rpe, 'working']
const a = (reps: string, pct: number, rpe: number): Row => [reps, pct, rpe, 'amrap']

export const PRESETS: Preset[] = [
  { id: '555', label: '5/5/5+', group: '5/3/1', sets: [['5', 65, 7, 'working'], ['5', 75, 8, 'working'], ['5', 85, 9, 'amrap']] },
  { id: '333', label: '3/3/3+', group: '5/3/1', sets: [['3', 70, 7, 'working'], ['3', 80, 8, 'working'], ['3', 90, 9, 'amrap']] },
  { id: '531', label: '5/3/1+', group: '5/3/1', sets: [['5', 75, 7, 'working'], ['3', 85, 8, 'working'], ['1', 95, 9, 'amrap']] },
  { id: '531-tm', label: '5/3/1+ (AMRAP updates TM)', group: '5/3/1', amrapTm: true, sets: [w('5', 75, 7), w('3', 85, 8), a('1', 95, 9)] },
  { id: 'deload', label: 'Deload 5/5/5', group: '5/3/1', sets: [['5', 40, 5, 'working'], ['5', 50, 5.5, 'working'], ['5', 60, 6, 'working']] },
  { id: 'bbb', label: 'Boring But Big 5×10', group: '5/3/1', sets: Array.from({ length: 5 }, () => ['10', 50, 7, 'working'] as Preset['sets'][number]) },
  {
    id: 'nsuns-t1-heavy', label: 'T1 squat/deadlift (1+)', group: 'nSuns', amrapTm: true,
    sets: [w('5', 75, 7), w('3', 85, 8), a('1', 95, 9.5), w('3', 90, 9), w('3', 85, 8.5), w('3', 80, 8), w('5', 75, 8), w('5', 70, 8), a('5', 65, 9)],
  },
  {
    id: 'nsuns-t1-bench', label: 'T1 bench volume (8+)', group: 'nSuns', amrapTm: true,
    sets: [w('8', 65, 7), w('6', 75, 7.5), w('4', 85, 8.5), w('4', 85, 8.5), w('4', 85, 9), w('5', 80, 8.5), w('6', 75, 8.5), w('7', 70, 8.5), a('8', 65, 9.5)],
  },
  {
    id: 'nsuns-t2', label: 'T2 (8 sets)', group: 'nSuns',
    sets: [w('6', 50, 6), w('5', 60, 7), w('3', 70, 7), w('5', 70, 8), w('7', 70, 8.5), w('4', 70, 8), w('6', 70, 8.5), w('8', 70, 9)],
  },
  { id: 'ramp5', label: 'Ramp 5×5', group: 'Ramp', sets: [['5', 60, 6, 'working'], ['5', 65, 6.5, 'working'], ['5', 70, 7, 'working'], ['5', 75, 7.5, 'working'], ['5', 80, 8, 'working']] },
  { id: 'ramp3', label: 'Ramp 5×3', group: 'Ramp', sets: [['3', 70, 6.5, 'working'], ['3', 75, 7, 'working'], ['3', 80, 7.5, 'working'], ['3', 85, 8, 'working'], ['3', 90, 9, 'working']] },
  { id: 'top', label: 'Top set + 3 back-offs', group: 'Ramp', sets: [['3', 85, 8, 'working'], ['5', 75, 7, 'working'], ['5', 75, 7, 'working'], ['5', 75, 7, 'working']] },
  { id: 'pyr-hyp', label: 'Pyramid 12-10-8-10-12', group: 'Pyramid', sets: [['12', 60, 7, 'working'], ['10', 67.5, 8, 'working'], ['8', 75, 9, 'working'], ['10', 67.5, 8, 'working'], ['12', 60, 7, 'working']] },
  { id: 'pyr-str', label: 'Pyramid 5-3-1-3-5', group: 'Pyramid', sets: [['5', 75, 7, 'working'], ['3', 85, 8, 'working'], ['1', 92.5, 9, 'working'], ['3', 85, 8, 'working'], ['5', 75, 8, 'working']] },
  { id: 'pyr-up', label: 'Ascending 10-8-6-4', group: 'Pyramid', sets: [['10', 65, 7, 'working'], ['8', 72.5, 7.5, 'working'], ['6', 77.5, 8, 'working'], ['4', 85, 9, 'working']] },
  { id: 'drop', label: 'Top set + 2 drops', group: 'Other', sets: [['8', 70, 9, 'working'], ['8', 60, 9.5, 'dropset'], ['8', 50, 10, 'dropset']] },
]

export function applyPreset(p: Preset, load: 'pct_1rm' | 'rpe'): SetRowDraft[] {
  return p.sets.map(([reps, pct, rpe, type]) => ({ key: key(), reps, type, load, value: String(load === 'pct_1rm' ? pct : rpe) }))
}

/** Apply a preset to an exercise, switching it to set by set. */
export function withPreset(r: RxDraft, p: Preset, load: 'pct_1rm' | 'rpe'): RxDraft {
  const next: RxDraft = { ...r, mode: 'custom', rows: applyPreset(p, load) }
  if (p.amrapTm && load === 'pct_1rm') return { ...next, amrapMode: 'tm' }
  return amrapModes(next).includes(next.amrapMode as 'tm') ? next : { ...next, amrapMode: 'off' }
}

// --- conversion --------------------------------------------------------------------

export function fromProgram(p: Program, units: Units): ProgramDraft {
  return {
    name: p.name,
    description: p.description ?? '',
    repeat: !!p.repeat,
    weeks: p.weeks.map((w) => ({
      key: key(),
      days: w.days.map((d) => ({
        key: key(),
        id: d.id,
        title: d.title ?? '',
        rx: d.prescriptions.map((r): RxDraft => {
          const base: RxDraft = {
            ...newRx(r.exercise, units),
            restSec: r.rest_sec != null ? String(r.rest_sec) : '',
            notes: r.notes ?? '',
            doubleTrigger: r.double_trigger ?? 'all',
            amrapMode: r.amrap_rule?.mode ?? 'off',
            tiers: r.amrap_rule
              ? r.amrap_rule.tiers.map((t) => ({ key: key(), minReps: String(t.min_reps), inc: fmtSigned(t.increment_kg, units) }))
              : defaultTiers(units),
          }
          if (r.progression_type === 'staged' && r.staged_rule) {
            const rule = r.staged_rule
            return {
              ...base,
              sets: String(r.sets_count),
              repMin: String(r.rep_min),
              repMax: '',
              setType: r.set_type,
              progression: 'staged',
              value: fmtWeight(rule.increment_kg, units),
              stagedStages: rule.stages.map((st) => ({
                key: key(), sets: String(st.sets), reps: String(st.reps), amrap: !!st.amrap,
              })),
              stagedIncrement: fmtWeight(rule.increment_kg, units),
              stagedStartMode: rule.start_weight_kg != null ? 'weight' : 'tm',
              stagedStartValue: rule.start_weight_kg != null ? fmtWeight(rule.start_weight_kg, units) : pctText(rule.start_pct_1rm),
              stagedReset: rule.reset ?? 'restart',
              stagedResetAdd: fmtWeight(rule.reset_add_kg ?? rule.increment_kg, units),
              stagedAmrapTarget: rule.amrap_target_reps != null ? String(rule.amrap_target_reps) : '',
              stagedFailDeload: rule.fail_deload_pct != null ? pctText(rule.fail_deload_pct) : '',
            }
          }
          if (r.sets?.length) {
            return {
              ...base,
              mode: 'custom',
              rows: r.sets.map((s) => ({
                key: key(),
                reps: s.rep_max && s.rep_max !== s.rep_min ? `${s.rep_min}-${s.rep_max}` : String(s.rep_min),
                type: s.set_type,
                load: s.progression_type,
                value: s.progression_type === 'pct_1rm' ? pctText(s.target_pct_1rm) : String(s.progression_type === 'rpe' ? s.target_rpe : s.target_rir),
              })),
            }
          }
          return {
            ...base,
            sets: String(r.sets_count),
            repMin: String(r.rep_min),
            repMax: r.rep_max ? String(r.rep_max) : '',
            setType: r.set_type,
            progression: r.progression_type,
            value:
              r.progression_type === 'rpe'
                ? String(r.target_rpe)
                : r.progression_type === 'rir'
                  ? String(r.target_rir)
                  : r.progression_type === 'pct_1rm'
                    ? pctText(r.target_pct_1rm)
                    : fmtWeight(r.increment_kg ?? 0, units),
          }
        }),
      })),
    })),
  }
}

const isInt = (n: number | null): n is number => n != null && Number.isInteger(n)

function fmtSigned(kg: number, units: Units): string {
  return kg < 0 ? `-${fmtWeight(-kg, units)}` : fmtWeight(kg, units)
}

function parseTiers(r: RxDraft, units: Units): AmrapRule['tiers'] | string {
  if (!r.tiers.length) return 'add at least one AMRAP tier.'
  const out: AmrapRule['tiers'] = []
  for (const t of r.tiers) {
    const min = parseNum(t.minReps)
    const inc = parseNum(t.inc)
    if (!isInt(min) || min < 0) return 'AMRAP tier reps must be whole numbers ≥ 0.'
    if (inc == null) return 'enter a weight for every AMRAP tier.'
    if (out.some((x) => x.min_reps === min)) return `two AMRAP tiers start at ${min} reps.`
    out.push({ min_reps: min, increment_kg: Math.round(toKg(inc, units) * 100) / 100 })
  }
  return out.sort((x, y) => x.min_reps - y.min_reps)
}

function parseRow(row: SetRowDraft, i: number): PrescriptionSet | string {
  const m = row.reps.trim().match(/^(\d+)\s*(?:-\s*(\d+))?\+?$/)
  const min = m ? Number(m[1]) : null
  const max = m?.[2] ? Number(m[2]) : null
  if (!isInt(min) || min < 1) return `set ${i + 1}: reps must be like 5 or 8-12.`
  if (max != null && max < min) return `set ${i + 1}: max reps must be ≥ min reps.`
  const v = parseNum(row.value)
  if (v == null) return `set ${i + 1}: enter a load.`
  if (row.load === 'pct_1rm' && (v <= 0 || v > 150)) return `set ${i + 1}: percentage must be 1–150.`
  if (row.load === 'rpe' && (v < 1 || v > 10)) return `set ${i + 1}: RPE must be 1–10.`
  if (row.load === 'rir' && (v < 0 || v > 10)) return `set ${i + 1}: RIR must be 0–10.`
  return {
    rep_min: min,
    rep_max: max,
    set_type: row.reps.trim().endsWith('+') ? 'amrap' : row.type,
    progression_type: row.load,
    target_pct_1rm: row.load === 'pct_1rm' ? v / 100 : null,
    target_rpe: row.load === 'rpe' ? v : null,
    target_rir: row.load === 'rir' ? v : null,
  }
}

/** Validate and convert. Returns the body, or an error message for the first problem. */
export function toInput(d: ProgramDraft, units: Units): ProgramInput | string {
  if (!d.name.trim()) return 'Give the program a name.'
  const weeks: ProgramInput['weeks'] = []
  for (const [wi, w] of d.weeks.entries()) {
    const days = []
    for (const [di, day] of w.days.entries()) {
      const where = `Week ${wi + 1}, day ${di + 1}`
      if (!day.rx.length) return `${where}: add at least one exercise.`
      const prescriptions: PrescriptionInput[] = []
      for (const r of day.rx) {
        const name = r.exercise.trim()
        if (!name) return `${where}: an exercise has no name.`
        const rest = r.restSec.trim() ? parseNum(r.restSec) : null
        let amrap_rule: AmrapRule | null = null
        if (r.progression !== 'staged' && r.amrapMode !== 'off') {
          if (!amrapModes(r).includes(r.amrapMode)) {
            return `${where}, ${name}: AMRAP progression needs an AMRAP set${r.amrapMode === 'tm' ? ' and % of TM loads' : ' and linear progression'}.`
          }
          const tiers = parseTiers(r, units)
          if (typeof tiers === 'string') return `${where}, ${name}: ${tiers}`
          amrap_rule = { mode: r.amrapMode, tiers }
        }
        const common = { exercise: name, rest_sec: rest != null ? Math.round(rest) : null, notes: r.notes || null, amrap_rule }
        if (r.progression === 'staged') {
          if (!r.stagedStages.length) return `${where}, ${name}: add at least one stage.`
          const stages: StagedRule['stages'] = []
          for (const [i, st] of r.stagedStages.entries()) {
            const sets = parseNum(st.sets)
            const reps = parseNum(st.reps)
            if (!isInt(sets) || sets < 1 || sets > 20) return `${where}, ${name}: stage ${i + 1} sets must be 1–20.`
            if (!isInt(reps) || reps < 1 || reps > 100) return `${where}, ${name}: stage ${i + 1} reps must be 1–100.`
            stages.push({ sets, reps, amrap: st.amrap })
          }
          const inc = parseNum(r.stagedIncrement)
          if (inc == null || inc <= 0) return `${where}, ${name}: enter an increment > 0.`
          const startValue = parseNum(r.stagedStartValue)
          let start_pct_1rm: number | null = null
          let start_weight_kg: number | null = null
          if (r.stagedStartMode === 'tm') {
            if (startValue == null || startValue <= 0 || startValue > 150) return `${where}, ${name}: starting % of TM must be 1–150.`
            start_pct_1rm = startValue / 100
          } else {
            if (startValue == null || startValue < 0) return `${where}, ${name}: enter a starting weight.`
            start_weight_kg = Math.round(toKg(startValue, units) * 100) / 100
          }
          let reset_add_kg: number | null = null
          if (r.stagedReset === 'add') {
            const add = parseNum(r.stagedResetAdd)
            if (add == null || add <= 0) return `${where}, ${name}: enter the reset weight increase.`
            reset_add_kg = Math.round(toKg(add, units) * 100) / 100
          }
          let amrap_target_reps: number | null = null
          if (r.stagedAmrapTarget.trim()) {
            const n = parseNum(r.stagedAmrapTarget)
            if (!isInt(n) || n < 1 || n > 100) return `${where}, ${name}: AMRAP target reps must be 1–100.`
            amrap_target_reps = n
          }
          let fail_deload_pct: number | null = null
          if (r.stagedFailDeload.trim()) {
            const n = parseNum(r.stagedFailDeload)
            if (n == null || n <= 0 || n >= 100) return `${where}, ${name}: failure deload % must be 1–99.`
            fail_deload_pct = n / 100
          }
          const first = stages[0]
          prescriptions.push({
            ...common,
            sets_count: first.sets,
            rep_min: first.reps,
            rep_max: null,
            set_type: first.amrap ? 'amrap' : 'working',
            progression_type: 'staged',
            increment_kg: Math.round(toKg(inc, units) * 100) / 100,
            staged_rule: {
              stages,
              increment_kg: Math.round(toKg(inc, units) * 100) / 100,
              start_pct_1rm,
              start_weight_kg,
              reset: r.stagedReset,
              reset_add_kg,
              amrap_target_reps,
              fail_deload_pct,
            },
          })
          continue
        }
        if (r.mode === 'custom') {
          if (!r.rows.length) return `${where}, ${name}: add at least one set.`
          const sets: PrescriptionSet[] = []
          for (const [i, row] of r.rows.entries()) {
            const s = parseRow(row, i)
            if (typeof s === 'string') return `${where}, ${name}, ${s}`
            sets.push(s)
          }
          prescriptions.push({ ...common, sets })
          continue
        }
        const sets = parseNum(r.sets)
        const repMin = parseNum(r.repMin)
        const repMax = r.repMax.trim() ? parseNum(r.repMax) : null
        const value = parseNum(r.value)
        if (!isInt(sets) || sets < 1) return `${where}, ${name}: sets must be a whole number ≥ 1.`
        if (!isInt(repMin) || repMin < 1) return `${where}, ${name}: reps must be a whole number ≥ 1.`
        if (repMax != null && (!isInt(repMax) || repMax < repMin)) return `${where}, ${name}: max reps must be ≥ min reps.`
        if (r.progression === 'double' && (repMax == null || repMax <= repMin)) return `${where}, ${name}: double progression needs a rep range.`
        const amrapLoad = amrap_rule?.mode === 'load'
        if (!amrapLoad && (value == null || value < 0)) return `${where}, ${name}: enter a ${valueLabel(r.progression, units)} value.`
        if (r.progression === 'rpe' && (value == null || value < 1 || value > 10)) return `${where}, ${name}: RPE must be 1–10.`
        if (r.progression === 'pct_1rm' && (value == null || value <= 0 || value > 150)) return `${where}, ${name}: percentage must be 1–150.`
        if (!amrapLoad && (r.progression === 'linear' || r.progression === 'double') && (value ?? 0) <= 0) return `${where}, ${name}: increment must be > 0.`
        prescriptions.push({
          ...common,
          sets_count: sets,
          rep_min: repMin,
          rep_max: repMax,
          set_type: r.setType,
          progression_type: r.progression,
          target_rpe: r.progression === 'rpe' ? value : null,
          target_rir: r.progression === 'rir' ? value : null,
          target_pct_1rm: r.progression === 'pct_1rm' && value != null ? value / 100 : null,
          increment_kg:
            (r.progression === 'linear' || r.progression === 'double') && value != null && !amrapLoad
              ? Math.round(toKg(value, units) * 100) / 100
              : null,
          ...(r.progression === 'double' ? { double_trigger: r.doubleTrigger } : {}),
        })
      }
      days.push({ title: day.title.trim() || null, prescriptions })
    }
    weeks.push({ days })
  }
  return { name: d.name.trim(), description: d.description.trim() || null, repeat: !!d.repeat, weeks }
}
