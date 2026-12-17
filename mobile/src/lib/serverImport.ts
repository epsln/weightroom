/**
 * One-off import of a server's data into the phone (history, programs, training maxes,
 * bodyweight, preferences and the active program). Uses the regular API, so it works with
 * the current server. Records that already exist on the phone are kept as they are.
 *
 * Until two-way sync lands, this is how existing users get their history onto the phone.
 */
import type { Api } from './api'
import { mutate, query } from './local'
import { fetchServerData, ImportCancelled } from './serverFetch'
import { applyServerImport, type ImportResult } from './serverImportApply'

export type { ImportResult } from './serverImportApply'

export async function importFromServer(
  api: Api,
  progress?: (msg: string) => void,
  isActive?: () => boolean,
): Promise<ImportResult> {
  const ensureActive = () => {
    if (isActive && !isActive()) throw new ImportCancelled()
  }
  ensureActive()
  const known = new Set(await query(async (db) => (await db.getAllAsync<{ id: string }>('SELECT id FROM sessions', [])).map((r) => r.id)))
  const data = await fetchServerData(api, known, progress, isActive)
  ensureActive()

  progress?.('Saving on the phone…')
  return mutate(async (db) => {
    ensureActive()
    return applyServerImport(db, data)
  })
}
