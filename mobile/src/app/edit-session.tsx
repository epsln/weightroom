import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { Alert, ScrollView, View } from 'react-native'
import { normalizeServer } from '@/lib/api'
import { fmtWeight, parseNum, toKg } from '@/lib/format'
import { errorMessage, mutate, useProfile, useQuery } from '@/lib/local'
import { replaceUpload } from '@/lib/queue'
import { sessionDetail } from '@/lib/repo/stats'
import { saveWorkout } from '@/lib/repo/workouts'
import { scalar } from '@/lib/repo/sql'
import type { WorkoutUpload } from '@/lib/types'
import { Button, Card, Field, T, styles } from '@/components/ui'

export default function EditSession() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const router = useRouter()
  const { units } = useProfile()
  const { data: detail, error } = useQuery((db) => sessionDetail(db, id), [id])
  const [form, setForm] = useState<{ id: string; body: WorkoutUpload; weights: Record<string, string>; reps: Record<string, string>; rpes: Record<string, string>; rirs: Record<string, string> } | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string>()

  if (error) return <View style={styles.content}><T style={styles.error}>{error}</T></View>
  if (!detail) return <View style={styles.content}><T muted>Loading…</T></View>
  if (detail.source !== 'companion') return <View style={styles.content}><T>Imported workouts are read-only.</T></View>
  const initial: WorkoutUpload = {
    finished_at: detail.finished_at.replace(' ', 'T'), title: detail.title, notes: detail.notes,
    program: detail.program, duration_sec: detail.duration_sec,
    exercises: detail.exercises.map((ex) => ({ name: ex.exercise, sets: ex.sets.map((s) => ({
      weight_kg: s.weight_kg, reps: s.reps, rpe: s.rpe, rir: s.rir, set_type: s.set_type,
      target_reps: s.target_reps, target_weight_kg: s.target_weight_kg,
    })) })),
  }
  const body = form?.id === id ? form.body : initial
  const change = (fn: (value: WorkoutUpload) => WorkoutUpload) => setForm({ id, body: fn(body), weights: form?.id === id ? form.weights : {}, reps: form?.id === id ? form.reps : {}, rpes: form?.id === id ? form.rpes : {}, rirs: form?.id === id ? form.rirs : {} })
  const editNumber = (kind: 'weights' | 'reps' | 'rpes' | 'rirs', key: string, value: string) => {
    setForm({ id, body, weights: form?.id === id ? { ...form.weights } : {}, reps: form?.id === id ? { ...form.reps } : {}, rpes: form?.id === id ? { ...form.rpes } : {}, rirs: form?.id === id ? { ...form.rirs } : {}, [kind]: { ...(form?.id === id ? form[kind] : {}), [key]: value } })
  }
  const removeSet = (i: number, j: number) => {
    const updated = body.exercises.map((ex, index) => index === i ? {
      ...ex,
      sets: ex.sets.filter((_, n) => n !== j).map((set, n) => {
        const old = n < j ? n : n + 1
        const key = `${i}/${old}`
        return { ...set,
          weight_kg: form?.weights[key] == null ? set.weight_kg : toKg(parseNum(form.weights[key]) ?? NaN, units),
          reps: form?.reps[key] == null ? set.reps : Number(form.reps[key]),
          rpe: form?.rpes[key] == null ? set.rpe : form.rpes[key] ? Number(form.rpes[key]) : null,
          rir: form?.rirs[key] == null ? set.rir : form.rirs[key] ? Number(form.rirs[key]) : null,
        }
      }),
    } : ex)
    setForm({ id, body: { ...body, exercises: updated }, weights: {}, reps: {}, rpes: {}, rirs: {} })
  }
  const editExercise = (index: number, fn: (ex: WorkoutUpload['exercises'][number]) => WorkoutUpload['exercises'][number] | null) =>
    change((b) => ({ ...b, exercises: b.exercises.flatMap((ex, i) => {
      if (i !== index) return [ex]
      const next = fn(ex)
      return next ? [next] : []
    }) }))
  const save = async () => {
    setSaving(true)
    setMessage(undefined)
    try {
      const corrected: WorkoutUpload = { ...body, exercises: body.exercises.map((ex, i) => ({ ...ex, sets: ex.sets.map((set, j) => {
        const key = `${i}/${j}`
        const weight = form?.weights[key] == null ? set.weight_kg : toKg(parseNum(form.weights[key]) ?? NaN, units)
        const reps = form?.reps[key] == null ? set.reps : parseNum(form.reps[key])
        const rpe = form?.rpes[key] == null ? set.rpe : form.rpes[key] ? parseNum(form.rpes[key]) : null
        const rir = form?.rirs[key] == null ? set.rir : form.rirs[key] ? parseNum(form.rirs[key]) : null
        if (reps == null || !Number.isInteger(reps) || reps < 1 || !Number.isFinite(weight) || weight < 0 || (rpe != null && (rpe < 1 || rpe > 10)) || (rir != null && (rir < 0 || rir > 10))) throw new Error(`Exercise ${i + 1}, set ${j + 1}: enter valid weight, reps and effort.`)
        return { ...set, weight_kg: weight, reps, rpe, rir }
      }) })) }
      const destination = await mutate(async (db) => {
        const owner = await scalar<string>(db, 'SELECT upload_destination FROM sessions WHERE id = ?', [id])
        await saveWorkout(db, id, corrected)
        return owner
      })
      if (destination) await replaceUpload(id, { ...corrected, enrollment_id: null, program_day_id: null }, normalizeServer(destination))
      router.back()
    } catch (e) {
      setMessage(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: 'Edit workout' }} />
      <T small muted>Changes to this workout will not advance the program again.</T>
      <Field label="Title" value={body.title ?? ''} onChangeText={(title) => change((b) => ({ ...b, title }))} />
      <Field label="Finished at (YYYY-MM-DDTHH:MM:SS)" value={body.finished_at} onChangeText={(finished_at) => change((b) => ({ ...b, finished_at }))} />
      <Field label="Notes" value={body.notes ?? ''} multiline onChangeText={(notes) => change((b) => ({ ...b, notes }))} />
      {body.exercises.map((ex, i) => (
        <Card key={i}>
          <Field label={`Exercise ${i + 1}`} value={ex.name} onChangeText={(name) => editExercise(i, (e) => ({ ...e, name }))} />
          {ex.sets.map((set, j) => {
            return <View key={j}>
              <T small muted>Set {j + 1}</T>
              <Field label={`Weight (${units})`} value={form?.weights[`${i}/${j}`] ?? fmtWeight(set.weight_kg, units)} keyboardType="decimal-pad" onChangeText={(v) => editNumber('weights', `${i}/${j}`, v)} />
              <Field label="Reps" value={form?.reps[`${i}/${j}`] ?? String(set.reps)} keyboardType="number-pad" onChangeText={(v) => editNumber('reps', `${i}/${j}`, v)} />
              <Field label="RPE" value={form?.rpes[`${i}/${j}`] ?? (set.rpe == null ? '' : String(set.rpe))} keyboardType="decimal-pad" onChangeText={(v) => editNumber('rpes', `${i}/${j}`, v)} />
              <Field label="RIR" value={form?.rirs[`${i}/${j}`] ?? (set.rir == null ? '' : String(set.rir))} keyboardType="decimal-pad" onChangeText={(v) => editNumber('rirs', `${i}/${j}`, v)} />
              <Button variant="ghost" title="Remove set" onPress={() => removeSet(i, j)} />
            </View>
          })}
          <Button variant="ghost" title="Add set" onPress={() => editExercise(i, (e) => ({ ...e, sets: [...e.sets, { weight_kg: 0, reps: 1 }] }))} />
          <Button variant="ghost" title="Remove exercise" onPress={() => editExercise(i, () => null)} />
        </Card>
      ))}
      <Button variant="ghost" title="Add exercise" onPress={() => change((b) => ({ ...b, exercises: [...b.exercises, { name: '', sets: [{ weight_kg: 0, reps: 1 }] }] }))} />
      {message && <T style={styles.error}>{message}</T>}
      <Button title="Save changes" loading={saving} onPress={save} />
      <Button variant="ghost" title="Cancel" onPress={() => Alert.alert('Discard changes?', undefined, [{ text: 'Keep editing', style: 'cancel' }, { text: 'Discard', onPress: () => router.back() }])} />
    </ScrollView>
  )
}
