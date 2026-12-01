import { useRouter } from 'expo-router'
import { useEffect, useMemo, useState } from 'react'
import { FlatList, Pressable, View } from 'react-native'
import type { ExerciseName } from '@/lib/api'
import { useApi } from '@/lib/auth'
import { persistedStore, useStore } from '@/lib/store'
import { matchScore, norm } from '@/lib/search'
import { addExercise } from '@/lib/workout'
import { Card, Field, T, styles } from '@/components/ui'

/** Last known exercise list, so the picker works offline. */
const exercisesStore = persistedStore<ExerciseName[]>('weightroom.exercises', [])

export default function ExercisePicker() {
  const api = useApi()
  const router = useRouter()
  const known = useStore(exercisesStore)
  const [q, setQ] = useState('')

  useEffect(() => {
    api.exercises().then(exercisesStore.set, () => {})
  }, [api])

  const query = q.trim().toLowerCase()
  const list = useMemo(
    () =>
      known
        .flatMap((e) => {
          const s = matchScore(e.exercise, query)
          return s == null ? [] : [{ e, s }]
        })
        .sort((a, b) => a.s - b.s)
        .map((x) => x.e),
    [known, query],
  )
  const exact = known.some((e) => norm(e.exercise) === norm(query))

  const pick = (name: string) => {
    addExercise(name.trim())
    router.back()
  }

  return (
    <View style={styles.screen}>
      <View style={{ padding: 16, paddingBottom: 0 }}>
        <Field value={q} onChangeText={setQ} placeholder="Search or type a new exercise" autoFocus autoCorrect={false} returnKeyType="done"
          onSubmitEditing={() => q.trim() && pick(list[0]?.exercise ?? q)} />
      </View>
      <FlatList
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        data={list}
        keyExtractor={(e) => e.exercise}
        ListHeaderComponent={
          q.trim() && !exact ? (
            <Pressable onPress={() => pick(q)}>
              <Card style={{ marginBottom: 10 }}>
                <T>+ Add “{q.trim()}”</T>
              </Card>
            </Pressable>
          ) : undefined
        }
        renderItem={({ item }) => (
          <Pressable onPress={() => pick(item.exercise)} style={({ pressed }) => [{ paddingVertical: 12 }, pressed && { opacity: 0.6 }]}>
            <T>{item.exercise}</T>
            <T small muted>
              {item.lift ? `${item.lift} · ` : ''}
              {item.sets} sets
            </T>
          </Pressable>
        )}
      />
    </View>
  )
}
