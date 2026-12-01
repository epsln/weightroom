import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router'
import { useCallback, useState } from 'react'
import { Alert, ScrollView, Share, View } from 'react-native'
import type { Program } from '@/lib/api'
import { useApi, useAuth } from '@/lib/auth'
import { describe } from '@/lib/programs'
import { nextStore } from '@/lib/workout'
import { Button, Card, T, colors, styles } from '@/components/ui'

export default function ProgramDetail() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const api = useApi()
  const { session } = useAuth()
  const units = session?.units ?? 'kg'
  const router = useRouter()
  const [program, setProgram] = useState<Program>()
  const [err, setErr] = useState<string>()
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => {
    api.program(Number(id)).then(setProgram, (e) => setErr(e instanceof Error ? e.message : String(e)))
  }, [api, id])
  useFocusEffect(load)

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setErr(undefined)
    try {
      await fn()
      nextStore.set(await api.nextWorkout().catch(() => null))
      load()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  if (!program) return <View style={styles.screen}>{err && <T style={[styles.error, { padding: 16 }]}>{err}</T>}</View>
  const enrolled = program.enrollment

  const enroll = () =>
    Alert.alert(`Start ${program.name}?`, 'Any other active program is stopped. You start at week 1, day 1.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Start', onPress: () => void run(() => api.enroll(program.id)) },
    ])
  const stop = () =>
    Alert.alert('Stop this program?', 'Logged workouts are kept.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Stop', style: 'destructive', onPress: () => void run(() => api.unenroll()) },
    ])
  const share = async () => {
    try {
      const json = await api.exportProgram(program.id)
      await Share.share({ title: program.name, message: JSON.stringify(json, null, 2) })
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }
  const remove = () =>
    Alert.alert(`Delete ${program.name}?`, 'Logged workouts are kept.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () =>
          void api.deleteProgram(program.id).then(
            () => {
              if (enrolled) nextStore.set(null)
              router.back()
            },
            (e) => setErr(String(e)),
          ),
      },
    ])

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Stack.Screen options={{ title: program.name }} />
      {program.description && <T muted>{program.description}</T>}
      {enrolled ? (
        <Card>
          <T style={{ color: colors.ok }}>
            Active · week {enrolled.current_week}, day {enrolled.current_day}
          </T>
          <Button variant="ghost" title="Stop program" loading={busy} onPress={stop} />
        </Card>
      ) : (
        <Button title="Start this program" loading={busy} onPress={enroll} />
      )}
      {err && <T style={styles.error}>{err}</T>}
      {program.weeks.map((w) => (
        <View key={w.week_num} style={{ gap: 8 }}>
          <T style={styles.h2}>Week {w.week_num}</T>
          {w.days.map((d) => {
            const current = enrolled?.current_week === d.week_num && enrolled.current_day === d.day_num
            return (
              <Card key={d.id} style={current && { borderColor: colors.ok }}>
                <T style={{ fontWeight: '600' }}>
                  Day {d.day_num}
                  {d.title ? ` · ${d.title}` : ''}
                </T>
                {d.prescriptions.map((rx) => (
                  <View key={rx.id}>
                    <T>{rx.exercise}</T>
                    <T small muted>
                      {describe(rx, units)}
                      {rx.rest_sec ? ` · rest ${Math.round(rx.rest_sec / 60 * 10) / 10} min` : ''}
                    </T>
                  </View>
                ))}
              </Card>
            )
          })}
        </View>
      ))}
      <View style={styles.row}>
        <Button variant="ghost" title="Edit" style={{ flex: 1 }}
          onPress={() => router.push({ pathname: '/programs/edit', params: { id: String(program.id) } })} />
        <Button variant="ghost" title="Share JSON" style={{ flex: 1 }} onPress={share} />
      </View>
      <Button variant="danger" title="Delete program" onPress={remove} />
    </ScrollView>
  )
}
