import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useRef, useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, RefreshControl, View } from 'react-native'
import type { SessionSummary } from '@/lib/api'
import { useApi, useAuth } from '@/lib/auth'
import { fmtDate, fmtWeight } from '@/lib/format'
import { Card, Field, T, colors, styles } from '@/components/ui'

const PAGE = 30

export default function History() {
  const api = useApi()
  const { session } = useAuth()
  const units = session?.units ?? 'kg'
  const router = useRouter()
  const [items, setItems] = useState<SessionSummary[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [more, setMore] = useState(false)
  const [err, setErr] = useState<string>()
  const [q, setQ] = useState('')
  const loadingMore = useRef(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    setErr(undefined)
    try {
      const page = await api.sessions(PAGE, 0)
      setItems(page.items)
      setTotal(page.total)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [api])

  useFocusEffect(
    useCallback(() => {
      void refresh()
    }, [refresh]),
  )

  const loadMore = async () => {
    if (loadingMore.current || items.length >= total) return
    loadingMore.current = true
    setMore(true)
    try {
      const page = await api.sessions(PAGE, items.length)
      setItems((prev) => {
        const seen = new Set(prev.map((s) => s.id))
        return [...prev, ...page.items.filter((s) => !seen.has(s.id))]
      })
      setTotal(page.total)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      loadingMore.current = false
      setMore(false)
    }
  }

  // Filters what's loaded; scrolling loads older sessions.
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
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
      refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} tintColor={colors.text} />}
      onEndReached={() => void loadMore()}
      onEndReachedThreshold={0.5}
      ListHeaderComponent={
        <View style={{ gap: 8 }}>
          <Field value={q} onChangeText={setQ} placeholder="Filter by exercise, title or program" autoCorrect={false} clearButtonMode="while-editing" />
          <T small muted>
            {total} workout(s){words.length ? ` · ${shown.length} match(es) in the ${items.length} loaded` : ''}
          </T>
          {err && <T style={styles.error}>{err}</T>}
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
      ListEmptyComponent={loading ? undefined : <T muted>{words.length ? 'No matching workout loaded.' : 'No workouts yet.'}</T>}
      ListFooterComponent={more ? <ActivityIndicator color={colors.muted} style={{ marginVertical: 12 }} /> : undefined}
    />
  )
}
