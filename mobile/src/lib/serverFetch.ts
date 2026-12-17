/**
 * Reads a server's data through the regular API. Kept apart from the database layer so the
 * failure handling can be tested in Node. Sessions already on the phone are skipped.
 */
import { ApiError, type Api } from './api'
import type { BodyweightEntry, Profile, ProgramInput, ProgramSummary, SessionDetail, SessionSummary, TrainingMax } from './types'

const PAGE = 100

export class ImportCancelled extends Error {
  constructor() {
    super('Import cancelled')
    this.name = 'ImportCancelled'
  }
}

export interface ServerData {
  profile: Profile
  sessions: (SessionDetail & { finished_at: string })[]
  bodyweight: BodyweightEntry[]
  trainingMaxes: TrainingMax[]
  programs: { summary: ProgramSummary; body: ProgramInput }[]
  /** Categories the server does not provide (an older Weightroom server). */
  unsupported: string[]
}

export async function fetchServerData(
  api: Api,
  known: ReadonlySet<string>,
  progress?: (msg: string) => void,
  isActive?: () => boolean,
): Promise<ServerData> {
  const ensureActive = () => {
    if (isActive && !isActive()) throw new ImportCancelled()
  }
  ensureActive()
  progress?.('Reading profile…')
  const profile = await api.profile()
  ensureActive()

  progress?.('Reading history…')
  const summaries: SessionSummary[] = []
  for (let offset = 0; ; offset += PAGE) {
    ensureActive()
    const page = await api.sessions(PAGE, offset)
    summaries.push(...page.items)
    if (page.items.length < PAGE || summaries.length >= page.total) break
  }
  const todo = summaries.filter((s) => !known.has(s.id))
  const sessions: (SessionDetail & { finished_at: string })[] = []
  for (const [i, s] of todo.entries()) {
    ensureActive()
    if (i % 10 === 0) progress?.(`Downloading workouts ${i + 1}-${Math.min(i + 10, todo.length)} of ${todo.length}…`)
    sessions.push({ ...(await api.session(s.id)), finished_at: s.finished_at })
  }

  const unsupported: string[] = []
  const category = async <T>(name: string, fetcher: () => Promise<T>): Promise<T | null> => {
    ensureActive()
    progress?.(`Reading ${name}…`)
    try {
      return await fetcher()
    } catch (e) {
      if (e instanceof ImportCancelled) throw e
      // A 404 is the server's answer for routes it does not have: too old, not a failure.
      if (e instanceof ApiError && e.status === 404) {
        unsupported.push(name)
        return null
      }
      throw new Error(`Could not import ${name}: ${e instanceof Error ? e.message : String(e)}. No changes were saved; retry after resolving the connection or updating the server.`)
    }
  }
  const bodyweight = (await category('bodyweight', () => api.bodyweight())) ?? []
  ensureActive()
  const trainingMaxes = (await category('training maxes', () => api.trainingMaxes())) ?? []
  ensureActive()
  const programs = (await category('programs', () => api.programs())) ?? []
  ensureActive()
  const exports: { summary: ProgramSummary; body: ProgramInput }[] = []
  for (const p of programs) {
    ensureActive()
    exports.push({ summary: p, body: await api.exportProgram(p.id) })
  }
  ensureActive()

  return { profile, sessions, bodyweight, trainingMaxes, programs: exports, unsupported }
}
