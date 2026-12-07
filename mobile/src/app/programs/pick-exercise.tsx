import { useRouter } from 'expo-router'
import { useMemo, useState } from 'react'
import { FlatList, Pressable, View } from 'react-native'
import { useQuery } from '@/lib/local'
import { exercisePick } from '@/lib/pickers'
import { listLibrary } from '@/lib/repo/exercises'
import { matchScore, norm } from '@/lib/search'
import { Card, Field, T, styles } from '@/components/ui'

export default function PickExercise() {
  const router = useRouter()
  const { data, error: err, loading } = useQuery(listLibrary, [])
  const library = useMemo(() => data ?? [], [data])
  const [q, setQ] = useState('')

  const list = useMemo(() => {
    const scored = library.flatMap((e) => {
      const s = matchScore(e.name, q)
      return s == null ? [] : [{ e, s }]
    })
    // Stable: library order is already "most used first".
    return scored.sort((a, b) => a.s - b.s).map((x) => x.e)
  }, [library, q])
  const exact = library.some((e) => norm(e.name) === norm(q))

  const choose = (name: string) => {
    exercisePick.resolve(name.trim())
    router.back()
  }

  const addNew = q.trim() && !exact ? (
    <Pressable onPress={() => choose(q)}>
      <Card style={{ marginTop: 10 }}>
        <T>+ Create new exercise “{q.trim()}”</T>
        {list.length > 0 && <T small muted>Check the matches above first to avoid duplicates.</T>}
      </Card>
    </Pressable>
  ) : undefined

  return (
    <View style={styles.screen}>
      <View style={{ padding: 16, paddingBottom: 0 }}>
        <Field value={q} onChangeText={setQ} placeholder="Search, e.g. bench barbell" autoFocus autoCorrect={false}
          returnKeyType="done" onSubmitEditing={() => q.trim() && choose(list[0]?.name ?? q)} />
      </View>
      <FlatList
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        data={list}
        keyExtractor={(e) => String(e.id)}
        ListHeaderComponent={err ? <T style={styles.error}>{err}</T> : undefined}
        renderItem={({ item }) => (
          <Pressable onPress={() => choose(item.name)} style={({ pressed }) => [{ paddingVertical: 10 }, pressed && { opacity: 0.6 }]}>
            <T>{item.name}</T>
            <T small muted>
              {item.lift ? `${item.lift} · ` : ''}
              {item.sets} sets{item.training_max_kg ? ' · TM set' : ''}
            </T>
          </Pressable>
        )}
        ListEmptyComponent={
          loading && !library.length ? <T muted>Loading…</T> : !q.trim() ? <T muted>No exercises yet. Type a name to add one.</T> : undefined
        }
        ListFooterComponent={addNew}
      />
    </View>
  )
}
