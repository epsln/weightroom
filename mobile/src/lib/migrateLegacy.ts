import { mutate } from './local'
import { queueStore } from './queue'
import { scalar } from './repo/sql'
import { saveWorkout } from './repo/workouts'

const FLAG = 'legacy_queue_imported'

/**
 * Before local storage, finished workouts only lived in the upload queue until the server
 * took them. Copy those into the local database once, so they show in history. They stay
 * in the queue and are still uploaded when a server is connected.
 */
export async function importLegacyQueue(): Promise<void> {
  await queueStore.ready
  const pending = queueStore.get()
  await mutate(async (db) => {
    if ((await scalar(db, 'SELECT value FROM sync_state WHERE key = ?', [FLAG])) != null) return
    for (const p of pending) {
      const exists = await scalar(db, 'SELECT 1 FROM sessions WHERE id = ?', [p.id])
      if (exists != null) continue
      // Server program ids mean nothing locally.
      await saveWorkout(db, p.id, { ...p.body, enrollment_id: null, program_day_id: null }).catch(() => undefined)
    }
    await db.runAsync('INSERT INTO sync_state (key, value) VALUES (?, ?)', [FLAG, new Date().toISOString()])
  })
}
