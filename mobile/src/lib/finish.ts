import type { Api } from './api'
import { mutate } from './local'
import { enqueue, flush } from './queue'
import { saveWorkout, type SaveResult } from './repo/workouts'
import { stopRest } from './timer'
import { draftStore, toUpload, type Draft } from './workout'

/**
 * Save the workout on the phone (this also advances the program and applies AMRAP rules),
 * then clear the draft. The draft is only cleared once the workout is committed.
 * With a server connected, the workout is also queued for upload.
 */
export async function finishWorkout(draft: Draft, api: Api | null): Promise<SaveResult> {
  const body = toUpload(draft, new Date())
  // Drafts started before local storage carry server program ids: drop the link.
  if (typeof body.enrollment_id !== 'string') {
    body.enrollment_id = null
    body.program_day_id = null
  }
  const result = await mutate((db) => saveWorkout(db, draft.id, body))
  draftStore.set(null)
  void stopRest()
  if (api) {
    // Local program ids mean nothing to the server until two-way sync: upload the workout alone.
    enqueue(draft.id, { ...body, enrollment_id: null, program_day_id: null })
    void flush(api)
  }
  return result
}
