import { mutate, query } from './local'
import { attachDestination, enqueueIfMissing, queueStore } from './queue'
import { scalar } from './repo/sql'
import { saveWorkout } from './repo/workouts'
import { draftStore, toUpload } from './workout'

const FLAG = 'legacy_queue_imported'

/**
 * Before local storage, finished workouts only lived in the upload queue until the server
 * took them. Copy those into the local database once, so they show in history. They stay
 * in the queue and are still uploaded when a server is connected.
 */
export async function importLegacyQueue(): Promise<void> {
  await queueStore.ready
  // Recover a completed local save if the app closed before AsyncStorage got its upload.
  const missing = await query((db) => db.getAllAsync<{ id: string; upload_destination: string; finished_at: string }>(
    'SELECT id, upload_destination, finished_at FROM sessions WHERE source = ? AND upload_destination IS NOT NULL', ['companion']))
  await draftStore.ready
  for (const row of missing) {
    if (queueStore.get().some((p) => p.id === row.id)) {
      attachDestination(row.id, row.upload_destination)
      continue
    }
    // A sent upload cannot be inferred from local data. Only recover if the draft still has this id.
    const draft = draftStore.get()
    if (draft?.id === row.id) await enqueueIfMissing(row.id, { ...toUpload(draft, new Date(row.finished_at.replace(' ', 'T'))), enrollment_id: null, program_day_id: null }, row.upload_destination)
  }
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
