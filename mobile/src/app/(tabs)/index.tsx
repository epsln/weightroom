import { useRouter } from 'expo-router'
import { useEffect } from 'react'
import { Alert, AppState, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { Streak } from '@/lib/api'
import { isConnectedTo, useAuth } from '@/lib/auth'
import { fmtDate } from '@/lib/format'
import { useProfile, useQuery } from '@/lib/local'
import { summarizeSets } from '@/lib/programs'
import { assignLegacy, discard, flush, queueStore, resumeUpload } from '@/lib/queue'
import { nextWorkout } from '@/lib/repo/programs'
import { weekStreak } from '@/lib/repo/stats'
import { useStore } from '@/lib/store'
import { doneCount, draftStore, newDraft } from '@/lib/workout'
import { confirmAbandon } from '@/components/ActiveWorkoutBar'
import { startProgramDay } from '@/components/startDay'
import { Button, Card, T, colors, styles } from '@/components/ui'

export default function Today() {
  const { api, session } = useAuth()
  const router = useRouter()
  const { units } = useProfile()
  const draft = useStore(draftStore)
  const queue = useStore(queueStore)
  const { data: next, error: nextErr } = useQuery((db) => nextWorkout(db), [])
  const { data: streak } = useQuery((db) => weekStreak(db), [])

  // Uploads to the server, when one is connected.
  useEffect(() => {
    if (!api || !session) return
    const upload = () => void flush(api, session.server, () => isConnectedTo(session.server))
    upload()
    const sub = AppState.addEventListener('change', (s) => s === 'active' && upload())
    return () => sub.remove()
  }, [api, session])

  const startEmpty = () => {
    if (!draft) draftStore.set(newDraft(units))
    router.push('/workout')
  }

  const draftIsToday = draft != null && next != null && draft.programDayId === next.program_day_id

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <StreakCard streak={streak ?? null} />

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
          <T small muted>Saved on this phone. Uploads are sent only to their original server.</T>
          {queue.map((p) => (
            <View key={p.id} style={[styles.row, { justifyContent: 'space-between' }]}>
              <View style={{ flex: 1 }}>
                <T>{p.body.title ?? 'Workout'} · {fmtDate(p.body.finished_at)}</T>
                <T small muted>{p.destination ?? 'Legacy upload · destination unknown'} · {p.paused ? 'Paused after restore' : p.error ? `Rejected: ${p.error}` : `${p.attempts} attempt(s)`}</T>
              </View>
              {!p.destination && session && (
                <Button variant="ghost" title="Assign server" onPress={() => Alert.alert('Assign legacy upload?', `Only assign this workout if it was originally meant for ${session.server}.`, [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Assign', onPress: () => assignLegacy(p.id, session.server) },
                ])} />
              )}
              {p.paused && p.destination && session?.server === p.destination && (
                <Button variant="ghost" title="Resume" onPress={() => Alert.alert('Resume upload?', `Send this workout to ${p.destination}?`, [
                  { text: 'Cancel', style: 'cancel' }, { text: 'Resume', onPress: () => resumeUpload(p.id) },
                ])} />
              )}
              {p.error && (
                <Button
                  variant="ghost"
                  title="Don't upload"
                  onPress={() =>
                    Alert.alert('Stop uploading this workout?', 'It stays on this phone but will not be sent to the server.', [
                      { text: 'Cancel', style: 'cancel' },
                      { text: "Don't upload", style: 'destructive', onPress: () => discard(p.id) },
                    ])
                  }
                />
              )}
            </View>
          ))}
          {api && session && <Button variant="ghost" title="Retry now" onPress={() => void flush(api, session.server, () => isConnectedTo(session.server), { retryFailed: true })} />}
        </Card>
      )}

      {nextErr && <T style={styles.error}>{nextErr}</T>}

      <Button variant="ghost" title="Settings" onPress={() => router.push('/settings')} />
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
