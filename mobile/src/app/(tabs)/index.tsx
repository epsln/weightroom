import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { Alert, AppState, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { Streak } from '@/lib/api'
import { useApi, useAuth } from '@/lib/auth'
import { fmtDate } from '@/lib/format'
import { summarizeSets } from '@/lib/programs'
import { discard, flush, queueStore } from '@/lib/queue'
import { persistedStore, useStore } from '@/lib/store'
import { doneCount, draftStore, newDraft, nextStore } from '@/lib/workout'
import { confirmAbandon } from '@/components/ActiveWorkoutBar'
import { startProgramDay } from '@/components/startDay'
import { Button, Card, T, colors, styles } from '@/components/ui'

/** Last streak, so the card shows offline. */
const streakStore = persistedStore<Streak | null>('weightroom.streak', null)

export default function Today() {
  const api = useApi()
  const { session, signOut, setUnits } = useAuth()
  const router = useRouter()
  const draft = useStore(draftStore)
  const queue = useStore(queueStore)
  const next = useStore(nextStore)
  const streak = useStore(streakStore)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string>()

  const sessionUnits = session?.units
  const units = sessionUnits ?? 'kg'
  const refresh = useCallback(async () => {
    setLoading(true)
    setErr(undefined)
    try {
      await flush(api)
      const [profile, nextDay, s] = await Promise.all([api.profile(), api.nextWorkout(), api.streak(12)])
      nextStore.set(nextDay)
      streakStore.set(s)
      if (profile.units !== sessionUnits) setUnits(profile.units)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [api, sessionUnits, setUnits])

  useFocusEffect(
    useCallback(() => {
      void refresh()
    }, [refresh]),
  )

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => s === 'active' && void flush(api))
    return () => sub.remove()
  }, [api])

  const startEmpty = () => {
    if (!draft) draftStore.set(newDraft(units))
    router.push('/workout')
  }

  const confirmSignOut = () =>
    Alert.alert('Sign out?', queue.length ? `${queue.length} workout(s) not uploaded yet will stay on this phone.` : undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void signOut() },
    ])

  const draftIsToday = draft != null && next != null && draft.programDayId === next.program_day_id

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh} tintColor={colors.text} />}
    >
      <StreakCard streak={streak} />

      {draft && !draftIsToday && (
        <Card style={{ borderColor: colors.accent }}>
          <T small muted>In progress</T>
          <T style={styles.h2}>{draft.title || 'Workout'}</T>
          <T small muted>{doneCount(draft)} set(s) done</T>
          <View style={styles.row}>
            <Button title="Resume" style={{ flex: 1 }} onPress={() => router.push('/workout')} />
            <Button variant="ghost" title="Abandon" onPress={() => confirmAbandon()} />
          </View>
        </Card>
      )}

      {next ? (
        <Card>
          <T small muted>
            Next · {next.program} · Week {next.week_num}/{next.weeks_count}
          </T>
          <T style={styles.h2}>{next.title}</T>
          {next.exercises.map((e) => (
            <T key={e.id} small>
              {e.exercise}: {summarizeSets(e.sets, units)}
            </T>
          ))}
          <Button
            title={draftIsToday ? 'Resume workout' : 'Start workout'}
            onPress={() => startProgramDay(next, units, router)}
          />
          {draftIsToday && <Button variant="ghost" title="Abandon workout" onPress={() => confirmAbandon()} />}
          <Button variant="ghost" title="Choose another day" onPress={() => router.push('/choose-day')} />
        </Card>
      ) : (
        <Card>
          <T style={styles.h2}>No active program</T>
          <T small muted>Start a program in the Programs tab, or log a free workout.</T>
          <Button variant="ghost" title="Browse programs" onPress={() => router.push('/programs')} />
        </Card>
      )}

      {!draft && (
        <Button variant={next ? 'ghost' : 'primary'} title={next ? 'Start empty workout' : 'Start workout'} onPress={startEmpty} />
      )}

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

      {err && <T style={styles.error}>{err}</T>}

      <View style={{ gap: 6, marginTop: 12 }}>
        <T small muted>{session?.server} · {units}</T>
        <Button variant="ghost" title="Sign out" onPress={confirmSignOut} />
      </View>
    </ScrollView>
  )
}

function StreakCard({ streak }: { streak: Streak | null }) {
  if (!streak) return null
  const n = streak.current
  return (
    <Card>
      <View style={[styles.row, { alignItems: 'flex-end' }]}>
        <Text style={s.big}>{n}</Text>
        <View style={{ flex: 1, paddingBottom: 6 }}>
          <T>week{n === 1 ? '' : 's'} in a row</T>
          <T small muted>Best {streak.best} · {streak.this_week_sessions} workout(s) this week</T>
        </View>
      </View>
      <View style={s.weeks}>
        {streak.weeks.map((w, i) => {
          const isThisWeek = i === streak.weeks.length - 1
          return (
            <View
              key={w.week_start}
              accessibilityLabel={`Week of ${w.week_start}: ${w.active ? 'trained' : 'no workout'}`}
              style={[s.week, w.active && s.weekOn, isThisWeek && !w.active && s.weekPending]}
            />
          )
        })}
      </View>
      {!streak.this_week_done && n > 0 && <T small style={{ color: colors.warn }}>Train this week to keep the streak going.</T>}
    </Card>
  )
}

const s = StyleSheet.create({
  big: { color: colors.text, fontSize: 48, fontWeight: '800', fontVariant: ['tabular-nums'], lineHeight: 52 },
  weeks: { flexDirection: 'row', gap: 4 },
  week: { flex: 1, height: 10, borderRadius: 3, backgroundColor: colors.panel2 },
  weekOn: { backgroundColor: colors.ok },
  weekPending: { borderWidth: 1, borderColor: colors.warn, borderStyle: 'dashed' },
})
