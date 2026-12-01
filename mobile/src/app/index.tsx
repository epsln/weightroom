import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { Alert, AppState, FlatList, Pressable, RefreshControl, View } from 'react-native'
import type { SessionSummary } from '@/lib/api'
import { useApi, useAuth } from '@/lib/auth'
import { fmtDate } from '@/lib/format'
import { summarizeSets } from '@/lib/programs'
import { discard, flush, queueStore } from '@/lib/queue'
import { useStore } from '@/lib/store'
import { doneCount, draftStore, newDraft, newDraftFromNext, nextStore } from '@/lib/workout'
import { Button, Card, T, colors, styles } from '@/components/ui'

export default function Home() {
  const api = useApi()
  const { session, signOut, setUnits } = useAuth()
  const router = useRouter()
  const draft = useStore(draftStore)
  const queue = useStore(queueStore)
  const next = useStore(nextStore)
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string>()

  const units = session?.units
  const refresh = useCallback(async () => {
    setLoading(true)
    setErr(undefined)
    try {
      await flush(api)
      const [page, profile, nextDay] = await Promise.all([api.sessions(30), api.profile(), api.nextWorkout()])
      setSessions(page.items)
      nextStore.set(nextDay)
      if (profile.units !== units) setUnits(profile.units)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [api, units, setUnits])

  useFocusEffect(
    useCallback(() => {
      void refresh()
    }, [refresh]),
  )

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => s === 'active' && void flush(api))
    return () => sub.remove()
  }, [api])

  const start = () => {
    if (!draft) draftStore.set(newDraft(session?.units ?? 'kg'))
    router.push('/workout')
  }

  const startToday = () => {
    if (!next) return
    const go = () => {
      draftStore.set(newDraftFromNext(next, session?.units ?? 'kg'))
      router.push('/workout')
    }
    if (!draft) return go()
    if (draft.programDayId === next.program_day_id) return router.push('/workout')
    Alert.alert('Workout in progress', 'Discard it and start today\'s program day?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Discard and start', style: 'destructive', onPress: go },
    ])
  }

  const confirmSignOut = () =>
    Alert.alert('Sign out?', queue.length ? `${queue.length} workout(s) not uploaded yet will stay on this phone.` : undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void signOut() },
    ])

  return (
    <FlatList
      style={styles.screen}
      contentContainerStyle={styles.content}
      data={sessions}
      keyExtractor={(s) => s.id}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} tintColor={colors.text} />}
      ListHeaderComponent={
        <View style={{ gap: 14 }}>
          {next && (
            <Card>
              <T small muted>
                Today · {next.program} · Week {next.week_num}/{next.weeks_count}
              </T>
              <T style={styles.h2}>{next.title}</T>
              {next.exercises.map((e) => (
                <T key={e.id} small>
                  {e.exercise}: {summarizeSets(e.sets, units ?? 'kg')}
                </T>
              ))}
              <Button
                title={draft?.programDayId === next.program_day_id ? 'Resume today\'s workout' : 'Start today\'s workout'}
                onPress={startToday}
              />
            </Card>
          )}
          <Button
            variant={next ? 'ghost' : 'primary'}
            title={draft ? `Resume workout · ${doneCount(draft)} sets` : next ? 'Start empty workout' : 'Start workout'}
            onPress={start}
          />
          {queue.length > 0 && (
            <Card>
              <T style={styles.h2}>Waiting to upload</T>
              {queue.map((p) => (
                <View key={p.id} style={[styles.row, { justifyContent: 'space-between' }]}>
                  <View style={{ flex: 1 }}>
                    <T>{p.body.title ?? 'Workout'} · {fmtDate(p.body.finished_at)}</T>
                    <T small muted>{p.error ? `Rejected: ${p.error}` : `${p.attempts} attempt(s)`}</T>
                  </View>
                  {p.error && (
                    <Button
                      variant="ghost"
                      title="Discard"
                      onPress={() =>
                        Alert.alert('Discard this workout?', 'It will be lost.', [
                          { text: 'Cancel', style: 'cancel' },
                          { text: 'Discard', style: 'destructive', onPress: () => discard(p.id) },
                        ])
                      }
                    />
                  )}
                </View>
              ))}
              <Button variant="ghost" title="Retry now" onPress={() => void flush(api, { retryFailed: true }).then(refresh)} />
            </Card>
          )}
          <View style={styles.row}>
            <Button variant="ghost" title="Programs" style={{ flex: 1 }} onPress={() => router.push('/programs')} />
            <Button variant="ghost" title="Training maxes" style={{ flex: 1 }} onPress={() => router.push('/training-maxes')} />
          </View>
          {err && <T style={styles.error}>{err}</T>}
          <T style={styles.h2}>Recent sessions</T>
        </View>
      }
      renderItem={({ item }) => (
        <Pressable onPress={() => router.push({ pathname: '/session/[id]', params: { id: item.id } })}>
          <Card style={{ marginBottom: 10 }}>
            <View style={[styles.row, { justifyContent: 'space-between' }]}>
              <T style={{ fontWeight: '600', flex: 1 }}>{item.title ?? item.program ?? 'Session'}</T>
              <T small muted>{item.source === 'companion' ? 'App' : 'Boostcamp'}</T>
            </View>
            <T small muted>
              {fmtDate(item.date)} · {item.sets} sets · {item.exercises.slice(0, 3).join(', ')}
              {item.exercises.length > 3 ? '…' : ''}
            </T>
          </Card>
        </Pressable>
      )}
      ListEmptyComponent={loading ? undefined : <T muted>No sessions yet.</T>}
      ListFooterComponent={
        <View style={{ gap: 6, marginTop: 12 }}>
          <T small muted>{session?.server} · {session?.units}</T>
          <Button variant="ghost" title="Sign out" onPress={confirmSignOut} />
        </View>
      }
    />
  )
}
