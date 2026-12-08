import type { Api } from './api'
import { isConnectedTo } from './auth'
import { mutate } from './local'
import { enqueueIfMissing, flush } from './queue'
import { saveWorkout, type SaveResult } from './repo/workouts'
import { stopRest } from './timer'
import { draftStore, toUpload, type Draft } from './workout'

/**
 * Save the workout on the phone (this also advances the program and applies AMRAP rules),
 * then clear the draft. The draft is only cleared once the workout is committed.
 * With a server connected, the workout is also queued for upload.
 */
export async function finishWorkout(draft: Draft, api: Api | null, server?: string): Promise<SaveResult> {
  const body = toUpload(draft, new Date())
  // Drafts started before local storage carry server program ids: drop the link.
  if (typeof body.enrollment_id !== 'string') {
    body.enrollment_id = null
    body.program_day_id = null
  }
  const result = await mutate(async (db) => {
    const saved = await saveWorkout(db, draft.id, body)
    if (server && api) await db.runAsync('UPDATE sessions SET upload_destination = ? WHERE id = ?', [server, draft.id])
    return saved
  })
  if (api && server) {
    // Local program ids mean nothing to the server until two-way sync: upload the workout alone.
    await enqueueIfMissing(draft.id, { ...body, enrollment_id: null, program_day_id: null }, server)
  }
  draftStore.set(null)
  void stopRest()
  if (api && server) void flush(api, server, () => isConnectedTo(server))
  return result
}
