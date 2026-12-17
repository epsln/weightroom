import { useMemo, useState } from 'react'
import { FlatList, Pressable, View } from 'react-native'
import type { LibraryExercise, TrainingMax } from '@/lib/api'
import { fmtWeight, parseNum, toKg } from '@/lib/format'
import { errorMessage, mutate, useProfile, useQuery } from '@/lib/local'
import { createExercise, deleteTrainingMax, listLibrary, listTrainingMaxes, setTrainingMax } from '@/lib/repo/exercises'
import { updateProfile } from '@/lib/repo/profile'
import type { Sql } from '@/lib/repo/sql'
import { Button, Card, Field, T, colors, styles } from '@/components/ui'

export default function TrainingMaxes() {
  const profile = useProfile()
  const units = profile.units
  const { data } = useQuery(async (db) => ({ tms: await listTrainingMaxes(db), library: await listLibrary(db) }), [])
  const tms = useMemo(() => data?.tms ?? [], [data])
  const library = useMemo(() => data?.library ?? [], [data])
  // Being edited; otherwise the saved plate step is shown.
  const [stepEdit, setStep] = useState<string | null>(null)
  const step = stepEdit ?? fmtWeight(profile.plate_step_kg, units)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [err, setErr] = useState<string>()
  const [creating, setCreating] = useState(false)

  const saveStep = async () => {
    const v = parseNum(step)
    if (v == null || v <= 0) return setErr('Plate step must be a positive number.')
    try {
      await mutate((db) => updateProfile(db, { plate_step_kg: Math.round(toKg(v, units) * 1000) / 1000 }))
      setStep(null)
      setErr(undefined)
    } catch (e) {
      setErr(errorMessage(e))
    }
  }

  const byId = useMemo(() => new Map(tms.map((t) => [t.exercise_id, t])), [tms])
  const query = q.trim().toLowerCase()
  const canCreate = query.length > 0 && !library.some((e) => e.name.toLowerCase() === query)
  const create = async () => {
    const name = q.trim()
    if (!name || creating) return
    setCreating(true)
    setErr(undefined)
    try {
      const ex = await mutate((db) => createExercise(db, { name }))
      setQ(ex.name)
      setOpen(ex.id)
    } catch (e) {
      setErr(errorMessage(e))
    } finally {
      setCreating(false)
    }
  }
  // Exercises with a TM first, then mapped lifts, then the rest (only when searching).
  const list = useMemo(() => {
    const items = library.filter((e) => (query ? e.name.toLowerCase().includes(query) : byId.has(e.id) || e.lift))
    return items.sort((a, b) => Number(byId.has(b.id)) - Number(byId.has(a.id)) || Number(!!b.lift) - Number(!!a.lift))
  }, [library, query, byId])

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      data={list}
      keyExtractor={(e) => String(e.id)}
      ListHeaderComponent={
        <View style={{ gap: 10 }}>
          <T small muted>Percentage-based programs use these. Targets are rounded to the plate step.</T>
          <View style={[styles.row, { alignItems: 'flex-end' }]}>
            <View style={{ flex: 1 }}>
              <Field label={`Plate step (${units})`} value={step} onChangeText={setStep} keyboardType="decimal-pad" />
            </View>
            <Button variant="ghost" title="Save" onPress={saveStep} />
          </View>
          <Field value={q} onChangeText={setQ} placeholder="Search all exercises" autoCorrect={false} />
          {canCreate && (
            <Button variant="ghost" title={`Create exercise “${q.trim()}”`} loading={creating} onPress={() => void create()} />
          )}
          {err && <T style={styles.error}>{err}</T>}
        </View>
      }
      renderItem={({ item }) => (
        <TmRow
          key={`${item.id}-${byId.get(item.id)?.weight_kg}`}
          ex={item}
          tm={byId.get(item.id)}
          units={units}
          stepKg={profile.plate_step_kg}
          open={open === item.id}
          onToggle={() => setOpen((o) => (o === item.id ? null : item.id))}
          onError={setErr}
        />
      )}
      ListEmptyComponent={<T muted>{query ? 'No matching exercise.' : 'Search for an exercise to set a training max.'}</T>}
    />
  )
}

function TmRow({ ex, tm, units, stepKg, open, onToggle, onError }: {
  ex: LibraryExercise
  tm?: TrainingMax
  units: 'kg' | 'lb'
  stepKg: number
  open: boolean
  onToggle: () => void
  onError: (e: string | undefined) => void
}) {
  const [value, setValue] = useState(tm ? fmtWeight(tm.weight_kg, units) : '')
  const [pct, setPct] = useState('90')
  const [busy, setBusy] = useState(false)

  const run = async (fn: (db: Sql) => Promise<unknown>) => {
    setBusy(true)
    onError(undefined)
    try {
      await mutate(fn)
    } catch (e) {
      onError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const saveManual = () => {
    const v = parseNum(value)
    if (v == null || v <= 0) return onError('Enter a weight.')
    void run((db) => setTrainingMax(db, ex.id, { weight_kg: Math.round(toKg(v, units) * 100) / 100 }))
  }
  const fromEstimate = () => {
    const p = parseNum(pct)
    if (p == null || p <= 0 || p > 120) return onError('Percentage must be 1–120.')
    void run((db) => setTrainingMax(db, ex.id, { from_estimate: true, pct: p / 100, step_kg: stepKg }))
  }

  return (
    <Card style={{ marginBottom: 10 }}>
      <Pressable onPress={onToggle} style={[styles.row, { justifyContent: 'space-between' }]}>
        <View style={{ flex: 1 }}>
          <T>{ex.name}</T>
          <T small muted>
            {ex.lift ? `${ex.lift} · ` : ''}
            {tm?.estimated_1rm_kg ? `e1RM ${fmtWeight(tm.estimated_1rm_kg, units)} ${units}` : `${ex.sets} sets logged`}
          </T>
        </View>
        <T style={{ color: tm ? colors.text : colors.muted, fontWeight: '600' }}>
          {tm ? `${fmtWeight(tm.weight_kg, units)} ${units}` : 'Set'}
        </T>
      </Pressable>
      {open && (
        <View style={{ gap: 8 }}>
          <View style={[styles.row, { alignItems: 'flex-end' }]}>
            <View style={{ flex: 1 }}>
              <Field label={`Training max (${units})`} value={value} onChangeText={setValue} keyboardType="decimal-pad" />
            </View>
            <Button title="Save" loading={busy} onPress={saveManual} />
          </View>
          <View style={[styles.row, { alignItems: 'flex-end' }]}>
            <View style={{ width: 80 }}>
              <Field label="% of e1RM" value={pct} onChangeText={setPct} keyboardType="decimal-pad" />
            </View>
            <Button variant="ghost" title="Use estimated 1RM" style={{ flex: 1 }} loading={busy} onPress={fromEstimate} />
          </View>
          {tm && (
            <Button variant="ghost" title="Remove training max" onPress={() => void run((db) => deleteTrainingMax(db, ex.id))} />
          )}
        </View>
      )}
    </Card>
  )
}
