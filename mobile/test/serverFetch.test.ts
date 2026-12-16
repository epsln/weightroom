/**
 * Failed and unsupported categories during a server import (#18): a category the server
 * does not have is reported instead of failing, while real errors abort the import before
 * anything is saved.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ApiError, type Api } from '../src/lib/api'
import { fetchServerData, ImportCancelled } from '../src/lib/serverFetch'
import type { Profile, ProgramInput, ProgramSummary, SessionDetail, SessionSummary } from '../src/lib/types'

const profile = { units: 'kg', name: 'Alex', plate_step_kg: 2.5 } as unknown as Profile

const summary = (id: string): SessionSummary => ({ id, date: '2027-01-01', finished_at: '2027-01-01 18:00:00' }) as unknown as SessionSummary

const detail = (id: string): SessionDetail => ({ id, exercises: [] }) as unknown as SessionDetail

function fakeApi(over: Partial<Api> = {}): Api {
  return {
    profile: async () => profile,
    sessions: async (limit = 100, offset = 0) => ({ total: 0, items: [] as SessionSummary[] }),
    session: async (id: string) => detail(id),
    bodyweight: async () => [],
    trainingMaxes: async () => [],
    programs: async () => [] as ProgramSummary[],
    exportProgram: async () => ({ format: 'weightroom.program/v1' }) as ProgramInput & { format: string },
    ...over,
  } as unknown as Api
}

test('a category the server does not have is reported, not failed', async () => {
  const api = fakeApi({
    bodyweight: async () => {
      throw new ApiError('The server does not support this yet. Update and restart the Weightroom server.', 404)
    },
    programs: async () => {
      throw new ApiError('Not found', 404)
    },
  })

  const data = await fetchServerData(api, new Set())
  assert.deepEqual(data.unsupported, ['bodyweight', 'programs'])
  assert.deepEqual(data.bodyweight, [])
  assert.deepEqual(data.programs, [])
  // Categories the server does have were still fetched.
  assert.deepEqual(data.trainingMaxes, [])
})

test('a network failure fails the import with an actionable message', async () => {
  const api = fakeApi({
    bodyweight: async () => {
      throw new ApiError('Network error: unreachable', 0)
    },
  })
  await assert.rejects(
    fetchServerData(api, new Set()),
    /Could not import bodyweight: Network error: unreachable\. No changes were saved/,
  )
})

test('an authentication failure fails the import too', async () => {
  const api = fakeApi({
    trainingMaxes: async () => {
      throw new ApiError('Unauthorized', 401)
    },
  })
  await assert.rejects(fetchServerData(api, new Set()), /Could not import training maxes: Unauthorized/)
})

test('an import stops when the attempt is cancelled', async () => {
  let sessionCalls = 0
  const api = fakeApi({
    sessions: async () => {
      sessionCalls++
      return { total: 0, items: [] as SessionSummary[] }
    },
  })
  let active = true
  await assert.rejects(
    fetchServerData(api, new Set(), (msg) => {
      if (msg === 'Reading history…') active = false
    }, () => active),
    (e: unknown) => e instanceof ImportCancelled,
  )
  assert.equal(sessionCalls, 0)
})

test('sessions are paged, known ones skipped, and programs exported', async () => {
  const summaries = Array.from({ length: 101 }, (_, i) => summary(`s${i}`))
  const fetched: string[] = []
  const program = { id: '7', enrollment: null } as unknown as ProgramSummary
  const api = fakeApi({
    sessions: async (limit = 100, offset = 0) => ({ total: summaries.length, items: summaries.slice(offset, offset + limit) }),
    session: async (id: string) => {
      fetched.push(id)
      return detail(id)
    },
    programs: async () => [program],
  })

  const data = await fetchServerData(api, new Set(['s0', 's100']))
  assert.equal(fetched.length, 99)
  assert.deepEqual(fetched.slice(0, 2), ['s1', 's2'])
  assert.equal(data.programs.length, 1)
  assert.equal(data.programs[0]!.summary.id, '7')
  assert.deepEqual(data.unsupported, [])
})
