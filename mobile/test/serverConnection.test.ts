/// <reference types="node" />
/**
 * Server onboarding state (#37): sessions are only committed after import succeeds,
 * failed or skipped attempts are discarded, and retrying works without losing settings.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Api } from '../src/lib/api'
import {
  CancelledConnection,
  connectAndImport,
  parseStoredSession,
  type ImportSummary,
  type PendingConnection,
} from '../src/lib/serverConnection'

const pending: PendingConnection = {
  session: { server: 'https://weightroom.example.com', token: 'token-1' },
  api: {} as Api,
}

const summary: ImportSummary = { sessions: 2, programs: 1, trainingMaxes: 3, bodyweight: 4, unsupported: [] }

test('stored HTTPS and explicit HTTP sessions load, while invalid ones are rejected', () => {
  assert.deepEqual(parseStoredSession(JSON.stringify({ server: 'https://weightroom.example.com', token: 't' })), {
    server: 'https://weightroom.example.com',
    token: 't',
  })
  assert.deepEqual(parseStoredSession(JSON.stringify({ server: 'weightroom.example.com/', token: null })), {
    server: 'https://weightroom.example.com',
    token: null,
  })
  assert.deepEqual(parseStoredSession(JSON.stringify({ server: 'http://192.168.1.10:8000/', token: 't' })), {
    server: 'http://192.168.1.10:8000',
    token: 't',
  })
  assert.equal(parseStoredSession(JSON.stringify({ server: 'ftp://weightroom.example.com', token: 't' })), null)
  assert.equal(parseStoredSession('not json'), null)
})

test('a session is only returned after a successful import', async () => {
  const events: string[] = []
  const result = await connectAndImport({
    rawServer: 'weightroom.example.com',
    password: 'pw',
    deviceName: 'Phone',
    authenticate: async () => {
      events.push('authenticate')
      return pending
    },
    importFromServer: async () => {
      events.push('import')
      return summary
    },
    discard: async () => {
      events.push('discard')
    },
  })
  assert.deepEqual(events, ['authenticate', 'import'])
  assert.equal(result.pending, pending)
  assert.deepEqual(result.result, summary)
})

test('a connection failure propagates and discards nothing', async () => {
  let discarded = 0
  await assert.rejects(
    connectAndImport({
      rawServer: 'weightroom.example.com',
      password: 'wrong',
      deviceName: 'Phone',
      authenticate: async () => {
        throw new Error('Incorrect password')
      },
      importFromServer: async () => summary,
      discard: async () => {
        discarded++
      },
    }),
    /Incorrect password/,
  )
  assert.equal(discarded, 0)
})

test('an import failure discards the pending connection and does not commit it', async () => {
  let discarded = 0
  await assert.rejects(
    connectAndImport({
      rawServer: 'weightroom.example.com',
      password: 'pw',
      deviceName: 'Phone',
      authenticate: async () => pending,
      importFromServer: async () => {
        throw new Error('Could not import programs: server unavailable')
      },
      discard: async () => {
        discarded++
      },
    }),
    /Could not import programs/,
  )
  assert.equal(discarded, 1)
})

test('skipping before connecting does not authenticate', async () => {
  let authenticated = 0
  await assert.rejects(
    connectAndImport({
      rawServer: 'weightroom.example.com',
      password: 'pw',
      deviceName: 'Phone',
      isActive: () => false,
      authenticate: async () => {
        authenticated++
        return pending
      },
      importFromServer: async () => summary,
    }),
    (e: unknown) => e instanceof CancelledConnection,
  )
  assert.equal(authenticated, 0)
})

test('skipping during import cancels and discards the pending connection', async () => {
  let active = true
  let discarded = 0
  await assert.rejects(
    connectAndImport({
      rawServer: 'weightroom.example.com',
      password: 'pw',
      deviceName: 'Phone',
      isActive: () => active,
      authenticate: async () => pending,
      importFromServer: async () => {
        active = false
        return summary
      },
      discard: async () => {
        discarded++
      },
    }),
    (e: unknown) => e instanceof CancelledConnection,
  )
  assert.equal(discarded, 1)
})

test('retrying after an import failure keeps the entered server details', async () => {
  const seen: { server: string; password: string }[] = []
  let attempts = 0
  let discarded = 0
  const options = {
    rawServer: 'weightroom.example.com',
    password: 'pw',
    deviceName: 'Phone',
    authenticate: async (rawServer: string, password: string) => {
      seen.push({ server: rawServer, password })
      return pending
    },
    importFromServer: async () => {
      attempts++
      if (attempts === 1) throw new Error('Could not import history')
      return summary
    },
    discard: async () => {
      discarded++
    },
  }

  await assert.rejects(connectAndImport(options), /Could not import history/)
  assert.equal(discarded, 1)

  const result = await connectAndImport(options)
  assert.deepEqual(result.result, summary)
  assert.equal(discarded, 1)
  assert.deepEqual(seen, [
    { server: 'weightroom.example.com', password: 'pw' },
    { server: 'weightroom.example.com', password: 'pw' },
  ])
})
