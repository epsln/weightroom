import * as Haptics from 'expo-haptics'
import * as Notifications from 'expo-notifications'
import { useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { persistedStore, useStore } from './store'

/** Rest timer. The end time is persisted, and a local notification fires if the app is backgrounded. */
interface TimerState {
  endsAt: number | null
  totalSec: number
  notificationId: string | null
}

export const timerStore = persistedStore<TimerState>('weightroom.timer', {
  endsAt: null,
  totalSec: 0,
  notificationId: null,
})

const CHANNEL = 'rest-timer'
let setupDone: Promise<boolean> | null = null

Notifications.setNotificationHandler({
  // In the foreground the on-screen timer and haptics are enough.
  handleNotification: async () => ({
    shouldShowBanner: false,
    shouldShowList: false,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
})

function setup(): Promise<boolean> {
  setupDone ??= (async () => {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync(CHANNEL, {
        name: 'Rest timer',
        // eslint-disable-next-line import/namespace -- re-exported enum the import plugin cannot follow
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 400, 200, 400],
      })
    }
    const current = await Notifications.getPermissionsAsync()
    if (current.granted) return true
    if (!current.canAskAgain) return false
    return (await Notifications.requestPermissionsAsync()).granted
  })().catch(() => false)
  return setupDone
}

async function cancelScheduled() {
  const id = timerStore.get().notificationId
  if (id) await Notifications.cancelScheduledNotificationAsync(id).catch(() => {})
}

export async function startRest(seconds: number) {
  await cancelScheduled()
  const endsAt = Date.now() + seconds * 1000
  timerStore.set({ endsAt, totalSec: seconds, notificationId: null })
  if (!(await setup())) return
  const notificationId = await Notifications.scheduleNotificationAsync({
    content: { title: 'Rest over', body: 'Time for your next set.', sound: true },
    trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds, channelId: CHANNEL },
  }).catch(() => null)
  // Ignore if the timer was changed while scheduling.
  if (timerStore.get().endsAt === endsAt) timerStore.set((t) => ({ ...t, notificationId }))
  else if (notificationId) await Notifications.cancelScheduledNotificationAsync(notificationId).catch(() => {})
}

export async function adjustRest(deltaSec: number) {
  const { endsAt } = timerStore.get()
  if (endsAt == null) return
  const remaining = Math.round((endsAt - Date.now()) / 1000) + deltaSec
  if (remaining <= 0) await stopRest()
  else await startRest(remaining)
}

export async function stopRest() {
  await cancelScheduled()
  timerStore.set({ endsAt: null, totalSec: 0, notificationId: null })
}

/** Remaining seconds (null when idle). Buzzes once when the timer reaches zero in the foreground. */
export function useRestTimer() {
  const state = useStore(timerStore)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (state.endsAt == null) return
    const t = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(t)
  }, [state.endsAt])

  const remaining = state.endsAt == null ? null : Math.max(0, Math.ceil((state.endsAt - now) / 1000))

  useEffect(() => {
    if (remaining === 0) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      void stopRest()
    }
  }, [remaining])

  return { remaining, total: state.totalSec }
}
