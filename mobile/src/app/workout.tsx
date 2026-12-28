import { useKeepAwake } from 'expo-keep-awake'
import { Stack, useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Alert, KeyboardAvoidingView, Platform, ScrollView, TextInput, View } from 'react-native'
import { useAuth } from '@/lib/auth'
import { finishWorkout } from '@/lib/finish'
import { fmtDuration, fmtWeight } from '@/lib/format'
import { errorMessage } from '@/lib/local'
import { useStore, useStoreLoaded } from '@/lib/store'
import { doneCount, draftStore } from '@/lib/workout'
import { ExerciseCard } from '@/components/ExerciseCard'
import { RestBar } from '@/components/RestBar'
import { confirmAbandon } from '@/components/ActiveWorkoutBar'
import { Button, Field, T, colors, styles } from '@/components/ui'

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return <T muted>{fmtDuration((now - since) / 1000)}</T>
}

export default function Workout() {
  useKeepAwake()
  const { api, session } = useAuth()
  const [saving, setSaving] = useState(false)
  const router = useRouter()
  const draft = useStore(draftStore)
  const loaded = useStoreLoaded(draftStore)

  useEffect(() => {
    if (loaded && !draft) router.back()
  }, [loaded, draft, router])

  if (!draft) return null
  const done = doneCount(draft)

  const finish = () => {
    if (done === 0) {
      Alert.alert('Nothing to save', 'Check off at least one set, or discard the workout.')
      return
    }
    const unchecked = draft.exercises.reduce((n, e) => n + e.sets.filter((s) => !s.done).length, 0)
    Alert.alert('Finish workout?', `${done} set(s) will be saved.${unchecked ? ` ${unchecked} unchecked set(s) will be dropped.` : ''}`, [
      { text: 'Keep going', style: 'cancel' },
      {
        text: 'Finish',
        onPress: () => {
          setSaving(true)
          finishWorkout(draft, api, session?.server)
            .then((r) => {
              const lines = [
                ...r.tm_changes.map((c) => `${c.exercise}: TM ${fmtWeight(c.from_kg, draft.units)} → ${fmtWeight(c.to_kg, draft.units)} ${draft.units} (${c.reps} reps)`),
                ...r.stage_changes.map((c) => `${c.exercise}: ${c.message}`),
              ]
              if (lines.length) Alert.alert('Program updated', lines.join('\n'))
            })
            .catch((e) => Alert.alert('Could not save the workout', `${errorMessage(e)}\nIt is still in progress.`))
            .finally(() => setSaving(false))
        },
      },
    ])
  }

  return (
    <View style={styles.screen}>
      <Stack.Screen options={{ headerRight: () => <Elapsed since={draft.startedAt} /> }} />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" contentInsetAdjustmentBehavior="automatic">
          <TextInput
            style={[styles.h1, { paddingVertical: 4 }]}
            value={draft.title}
            onChangeText={(title) => draftStore.set((d) => d && { ...d, title })}
            placeholder="Workout name"
            placeholderTextColor={colors.muted}
            maxLength={120}
          />
          {draft.exercises.map((ex, i) => (
            <ExerciseCard key={ex.key} ex={ex} units={draft.units} workoutId={draft.id} index={i} count={draft.exercises.length} />
          ))}
          <Button variant="ghost" title="+ Add exercise" onPress={() => router.push('/exercise-picker')} />
          <Field
            label="Notes"
            value={draft.notes}
            onChangeText={(notes) => draftStore.set((d) => d && { ...d, notes })}
            multiline
            maxLength={2000}
          />
          <Button title={`Finish · ${done} sets`} onPress={finish} loading={saving} />
          <Button variant="danger" title="Abandon workout" onPress={() => confirmAbandon()} />
        </ScrollView>
      </KeyboardAvoidingView>
      <RestBar />
    </View>
  )
}
