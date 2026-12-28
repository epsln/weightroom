import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import type { LibraryExercise, SetType, Units } from '@/lib/api'
import { errorMessage, mutate, query, useProfile } from '@/lib/local'
import { listLibrary } from '@/lib/repo/exercises'
import { getProgram, saveProgram } from '@/lib/repo/programs'
import {
  PRESETS,
  PROGRESSIONS,
  SET_LOADS,
  DOUBLE_TRIGGERS,
  amrapModes,
  defaultTiers,
  withPreset,
  cloneDays,
  defaultLoadValue,
  defaultValue,
  fromProgram,
  fromRows,
  key,
  newDay,
  newProgramDraft,
  newRow,
  newRx,
  toInput,
  toRows,
  valueLabel,
  type DayDraft,
  type ProgramDraft,
  type RxDraft,
  type SetRowDraft,
  type StageDraft,
} from '@/lib/programs'
import { exercisePick, presetPick } from '@/lib/pickers'
import { Button, Card, Chip, ChoiceSheet, Field, T, colors, styles } from '@/components/ui'

const opt = <V,>(v: V | null): V[] => (v ? [v] : [])
const TYPE_CYCLE: SetType[] = ['working', 'amrap', 'dropset']
const TYPE_SHORT: Record<SetType, string> = { working: '', amrap: 'AMRAP', dropset: 'DROP' }

export default function ProgramBuilder() {
  const { id } = useLocalSearchParams<{ id?: string }>()
  const profile = useProfile()
  const units = profile.units
  const router = useRouter()
  const [draft, setDraft] = useState<ProgramDraft | null>(id ? null : newProgramDraft())
  const [library, setLibrary] = useState<LibraryExercise[]>([])
  const [week, setWeek] = useState(0)
  const [day, setDay] = useState(0)
  const [err, setErr] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [placement, setPlacement] = useState<'week' | 'day' | null>(null)

  useEffect(() => {
    if (!profile.loaded) return
    query(listLibrary).then(setLibrary, () => {})
    if (id) {
      query((db) => getProgram(db, id)).then(
        (p) => (p ? setDraft(fromProgram(p, units)) : setErr('Program not found.')),
        (e) => setErr(errorMessage(e)),
      )
    }
  }, [id, units, profile.loaded])

  if (!draft) return <View style={styles.screen}>{err && <T style={[styles.error, { padding: 16 }]}>{err}</T>}</View>

  const wi = Math.min(week, draft.weeks.length - 1)
  const days = draft.weeks[wi].days
  const di = Math.min(day, days.length - 1)
  const current = days[di]

  const set = (fn: (d: ProgramDraft) => ProgramDraft) => setDraft((d) => (d ? fn(d) : d))
  const setWeekDays = (fn: (days: DayDraft[]) => DayDraft[]) =>
    set((p) => ({ ...p, weeks: p.weeks.map((w, i) => (i === wi ? { ...w, days: fn(w.days) } : w)) }))
  const setCurrentDay = (fn: (d: DayDraft) => DayDraft) => setWeekDays((ds) => ds.map((d, j) => (j === di ? fn(d) : d)))
  const setRx = (rk: string, fn: (r: RxDraft) => RxDraft | null) =>
    setCurrentDay((d) => ({ ...d, rx: d.rx.flatMap((r) => (r.key !== rk ? [r] : opt(fn(r)))) }))
  const moveRx = (rk: string, delta: -1 | 1) =>
    setCurrentDay((d) => {
      const i = d.rx.findIndex((r) => r.key === rk)
      const j = i + delta
      if (i < 0 || j < 0 || j >= d.rx.length) return d
      const rx = [...d.rx]
      ;[rx[i], rx[j]] = [rx[j], rx[i]]
      return { ...d, rx }
    })

  const addWeek = (copy: boolean) => {
    set((p) => ({ ...p, weeks: [...p.weeks.slice(0, wi + 1), { key: key(), days: copy ? cloneDays(days) : [newDay()] }, ...p.weeks.slice(wi + 1)] }))
    setWeek(wi + 1)
    setDay(copy ? di : 0)
  }
  const removeWeek = () =>
    Alert.alert(`Remove week ${wi + 1}?`, undefined, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          set((p) => ({ ...p, weeks: p.weeks.filter((_, i) => i !== wi) }))
          setWeek(Math.max(0, wi - 1))
        },
      },
    ])
  const addDay = (copy: boolean) => {
    setWeekDays((ds) => [...ds.slice(0, di + 1), copy ? cloneDays([current])[0] : newDay(), ...ds.slice(di + 1)])
    setDay(di + 1)
  }
  const moveWeek = (delta: -1 | 1) => {
    const destination = wi + delta
    set((p) => {
      const weeks = [...p.weeks]
      ;[weeks[wi], weeks[destination]] = [weeks[destination], weeks[wi]]
      return { ...p, weeks }
    })
    setWeek(destination)
  }
  const placeWeek = (destination: number) => {
    set((p) => {
      const weeks = [...p.weeks]
      weeks.splice(destination, 0, weeks.splice(wi, 1)[0])
      return { ...p, weeks }
    })
    setWeek(destination)
  }
  const placeDay = (destination: number) => {
    setWeekDays((ds) => {
      const next = [...ds]
      next.splice(destination, 0, next.splice(di, 1)[0])
      return next
    })
    setDay(destination)
  }
  const moveDay = (delta: -1 | 1) => {
    const destination = di + delta
    setWeekDays((ds) => {
      const next = [...ds]
      ;[next[di], next[destination]] = [next[destination], next[di]]
      return next
    })
    setDay(destination)
  }
  const removeDay = () =>
    Alert.alert(`Remove day ${di + 1}?`, undefined, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () => {
          setWeekDays((ds) => ds.filter((_, j) => j !== di))
          setDay(Math.max(0, di - 1))
        },
      },
    ])

  /** Open the exercise picker to add an exercise (no key) or swap one. */
  const openPicker = (rxKey?: string) => {
    exercisePick.open((name) => {
      if (rxKey) setRx(rxKey, (r) => ({ ...r, exercise: name }))
      else setCurrentDay((d) => ({ ...d, rx: [...d.rx, newRx(name, units)] }))
    })
    router.push('/programs/pick-exercise')
  }
  const openPresets = (rxKey: string) => {
    presetPick.open(({ presetId, load }) => {
      const p = PRESETS.find((x) => x.id === presetId)
      if (p) setRx(rxKey, (r) => withPreset(r, p, load))
    })
    router.push('/programs/presets')
  }

  const save = async () => {
    const body = toInput(draft, units)
    if (typeof body === 'string') {
      setErr(body)
      return
    }
    setSaving(true)
    setErr(undefined)
    try {
      const saved = await mutate((db) => saveProgram(db, body, id || undefined, draft.weeks.map((w) => w.days.map((d) => d.id))))
      if (id) router.back()
      else router.replace({ pathname: '/programs/[id]', params: { id: saved } })
    } catch (e) {
      setErr(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const cancel = () =>
    Alert.alert('Discard changes?', undefined, [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => router.back() },
    ])

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.screen}>
      {placement && (
        <ChoiceSheet
          title={`Move ${placement} to position`}
          options={Array.from({ length: placement === 'week' ? draft.weeks.length : days.length }, (_, position) => String(position + 1))}
          onPick={(position) => {
            if (placement === 'week') placeWeek(position)
            else placeDay(position)
            setPlacement(null)
          }}
          onClose={() => setPlacement(null)}
        />
      )}
      <Stack.Screen
        options={{
          title: id ? 'Edit program' : 'New program',
          headerLeft: () => <Pressable onPress={cancel} hitSlop={8}><Text style={{ color: colors.accent, fontSize: 16 }}>Cancel</Text></Pressable>,
          headerRight: () => <Pressable onPress={save} hitSlop={8} disabled={saving}><Text style={{ color: colors.accent, fontSize: 16, fontWeight: '600' }}>{saving ? 'Saving…' : 'Save'}</Text></Pressable>,
        }}
      />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Field label="Name" value={draft.name} onChangeText={(name) => set((p) => ({ ...p, name }))} maxLength={120} placeholder="e.g. 5/3/1 BBB" />
        <Field label="Description" value={draft.description} onChangeText={(description) => set((p) => ({ ...p, description }))} multiline maxLength={2000} />
        <View style={styles.row}>
          <Text style={styles.label}>Repeat program</Text>
          <Chip label="Repeats continuously" active={draft.repeat} onPress={() => set((p) => ({ ...p, repeat: !p.repeat }))} />
        </View>
        {draft.repeat && <T small muted>After the last day it loops back to week 1, day 1. Automatic progression applies every session.</T>}

        <View style={{ gap: 6 }}>
          <Text style={styles.label}>Week</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.tabs}>
            {draft.weeks.map((w, i) => (
              <Chip key={w.key} label={`W${i + 1}`} active={i === wi} onPress={() => { setWeek(i); setDay(0) }} />
            ))}
            <Chip label="+ New" onPress={() => addWeek(false)} />
          </ScrollView>
          <View style={styles.row}>
            <SmallAction label={`Copy W${wi + 1}`} onPress={() => addWeek(true)} />
            {wi > 0 && <SmallAction label="Move week left" onPress={() => moveWeek(-1)} />}
            {wi < draft.weeks.length - 1 && <SmallAction label="Move week right" onPress={() => moveWeek(1)} />}
            {draft.weeks.length > 2 && <SmallAction label="Place week…" onPress={() => setPlacement('week')} />}
            {draft.weeks.length > 1 && <SmallAction label="Remove week" danger onPress={removeWeek} />}
          </View>
        </View>

        <View style={{ gap: 6 }}>
          <Text style={styles.label}>Day</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.tabs}>
            {days.map((d, j) => (
              <Chip key={d.key} label={d.title.trim() ? `D${j + 1} · ${d.title.trim()}` : `D${j + 1}`} active={j === di} onPress={() => setDay(j)} />
            ))}
            <Chip label="+ New" onPress={() => addDay(false)} />
          </ScrollView>
          <View style={styles.row}>
            <SmallAction label="Duplicate day" onPress={() => addDay(true)} />
            {di > 0 && <SmallAction label="Move day left" onPress={() => moveDay(-1)} />}
            {di < days.length - 1 && <SmallAction label="Move day right" onPress={() => moveDay(1)} />}
            {days.length > 2 && <SmallAction label="Place day…" onPress={() => setPlacement('day')} />}
            {days.length > 1 && <SmallAction label="Remove day" danger onPress={removeDay} />}
          </View>
        </View>

        <Field placeholder={`Day title (optional), e.g. Squat day`} value={current.title}
          onChangeText={(title) => setCurrentDay((d) => ({ ...d, title }))} maxLength={120} />

        {current.rx.map((r, i) => (
          <RxEditor
            key={r.key}
            rx={r}
            units={units}
            tm={library.find((e) => e.name.toLowerCase() === r.exercise.trim().toLowerCase())?.training_max_kg ?? null}
            first={i === 0}
            last={i === current.rx.length - 1}
            onChange={(fn) => setRx(r.key, fn)}
            onMove={(delta) => moveRx(r.key, delta)}
            onSwap={() => openPicker(r.key)}
            onPresets={() => openPresets(r.key)}
          />
        ))}
        {current.rx.length === 0 && <T muted>No exercises on this day yet.</T>}
        <Button variant="ghost" title="+ Add exercise" onPress={() => openPicker()} />
        {err && <T style={styles.error}>{err}</T>}
        <Button title="Save program" loading={saving} onPress={save} />
      </ScrollView>

    </KeyboardAvoidingView>
  )
}

function SmallAction({ label, onPress, danger }: { label: string; onPress: () => void; danger?: boolean }) {
  return (
    <Pressable onPress={onPress} hitSlop={6} style={({ pressed }) => [{ paddingVertical: 4, paddingRight: 12 }, pressed && { opacity: 0.6 }]}>
      <Text style={{ color: danger ? colors.danger : colors.accent, fontSize: 13 }}>{label}</Text>
    </Pressable>
  )
}

function RxEditor({ rx, units, tm, first, last, onChange, onMove, onSwap, onPresets }: {
  rx: RxDraft
  units: Units
  tm: number | null
  first: boolean
  last: boolean
  onChange: (fn: (r: RxDraft) => RxDraft | null) => void
  onMove: (delta: -1 | 1) => void
  onSwap: () => void
  onPresets: () => void
}) {
  const upd = (patch: Partial<RxDraft>) => onChange((r) => ({ ...r, ...patch }))
  const setRow = (k: string, fn: (r: SetRowDraft) => SetRowDraft | null) =>
    onChange((r) => ({ ...r, rows: r.rows.flatMap((x) => (x.key !== k ? [x] : opt(fn(x)))) }))
  const modes = amrapModes(rx)
  const amrapLoad = rx.amrapMode === 'load' && modes.includes('load')
  const usesTm = rx.progression === 'staged' ? rx.stagedStartMode === 'tm' : rx.mode === 'custom' ? rx.rows.some((x) => x.load === 'pct_1rm') : rx.progression === 'pct_1rm'

  const remove = () =>
    Alert.alert(`Remove ${rx.exercise || 'exercise'}?`, undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => onChange(() => null) },
    ])

  return (
    <Card>
      <View style={styles.row}>
        <Pressable onPress={onSwap} style={{ flex: 1 }} accessibilityHint="Change exercise">
          <T style={styles.h2}>{rx.exercise || 'Pick an exercise'}</T>
        </Pressable>
        {!first && <IconBtn label="↑" onPress={() => onMove(-1)} />}
        {!last && <IconBtn label="↓" onPress={() => onMove(1)} />}
        <IconBtn label="×" danger onPress={remove} />
      </View>

      <View style={styles.row}>
        {rx.progression !== 'staged' && (
          <>
            <Chip label="Straight sets" active={rx.mode === 'straight'} onPress={() => rx.mode !== 'straight' && upd(fromRows(rx))} />
            <Chip label="Set by set" active={rx.mode === 'custom'} onPress={() => rx.mode !== 'custom' && upd({ mode: 'custom', rows: rx.rows.length ? rx.rows : toRows(rx) })} />
          </>
        )}
        <View style={{ flex: 1 }} />
        <Chip label="Presets" onPress={onPresets} />
      </View>

      {rx.mode === 'straight' ? (
        <>
          {rx.progression !== 'staged' && (
            <View style={styles.row}>
              <Num label="Sets" value={rx.sets} onChange={(sets) => upd({ sets })} />
              <Num label="Reps" value={rx.repMin} onChange={(repMin) => upd({ repMin })} />
              <Num label="Max reps" value={rx.repMax} placeholder="–" onChange={(repMax) => upd({ repMax })} />
            </View>
          )}
          <View style={styles.wrap}>
            {PROGRESSIONS.map((p) => (
              <Chip key={p.type} label={p.label} active={rx.progression === p.type}
                onPress={() => upd({ progression: p.type, value: defaultValue(p.type, units) })} />
            ))}
          </View>
          {rx.progression === 'staged' ? (
            <StagedEditor rx={rx} units={units} onChange={upd} />
          ) : (
            <>
              <View style={[styles.row, { alignItems: 'flex-end' }]}>
                {amrapLoad ? (
                  <View style={{ flex: 1, paddingBottom: 10 }}>
                    <T small muted>Weight set by AMRAP tiers</T>
                  </View>
                ) : (
                  <Num label={valueLabel(rx.progression, units)} value={rx.value} onChange={(value) => upd({ value })} decimal />
                )}
                <View style={[styles.wrap, { flex: 2, paddingBottom: 6 }]}>
                  <Chip label="Straight" active={rx.setType === 'working'} onPress={() => upd({ setType: 'working' })} />
                  <Chip label="Last AMRAP" active={rx.setType === 'amrap'} onPress={() => upd({ setType: 'amrap' })} />
                </View>
              </View>
              {rx.progression === 'double' && (
                <View style={{ gap: 6 }}>
                  <Text style={styles.label}>Add weight when</Text>
                  <View style={styles.wrap}>
                    {DOUBLE_TRIGGERS.map((t) => (
                      <Chip key={t.type} label={t.label} active={rx.doubleTrigger === t.type} onPress={() => upd({ doubleTrigger: t.type })} />
                    ))}
                  </View>
                  <T small muted>{DOUBLE_TRIGGERS.find((t) => t.type === rx.doubleTrigger)?.help} Use Reps and Max reps for the range, e.g. 8 and 12.</T>
                </View>
              )}
            </>
          )}
        </>
      ) : (
        <View style={{ gap: 6 }}>
          <View style={styles.row}>
            <Text style={[s.head, s.cIdx]}>Set</Text>
            <Text style={[s.head, s.cReps]}>Reps</Text>
            <Text style={[s.head, s.cLoad]}>Load</Text>
            <Text style={[s.head, s.cVal]}>Value</Text>
            <View style={s.cDel} />
          </View>
          {rx.rows.map((row, i) => (
            <View key={row.key} style={styles.row}>
              <Pressable
                style={s.cIdx}
                onPress={() => setRow(row.key, (x) => ({ ...x, type: TYPE_CYCLE[(TYPE_CYCLE.indexOf(x.type) + 1) % TYPE_CYCLE.length] }))}
                accessibilityHint="Tap to switch between working, AMRAP and drop set"
              >
                <Text style={s.idx}>{i + 1}</Text>
                {row.type !== 'working' && <Text style={s.tag}>{TYPE_SHORT[row.type]}</Text>}
              </Pressable>
              <TextInput style={[styles.input, s.cell, s.cReps]} value={row.reps} onChangeText={(reps) => setRow(row.key, (x) => ({ ...x, reps }))}
                keyboardType="numbers-and-punctuation" placeholder="5" placeholderTextColor={colors.muted} selectTextOnFocus />
              <Pressable
                style={[s.cLoad, s.loadBtn]}
                onPress={() =>
                  setRow(row.key, (x) => {
                    const next = SET_LOADS[(SET_LOADS.findIndex((l) => l.type === x.load) + 1) % SET_LOADS.length].type
                    return { ...x, load: next, value: defaultLoadValue(next) }
                  })
                }
              >
                <Text style={{ color: colors.accent, fontWeight: '600' }}>{SET_LOADS.find((l) => l.type === row.load)?.label}</Text>
              </Pressable>
              <TextInput style={[styles.input, s.cell, s.cVal]} value={row.value} onChangeText={(value) => setRow(row.key, (x) => ({ ...x, value }))}
                keyboardType="decimal-pad" selectTextOnFocus />
              <Pressable style={s.cDel} onPress={() => setRow(row.key, () => null)} hitSlop={6} accessibilityLabel={`Remove set ${i + 1}`}>
                <Text style={{ color: colors.danger, fontSize: 18 }}>×</Text>
              </Pressable>
            </View>
          ))}
          <View style={styles.row}>
            <SmallAction label="+ Set" onPress={() => onChange((r) => ({ ...r, rows: [...r.rows, newRow(r.rows.at(-1))] }))} />
            <SmallAction label="+ Drop set" onPress={() => onChange((r) => ({ ...r, rows: [...r.rows, { ...newRow(r.rows.at(-1)), type: 'dropset' }] }))} />
          </View>
          <T small muted>Tap a set number for AMRAP / drop set. Tap the load to switch % of TM, RPE or RIR.</T>
        </View>
      )}

      {(modes.length > 0 || rx.amrapMode !== 'off') && <AmrapEditor rx={rx} units={units} modes={modes} onChange={upd} />}

      <View style={[styles.row, { alignItems: 'flex-end' }]}>
        <Num label="Rest (s)" value={rx.restSec} onChange={(restSec) => upd({ restSec })} />
        <View style={{ flex: 2 }} />
      </View>
      <Field label="Exercise notes" value={rx.notes} onChangeText={(notes) => upd({ notes })} multiline maxLength={500} />
      {usesTm && !tm && rx.exercise.trim() !== '' && (
        <T small style={{ color: colors.warn }}>No training max for this exercise yet. Set one before starting the program.</T>
      )}
    </Card>
  )
}

function StagedEditor({ rx, units, onChange }: {
  rx: RxDraft
  units: Units
  onChange: (patch: Partial<RxDraft>) => void
}) {
  const setStage = (k: string, patch: Partial<StageDraft> | null) =>
    onChange({ stagedStages: rx.stagedStages.flatMap((st) => (st.key !== k ? [st] : patch ? [{ ...st, ...patch }] : [])) })
  const amrapOnly = rx.stagedAmrapTarget.trim() !== '' || rx.stagedFailDeload.trim() !== ''
  return (
    <View style={s.amrap}>
      <Text style={styles.label}>Stages (automatic rep-scheme progression)</Text>
      <View style={styles.row}>
        <Text style={[s.head, { width: 44 }]}>#</Text>
        <Text style={[s.head, { flex: 1 }]}>Sets</Text>
        <Text style={[s.head, { flex: 1 }]}>Reps</Text>
        <Text style={[s.head, { width: 70 }]}>AMRAP</Text>
        <View style={s.cDel} />
      </View>
      {rx.stagedStages.map((st, i) => (
        <View key={st.key} style={styles.row}>
          <Text style={[s.idx, { width: 44, textAlign: 'center' }]}>{i + 1}</Text>
          <TextInput style={[styles.input, s.cell, { flex: 1 }]} value={st.sets} onChangeText={(sets) => setStage(st.key, { sets })}
            keyboardType="number-pad" selectTextOnFocus />
          <TextInput style={[styles.input, s.cell, { flex: 1 }]} value={st.reps} onChangeText={(reps) => setStage(st.key, { reps })}
            keyboardType="number-pad" selectTextOnFocus />
          <View style={{ width: 70, alignItems: 'center' }}>
            <Chip label={st.amrap ? 'AMRAP' : '—'} active={st.amrap} onPress={() => setStage(st.key, { amrap: !st.amrap })} />
          </View>
          <Pressable style={s.cDel} onPress={() => setStage(st.key, null)} hitSlop={6} accessibilityLabel={`Remove stage ${i + 1}`}>
            <Text style={{ color: colors.danger, fontSize: 18 }}>×</Text>
          </Pressable>
        </View>
      ))}
      <View style={styles.row}>
        <SmallAction
          label="+ Stage"
          onPress={() => {
            const last = rx.stagedStages.at(-1)
            onChange({
              stagedStages: [...rx.stagedStages, {
                key: key(), sets: last?.sets ?? '3', reps: last ? String(Math.max(1, (Number(last.reps) || 5) - 1)) : '5', amrap: last?.amrap ?? false,
              }],
            })
          }}
        />
        <T small muted style={{ flex: 1, alignSelf: 'center' }}>On failure the next stage is used at the same weight.</T>
      </View>
      <View style={styles.row}>
        <Num label={`+ ${units} on success`} value={rx.stagedIncrement} onChange={(stagedIncrement) => onChange({ stagedIncrement })} decimal />
        <Num label={rx.stagedStartMode === 'tm' ? 'Start % of TM' : `Start ${units}`} value={rx.stagedStartValue} onChange={(stagedStartValue) => onChange({ stagedStartValue })} decimal />
      </View>
      <View style={styles.wrap}>
        <Chip label="Start from % of TM" active={rx.stagedStartMode === 'tm'} onPress={() => onChange({ stagedStartMode: 'tm', stagedStartValue: defaultsFor(units, rx.stagedStartMode, 'tm') })} />
        <Chip label={`Start from ${units}`} active={rx.stagedStartMode === 'weight'} onPress={() => onChange({ stagedStartMode: 'weight', stagedStartValue: defaultsFor(units, rx.stagedStartMode, 'weight') })} />
      </View>
      <Text style={styles.label}>After the last stage fails</Text>
      <View style={styles.wrap}>
        <Chip label="Restart at start weight" active={rx.stagedReset === 'restart'} onPress={() => onChange({ stagedReset: 'restart' })} />
        <Chip label={`Restart at cycle start + ${units}`} active={rx.stagedReset === 'add'} onPress={() => onChange({ stagedReset: 'add' })} />
      </View>
      {rx.stagedReset === 'add' && (
        <Num label={`Reset increase (${units})`} value={rx.stagedResetAdd} onChange={(stagedResetAdd) => onChange({ stagedResetAdd })} decimal />
      )}
      <View style={styles.row}>
        <Num label="AMRAP goal (reps)" value={rx.stagedAmrapTarget} placeholder="optional" onChange={(stagedAmrapTarget) => onChange({ stagedAmrapTarget })} />
        <Num label="Fail deload (%)" value={rx.stagedFailDeload} placeholder="optional" onChange={(stagedFailDeload) => onChange({ stagedFailDeload })} />
      </View>
      <T small muted>
        {amrapOnly
          ? 'With an AMRAP goal (e.g. 25), reaching it adds weight; failing the base reps lowers the load by the deload %.'
          : 'Without an AMRAP goal, completing sets × reps adds weight; missing it moves to the next stage.'}
      </T>
    </View>
  )
}

function defaultsFor(units: Units, current: 'tm' | 'weight', next: 'tm' | 'weight'): string {
  if (current === next) return next === 'tm' ? '85' : units === 'lb' ? '45' : '20'
  return next === 'tm' ? '85' : units === 'lb' ? '45' : '20'
}

function AmrapEditor({ rx, units, modes, onChange }: {
  rx: RxDraft
  units: Units
  modes: ('tm' | 'load')[]
  onChange: (patch: Partial<RxDraft>) => void
}) {
  const invalid = rx.amrapMode !== 'off' && !modes.includes(rx.amrapMode)
  const setTier = (k: string, patch: Partial<RxDraft['tiers'][number]> | null) =>
    onChange({ tiers: rx.tiers.flatMap((t) => (t.key !== k ? [t] : patch ? [{ ...t, ...patch }] : [])) })
  return (
    <View style={s.amrap}>
      <Text style={styles.label}>AMRAP progression</Text>
      <View style={styles.wrap}>
        <Chip label="Off" active={rx.amrapMode === 'off'} onPress={() => onChange({ amrapMode: 'off' })} />
        {modes.includes('tm') && <Chip label="Update TM" active={rx.amrapMode === 'tm'} onPress={() => onChange({ amrapMode: 'tm' })} />}
        {modes.includes('load') && <Chip label="Increase load" active={rx.amrapMode === 'load'} onPress={() => onChange({ amrapMode: 'load' })} />}
      </View>
      {invalid && (
        <T small style={{ color: colors.warn }}>
          {rx.amrapMode === 'tm' ? 'Needs an AMRAP set and % of TM loads.' : 'Needs straight sets, linear progression and a last AMRAP set.'}
        </T>
      )}
      {rx.amrapMode !== 'off' && (
        <>
          <T small muted>
            {rx.amrapMode === 'tm'
              ? 'When the workout is saved, the training max moves by the tier matching the reps on the first AMRAP set.'
              : 'Next session: last weight plus the tier matching the reps on the last AMRAP set.'}
          </T>
          <View style={styles.row}>
            <Text style={[s.head, { flex: 1 }]}>AMRAP reps ≥</Text>
            <Text style={[s.head, { flex: 1 }]}>Add ({units})</Text>
            <View style={s.cDel} />
          </View>
          {rx.tiers.map((t) => (
            <View key={t.key} style={styles.row}>
              <TextInput style={[styles.input, s.cell, { flex: 1 }]} value={t.minReps} onChangeText={(minReps) => setTier(t.key, { minReps })}
                keyboardType="number-pad" selectTextOnFocus />
              <TextInput style={[styles.input, s.cell, { flex: 1 }]} value={t.inc} onChangeText={(inc) => setTier(t.key, { inc })}
                keyboardType="numbers-and-punctuation" selectTextOnFocus />
              <Pressable style={s.cDel} onPress={() => setTier(t.key, null)} hitSlop={6} accessibilityLabel="Remove tier">
                <Text style={{ color: colors.danger, fontSize: 18 }}>×</Text>
              </Pressable>
            </View>
          ))}
          <View style={styles.row}>
            <SmallAction
              label="+ Tier"
              onPress={() => {
                const last = rx.tiers.at(-1)
                const min = last ? (Number(last.minReps) || 0) + 2 : 0
                onChange({ tiers: [...rx.tiers, { key: key(), minReps: String(min), inc: last?.inc ?? '0' }] })
              }}
            />
            <SmallAction label="Reset to nSuns" onPress={() => onChange({ tiers: defaultTiers(units) })} />
          </View>
          <T small muted>Negative values lower the weight, e.g. 0 reps → -5.</T>
        </>
      )}
    </View>
  )
}

function IconBtn({ label, onPress, danger }: { label: string; onPress: () => void; danger?: boolean }) {
  return (
    <Pressable onPress={onPress} hitSlop={6} style={({ pressed }) => [s.iconBtn, pressed && { opacity: 0.6 }]}>
      <Text style={{ color: danger ? colors.danger : colors.accent, fontSize: 18 }}>{label}</Text>
    </Pressable>
  )
}

function Num({ label, value, onChange, placeholder, decimal }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; decimal?: boolean }) {
  return (
    <View style={{ flex: 1, gap: 4 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        style={[styles.input, { textAlign: 'center', paddingHorizontal: 4 }]}
        value={value}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        onChangeText={onChange}
        keyboardType={decimal ? 'decimal-pad' : 'number-pad'}
        selectTextOnFocus
      />
    </View>
  )
}

const s = StyleSheet.create({
  tabs: { gap: 6, paddingRight: 16 },
  head: { color: colors.muted, fontSize: 12, textAlign: 'center' },
  cIdx: { width: 44, alignItems: 'center' },
  cReps: { flex: 1 },
  cLoad: { width: 52 },
  cVal: { flex: 1 },
  cDel: { width: 24, alignItems: 'center' },
  cell: { textAlign: 'center', paddingVertical: 8, paddingHorizontal: 4 },
  idx: { color: colors.text, fontWeight: '600', fontSize: 16 },
  tag: { color: colors.warn, fontSize: 9, fontWeight: '700' },
  loadBtn: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, alignItems: 'center', justifyContent: 'center', height: 40 },
  iconBtn: { paddingHorizontal: 6 },
  amrap: { gap: 6, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 },
})
