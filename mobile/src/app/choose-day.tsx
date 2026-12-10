import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Pressable, ScrollView, View } from 'react-native'
import { errorMessage, query, useProfile, useQuery } from '@/lib/local'
import { activeEnrollment, getProgram, nextWorkout } from '@/lib/repo/programs'
import { startProgramDay } from '@/components/startDay'
import { Card, T, colors, styles } from '@/components/ui'

/** Pick any day of the active program. Doing a day out of order doesn't skip the current one. */
export default function ChooseDay() {
  const { units } = useProfile()
  const router = useRouter()
  const { data, error, loading } = useQuery(async (db) => {
    const e = await activeEnrollment(db)
    return e ? getProgram(db, e.program_id) : null
  }, [])
  const program = data ?? undefined
  const [err, setErr] = useState<string>()
  const [busy, setBusy] = useState<string | null>(null)

  const pick = async (dayId: string) => {
    setBusy(dayId)
    setErr(undefined)
    try {
      const day = await query((db) => nextWorkout(db, dayId))
      if (!day) throw new Error('No active program.')
      // Close this modal first, then open the workout.
      startProgramDay(day, units, router, () => router.back())
    } catch (e) {
      setErr(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }

  if (!program) return <View style={[styles.screen, styles.content]}><T muted>{loading ? 'Loading…' : 'No active program.'}</T></View>
  const done = new Set(program?.enrollment?.completed_day_ids ?? [])
  const cur = program?.enrollment

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <T small muted>
        Doing another day doesn&apos;t skip the next one: it stays next until you log it. Logged days are marked ✓.
      </T>
      {(err ?? error) && <T style={styles.error}>{err ?? error}</T>}
      {program?.weeks.map((w) => (
        <View key={w.week_num} style={{ gap: 8 }}>
          <T style={styles.h2}>Week {w.week_num}</T>
          {w.days.map((d) => {
            const isNext = cur?.current_week === d.week_num && cur.current_day === d.day_num
            const isDone = done.has(d.id)
            return (
              <Pressable key={d.id} onPress={() => void pick(d.id)} disabled={busy != null}>
                {({ pressed }) => (
                  <Card style={[isNext && { borderColor: colors.accent }, (pressed || busy === d.id) && { opacity: 0.6 }]}>
                    <View style={[styles.row, { justifyContent: 'space-between' }]}>
                      <T style={{ fontWeight: '600', flex: 1 }}>
                        Day {d.day_num}
                        {d.title ? ` · ${d.title}` : ''}
                      </T>
                      {isNext && <T small style={{ color: colors.accent }}>Next</T>}
                      {isDone && <T small style={{ color: colors.ok }}>✓ Done</T>}
                    </View>
                    <T small muted>{d.prescriptions.map((rx) => rx.exercise).join(', ') || 'No exercises'}</T>
                  </Card>
                )}
              </Pressable>
            )
          })}
        </View>
      ))}
    </ScrollView>
  )
}
