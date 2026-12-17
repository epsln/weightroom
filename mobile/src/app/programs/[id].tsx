import { Stack, useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { Alert, Pressable, ScrollView, Share, View } from 'react-native'
import { errorMessage, mutate, query, useProfile, useQuery } from '@/lib/local'
import { describe } from '@/lib/programs'
import * as programs from '@/lib/repo/programs'
import { setTrainingMax } from '@/lib/repo/exercises'
import type { Sql } from '@/lib/repo/sql'
import { startProgramDay } from '@/components/startDay'
import { TrainingMaxPrompt } from '@/components/TrainingMaxPrompt'
import { Button, Card, T, colors, styles } from '@/components/ui'

export default function ProgramDetail() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { units } = useProfile()
  const router = useRouter()
  const { data: program, error, loading } = useQuery((db) => programs.getProgram(db, id), [id])
  const [err, setErr] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [prompt, setPrompt] = useState<{ week: number; day: number; requirements: programs.TrainingMaxRequirement[] } | null>(null)
  const [promptBusy, setPromptBusy] = useState(false)
  const [promptErr, setPromptErr] = useState<string>()

  const run = async (fn: (db: Sql) => Promise<unknown>) => {
    setBusy(true)
    setErr(undefined)
    try {
      await mutate(fn)
    } catch (e) {
      setErr(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  if (!program) {
    return (
      <View style={[styles.screen, styles.content]}>
        {error ? <T style={styles.error}>{error}</T> : <T muted>{loading ? 'Loading…' : 'Program not found.'}</T>}
      </View>
    )
  }
  const enrolled = program.enrollment

  const beginStart = async (week = 1, day = 1) => {
    setBusy(true)
    setErr(undefined)
    setPromptErr(undefined)
    try {
      const requirements = await query((db) => programs.trainingMaxRequirements(db, program.id))
      if (requirements.length) {
        setPrompt({ week, day, requirements })
        return
      }
      await mutate((db) => programs.enroll(db, program.id, week, day))
    } catch (e) {
      setErr(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const confirmStart = async (updatesKg: Record<string, number>) => {
    if (!prompt) return
    setPromptBusy(true)
    setPromptErr(undefined)
    try {
      await mutate(async (db) => {
        for (const [exerciseId, weightKg] of Object.entries(updatesKg)) {
          await setTrainingMax(db, exerciseId, { weight_kg: weightKg })
        }
        await programs.enroll(db, program.id, prompt.week, prompt.day)
      })
      setPrompt(null)
    } catch (e) {
      setPromptErr(errorMessage(e))
    } finally {
      setPromptBusy(false)
    }
  }

  const skipStart = async () => {
    if (!prompt) return
    setPromptBusy(true)
    setPromptErr(undefined)
    try {
      await mutate((db) => programs.enroll(db, program.id, prompt.week, prompt.day))
      setPrompt(null)
    } catch (e) {
      setPromptErr(errorMessage(e))
    } finally {
      setPromptBusy(false)
    }
  }

  const enroll = () =>
    Alert.alert(`Start ${program.name}?`, 'Any other active program is stopped. You start at week 1, day 1 (tap a day to start elsewhere).', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Start', onPress: () => void beginStart() },
    ])
  const done = new Set(enrolled?.completed_day_ids ?? [])
  const dayActions = (d: { id: string; week_num: number; day_num: number }) => {
    const label = `Week ${d.week_num}, day ${d.day_num}`
    if (!enrolled) {
      Alert.alert(label, `Start ${program.name} from this day? Any other active program is stopped.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Start here', onPress: () => void beginStart(d.week_num, d.day_num) },
      ])
      return
    }
    Alert.alert(label, done.has(d.id) ? 'Already logged in this run.' : undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Make it the next day', onPress: () => void run((db) => programs.moveEnrollment(db, d.week_num, d.day_num)) },
      {
        text: 'Start workout',
        onPress: () =>
          void query((db) => programs.nextWorkout(db, d.id)).then(
            (day) => day && startProgramDay(day, units, router),
            (e) => setErr(errorMessage(e)),
          ),
      },
    ])
  }
  const stop = () =>
    Alert.alert('Stop this program?', 'Logged workouts are kept.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Stop', style: 'destructive', onPress: () => void run((db) => programs.unenroll(db)) },
    ])
  const share = async () => {
    try {
      const json = await query((db) => programs.exportProgram(db, program.id))
      await Share.share({ title: program.name, message: JSON.stringify(json, null, 2) })
    } catch (e) {
      setErr(errorMessage(e))
    }
  }
  const remove = () =>
    Alert.alert(`Delete ${program.name}?`, 'Logged workouts are kept.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () =>
          void mutate((db) => programs.deleteProgram(db, program.id)).then(
            () => router.back(),
            (e) => setErr(errorMessage(e)),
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
            Active · next: week {enrolled.current_week}, day {enrolled.current_day} · {done.size} day(s) logged
          </T>
          <T small muted>Tap a day to start it or make it the next one.</T>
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
              <Pressable key={d.id} onPress={() => dayActions(d)} disabled={busy}>
              <Card style={current && { borderColor: colors.accent }}>
                <View style={[styles.row, { justifyContent: 'space-between' }]}>
                  <T style={{ fontWeight: '600', flex: 1 }}>
                    Day {d.day_num}
                    {d.title ? ` · ${d.title}` : ''}
                  </T>
                  {current && <T small style={{ color: colors.accent }}>Next</T>}
                  {done.has(d.id) && <T small style={{ color: colors.ok }}>✓</T>}
                </View>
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
              </Pressable>
            )
          })}
        </View>
      ))}
      <View style={styles.row}>
        <Button variant="ghost" title="Edit" style={{ flex: 1 }}
          onPress={() => router.push({ pathname: '/programs/edit', params: { id: program.id } })} />
        <Button variant="ghost" title="Share JSON" style={{ flex: 1 }} onPress={share} />
      </View>
      <Button variant="danger" title="Delete program" onPress={remove} />
      {prompt && (
        <TrainingMaxPrompt
          programName={program.name}
          requirements={prompt.requirements}
          units={units}
          busy={promptBusy}
          error={promptErr}
          onConfirm={(updates) => void confirmStart(updates)}
          onSkip={() => void skipStart()}
          onCancel={() => {
            if (promptBusy) return
            setPrompt(null)
            setPromptErr(undefined)
          }}
        />
      )}
    </ScrollView>
  )
}
