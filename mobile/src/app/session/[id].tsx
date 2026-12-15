import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { Alert, ScrollView, View } from 'react-native'
import { fmtDate, fmtDuration, fmtWeight } from '@/lib/format'
import { errorMessage, mutate, useProfile, useQuery } from '@/lib/local'
import { discard } from '@/lib/queue'
import { sessionDetail } from '@/lib/repo/stats'
import { deleteWorkout } from '@/lib/repo/workouts'
import { Button, Card, T, styles } from '@/components/ui'

export default function Session() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { units } = useProfile()
  const router = useRouter()
  const { data: detail, error, loading } = useQuery((db) => sessionDetail(db, id), [id])

  const remove = () =>
    Alert.alert('Delete this workout?', 'It is removed from this phone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () =>
          mutate((db) => deleteWorkout(db, id)).then(
            () => {
              discard(id)
              router.back()
            },
            (e) => Alert.alert('Could not delete', errorMessage(e)),
          ),
      },
    ])

  if (error) return <View style={[styles.screen, styles.content]}><T style={styles.error}>{error}</T></View>
  if (!detail) return <View style={[styles.screen, styles.content]}><T muted>{loading ? 'Loading…' : 'Workout not found.'}</T></View>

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
      {detail.source === 'companion' && <Button variant="ghost" title="Edit workout" onPress={() => router.push({ pathname: '/edit-session', params: { id } })} />}
    </ScrollView>
  )
}
