import { useKeepAwake } from 'expo-keep-awake'
import { Stack, useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Alert, KeyboardAvoidingView, Platform, ScrollView, TextInput, View } from 'react-native'
import { useApi } from '@/lib/auth'
import { fmtDuration } from '@/lib/format'
import { enqueue, flush } from '@/lib/queue'
import { useStore, useStoreLoaded } from '@/lib/store'
import { stopRest } from '@/lib/timer'
import { doneCount, draftStore, nextStore, toUpload } from '@/lib/workout'
import { ExerciseCard } from '@/components/ExerciseCard'
import { RestBar } from '@/components/RestBar'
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
  const api = useApi()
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
          // Queue first so the workout is safe on disk before the draft is cleared.
          enqueue(draft.id, toUpload(draft, new Date()))
          draftStore.set(null)
          // The server advances the program on upload; don't offer the same day again meanwhile.
          if (draft.enrollmentId != null) nextStore.set(null)
          void stopRest()
          void flush(api)
        },
      },
    ])
  }

  const discardWorkout = () =>
    Alert.alert('Discard workout?', 'All sets from this workout will be lost.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Discard',
        style: 'destructive',
        onPress: () => {
          draftStore.set(null)
          void stopRest()
        },
      },
    ])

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
          <Button title={`Finish · ${done} sets`} onPress={finish} />
          <Button variant="danger" title="Discard workout" onPress={discardWorkout} />
        </ScrollView>
      </KeyboardAvoidingView>
      <RestBar />
    </View>
  )
}
