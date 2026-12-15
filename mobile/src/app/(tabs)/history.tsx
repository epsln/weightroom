import { useRouter } from 'expo-router'
import { useState } from 'react'
import { FlatList, Pressable, View } from 'react-native'
import { fmtDate, fmtWeight } from '@/lib/format'
import { useProfile, useQuery } from '@/lib/local'
import { listSessions } from '@/lib/repo/stats'
import { Card, Field, T, styles } from '@/components/ui'

const PAGE = 50

export default function History() {
  const { units } = useProfile()
  const router = useRouter()
  const [limit, setLimit] = useState(PAGE)
  const [q, setQ] = useState('')
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  // Everything is on the phone: a filter searches the whole history.
  const { data, error, loading } = useQuery((db) => listSessions(db, words.length ? 100000 : limit, 0), [limit, words.length > 0])
  const items = data?.items ?? []
  const total = data?.total ?? 0

  const shown = words.length
    ? items.filter((s) => {
        const hay = [s.title, s.program, ...s.exercises].filter(Boolean).join(' ').toLowerCase()
        return words.every((w) => hay.includes(w))
      })
    : items

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      data={shown}
      keyExtractor={(s) => s.id}
      keyboardShouldPersistTaps="handled"
      onEndReached={() => items.length < total && setLimit((l) => l + PAGE)}
      onEndReachedThreshold={0.5}
      ListHeaderComponent={
        <View style={{ gap: 8 }}>
          <Field value={q} onChangeText={setQ} placeholder="Filter by exercise, title or program" autoCorrect={false} clearButtonMode="while-editing" />
          <T small muted>
            {total} workout(s){words.length ? ` · ${shown.length} match(es)` : ''}
          </T>
          {error && <T style={styles.error}>{error}</T>}
        </View>
      }
      renderItem={({ item }) => (
        <Pressable onPress={() => router.push({ pathname: '/session/[id]', params: { id: item.id } })}>
          {({ pressed }) => (
            <Card style={pressed && { opacity: 0.7 }}>
              <View style={[styles.row, { justifyContent: 'space-between' }]}>
                <T style={{ fontWeight: '600', flex: 1 }}>{item.title ?? item.program ?? 'Session'}</T>
                <T small muted>{item.source === 'companion' ? 'App' : 'Boostcamp'}</T>
              </View>
              <T small muted>
                {fmtDate(item.date)} · {item.sets} sets · {fmtWeight(item.volume_kg, units)} {units}
              </T>
              <T small>{item.exercises.slice(0, 6).join(', ')}{item.exercises.length > 6 ? '…' : ''}</T>
            </Card>
          )}
        </Pressable>
      )}
      ListEmptyComponent={loading ? undefined : <T muted>{words.length ? 'No matching workout.' : 'No workouts yet.'}</T>}
    />
  )
}
