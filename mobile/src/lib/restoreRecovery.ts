import { mutate, query } from './local'
import { restoreQueue, type PendingUpload } from './queue'
import { scalar } from './repo/sql'
import { draftStore, type Draft } from './workout'

/** Complete a committed restore if the process stopped between SQLite and AsyncStorage writes. */
export async function recoverRestore() {
  const raw = await query((db) => scalar<string>(db, 'SELECT value FROM sync_state WHERE key = ?', ['backup_restore_state']))
  if (!raw) return
  const state = JSON.parse(raw) as { draft: Draft | null; queue: PendingUpload[] }
  await Promise.all([draftStore.ready, restoreQueue(state.queue)])
  draftStore.set(state.draft)
  await mutate(async (db) => { await db.runAsync('DELETE FROM sync_state WHERE key = ?', ['backup_restore_state']) })
}
