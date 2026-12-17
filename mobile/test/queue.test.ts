/**
 * Regression coverage for pending uploads staying bound to their original server (#17):
 * switching servers, reconnecting, legacy entries and in-flight connection changes.
 * The queue is driven over a plain in-memory store.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ApiError, type Api, type WorkoutUpload } from '../src/lib/api'
import { createQueue, type PendingUpload } from '../src/lib/queue'
import type { Store } from '../src/lib/store'

const A = 'https://a.example.com'
const B = 'https://b.example.com'

function upload(title: string): WorkoutUpload {
  return { title, finished_at: '2027-01-01T18:00:00', exercises: [{ name: 'Squat', sets: [{ weight_kg: 100, reps: 5 }] }] }
}

function fakeApi(putWorkout: (id: string, body: WorkoutUpload) => Promise<void>): Api {
  return { putWorkout } as unknown as Api
}

/** A queue over a plain in-memory store, one per test. */
function newQueue() {
  let value: PendingUpload[] = []
  const store: Store<PendingUpload[]> = {
    ready: Promise.resolve(),
    get: () => value,
    isLoaded: () => true,
    set: (next) => {
      value = typeof next === 'function' ? next(value) : next
    },
    subscribe: () => () => {},
  }
  return { queue: createQueue(store), read: () => value }
}

test('uploads are only sent to the server they belong to', async () => {
  const { queue, read } = newQueue()
  await queue.enqueue('wr-a-1', upload('A1'), A)
  await queue.enqueue('wr-b-1', upload('B1'), B)
  const sent: string[] = []
  const api = fakeApi(async (id) => { sent.push(id) })

  const forA = await queue.flush(api, A, () => true)
  assert.equal(forA.sent, 1)
  assert.deepEqual(sent, ['wr-a-1'])
  assert.deepEqual(read().map((p) => p.id), ['wr-b-1'])

  const forB = await queue.flush(api, B, () => true)
  assert.equal(forB.sent, 1)
  assert.deepEqual(sent, ['wr-a-1', 'wr-b-1'])
  assert.deepEqual(read(), [])
})

test('a server address is normalized when the upload is queued', async () => {
  const { queue, read } = newQueue()
  await queue.enqueue('wr-a-1', upload('A1'), 'a.example.com/')
  assert.equal(read()[0]!.destination, A)
})

test('explicit HTTP servers and legacy HTTP destinations are normalized and used for uploads', async () => {
  const { queue, read } = newQueue()
  await queue.enqueue('wr-http', upload('HTTP'), 'http://a.example.com/')
  assert.equal(read()[0]!.destination, 'http://a.example.com')

  queue.store.set([
    { id: 'wr-old-http', body: upload('Old HTTP'), destination: 'http://a.example.com', attempts: 0, error: null, lastTriedAt: null, paused: false },
  ])
  const sent: string[] = []
  const api = fakeApi(async (id) => { sent.push(id) })

  const result = await queue.flush(api, 'http://a.example.com', () => true)
  assert.equal(result.sent, 1)
  assert.deepEqual(sent, ['wr-old-http'])
  assert.equal((await queue.flush(api, A, () => true)).sent, 0)
})

test('legacy entries are never uploaded to a different server without explicit assignment', async () => {
  const { queue } = newQueue()
  queue.store.set([{ id: 'wr-legacy-1', body: upload('Legacy'), attempts: 0, error: null, lastTriedAt: null }])
  const sent: string[] = []
  const api = fakeApi(async (id) => { sent.push(id) })

  const result = await queue.flush(api, A, () => true)
  assert.equal(result.sent, 0)
  assert.deepEqual(sent, [])
  // Updating a legacy entry without assigning it first is refused.
  await assert.rejects(queue.enqueue('wr-legacy-1', upload('Updated'), A), /Assign the destination/)

  // Assigning is an explicit act; afterwards the upload goes to that server.
  queue.assignLegacy('wr-legacy-1', A)
  await queue.flush(api, A, () => true)
  assert.deepEqual(sent, ['wr-legacy-1'])
})

test('an assigned upload cannot be rerouted to another server while it is queued', async () => {
  const { queue, read } = newQueue()
  await queue.enqueue('wr-a-1', upload('A1'), A)
  await assert.rejects(queue.enqueue('wr-a-1', upload('A1 updated'), B), /another server/)
  // The refused update leaves the original entry untouched.
  assert.deepEqual(read().map((p) => [p.id, p.destination]), [['wr-a-1', A]])
})

test('a connection change during an in-flight flush stops the loop', async () => {
  const { queue, read } = newQueue()
  await queue.enqueue('wr-a-1', upload('A1'), A)
  await queue.enqueue('wr-a-2', upload('A2'), A)
  await queue.enqueue('wr-a-3', upload('A3'), A)
  let connected = A
  let dropped = false
  // Signing out while the first upload is in flight; later uploads stay connected.
  const api = fakeApi(async () => {
    if (!dropped) {
      dropped = true
      connected = ''
    }
  })

  const interrupted = await queue.flush(api, A, () => connected === A)
  assert.equal(interrupted.sent, 1)
  assert.deepEqual(read().map((p) => p.id), ['wr-a-2', 'wr-a-3'])

  // Another server never picks up the stranded uploads; the original server resumes them.
  connected = B
  assert.equal((await queue.flush(api, B, () => connected === B)).sent, 0)
  connected = A
  const resumed = await queue.flush(api, A, () => connected === A)
  assert.equal(resumed.sent, 2)
  assert.deepEqual(read(), [])
})

test('a rejected upload is not retried without an explicit retry', async () => {
  const { queue, read } = newQueue()
  await queue.enqueue('wr-a-1', upload('A1'), A)
  let calls = 0
  const api = fakeApi(async () => {
    calls++
    throw new ApiError('Rejected: nope', 422)
  })

  await queue.flush(api, A, () => true)
  await queue.flush(api, A, () => true)
  assert.equal(calls, 1)
  const entry = read()[0]!
  assert.equal(entry.error, 'Rejected: nope')
  assert.equal(entry.attempts, 1)

  await queue.flush(api, A, () => true, { retryFailed: true })
  assert.equal(calls, 2)
  assert.equal(read()[0]!.attempts, 2)
})

test('concurrent flushes for one server share a single run', async () => {
  const { queue, read } = newQueue()
  await queue.enqueue('wr-a-1', upload('A1'), A)
  let calls = 0
  const api = fakeApi(async () => { calls++ })

  const [first, second] = await Promise.all([queue.flush(api, A, () => true), queue.flush(api, A, () => true)])
  assert.equal(calls, 1)
  assert.equal(first.sent, 1)
  assert.equal(second.sent, 1)
  assert.deepEqual(read(), [])
})
