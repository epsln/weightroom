import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Alert, ScrollView, View } from 'react-native'
import type { SessionDetail } from '@/lib/api'
import { useApi, useAuth } from '@/lib/auth'
import { fmtDate, fmtDuration, fmtWeight } from '@/lib/format'
import { Button, Card, T, styles } from '@/components/ui'

export default function Session() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const api = useApi()
  const { session } = useAuth()
  const units = session?.units ?? 'kg'
  const router = useRouter()
  const [detail, setDetail] = useState<SessionDetail | null>(null)
  const [err, setErr] = useState<string>()

  useEffect(() => {
    api.session(id).then(setDetail, (e) => setErr(String(e?.message ?? e)))
  }, [api, id])

  const remove = () =>
    Alert.alert('Delete this workout?', 'It will be removed from the dashboard too.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => api.deleteWorkout(id).then(() => router.back(), (e) => Alert.alert('Could not delete', String(e?.message ?? e))),
      },
    ])

  if (err) return <View style={[styles.screen, styles.content]}><T style={styles.error}>{err}</T></View>
  if (!detail) return <View style={[styles.screen, styles.content]}><T muted>Loading…</T></View>

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content} contentInsetAdjustmentBehavior="automatic">
      <Stack.Screen options={{ title: detail.title ?? 'Session' }} />
      <T muted>
        {fmtDate(detail.date)} · {detail.source === 'companion' ? 'Weightroom app' : 'Boostcamp'}
        {detail.duration_sec ? ` · ${fmtDuration(detail.duration_sec)}` : ''} · {fmtWeight(detail.volume_kg, units)} {units} volume
      </T>
      {detail.notes && <T>{detail.notes}</T>}
      {detail.exercises.map((ex, i) => (
        <Card key={i}>
          <T style={styles.h2}>{ex.exercise}</T>
          {ex.sets.map((s) => (
            <T key={s.set_idx}>
              {s.set_idx + 1}. {fmtWeight(s.weight_kg, units)} {units} × {s.reps}
              {s.rpe != null ? ` @ RPE ${s.rpe}` : ''}
              {s.rir != null ? ` · ${s.rir} RIR` : ''}
              {s.set_type !== 'working' ? ` · ${s.set_type.toUpperCase()}` : ''}
            </T>
          ))}
          {ex.best_e1rm_kg != null && <T small muted>Best e1RM {fmtWeight(ex.best_e1rm_kg, units)} {units}</T>}
        </Card>
      ))}
      {detail.source === 'companion' && <Button variant="danger" title="Delete workout" onPress={remove} />}
    </ScrollView>
  )
}
