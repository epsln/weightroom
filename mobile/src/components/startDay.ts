import type { useRouter } from 'expo-router'
import { Alert } from 'react-native'
import type { NextWorkout, Units } from '@/lib/api'
import { draftStore, newDraftFromNext } from '@/lib/workout'

/** Start (or resume) a program day, asking before replacing another workout in progress. */
export function startProgramDay(day: NextWorkout, units: Units, router: ReturnType<typeof useRouter>, onStarted?: () => void) {
  const draft = draftStore.get()
  const go = () => {
    draftStore.set(newDraftFromNext(day, units))
    onStarted?.()
    router.push('/workout')
  }
  if (!draft) return go()
  if (draft.programDayId === day.program_day_id) {
    onStarted?.()
    return router.push('/workout')
  }
  Alert.alert('Workout in progress', `Abandon "${draft.title || 'Workout'}" and start ${day.title}?`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Abandon and start', style: 'destructive', onPress: go },
  ])
}
