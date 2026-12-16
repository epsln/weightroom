/// <reference types="node" />
/**
 * Server address validation and HTTPS enforcement (#36): plain HTTP is rejected centrally
 * before any request, and Android cleartext-policy errors are translated defensively.
 */
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { ApiError, HTTPS_REQUIRED_MESSAGE, createApi, normalizeServer, validateServer } from '../src/lib/api'

const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

function mockFetch(handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  let calls = 0
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    calls++
    return handler(input, init)
  }) as typeof fetch
  return () => calls
}

test('a missing scheme defaults to HTTPS and trailing slashes are removed', () => {
  assert.equal(normalizeServer(' weightroom.example.com/ '), 'https://weightroom.example.com')
  assert.equal(normalizeServer('https://weightroom.example.com/'), 'https://weightroom.example.com')
  assert.equal(normalizeServer('http://weightroom.example.com/'), 'http://weightroom.example.com')
})

test('HTTPS addresses are accepted and normalized', () => {
  assert.equal(validateServer('weightroom.example.com/'), 'https://weightroom.example.com')
  assert.equal(validateServer('https://weightroom.example.com/'), 'https://weightroom.example.com')
})

test('plain HTTP is rejected with actionable HTTPS guidance', () => {
  assert.throws(
    () => validateServer('http://weightroom.example.com'),
    (e: unknown) =>
      e instanceof ApiError &&
      e.status === 400 &&
      e.message === HTTPS_REQUIRED_MESSAGE &&
      /HTTPS/.test(e.message) &&
      /Caddy/.test(e.message) &&
      /certificate/.test(e.message),
  )
})

test('malformed server addresses are rejected', () => {
  assert.throws(() => validateServer('https://'), (e: unknown) => e instanceof ApiError && e.status === 400)
  assert.throws(() => validateServer(''), (e: unknown) => e instanceof ApiError && e.status === 400)
})

test('every API path rejects HTTP before fetching', async () => {
  const calls = mockFetch(async () => new Response('{}'))
  const api = createApi('http://weightroom.example.com', null)
  await assert.rejects(
    api.profile(),
    (e: unknown) => e instanceof ApiError && e.status === 400 && e.message === HTTPS_REQUIRED_MESSAGE,
  )
  assert.equal(calls(), 0)
})

test('an Android cleartext-policy rejection is shown as an HTTPS requirement, not a raw native error', async () => {
  mockFetch(async () => {
    throw new Error(
      'Network request failed: java.net.UnknownServiceException: CLEARTEXT communication to 192.0.2.1 is not permitted by network security policy',
    )
  })
  const api = createApi('https://weightroom.example.com', null)
  await assert.rejects(
    api.profile(),
    (e: unknown) =>
      e instanceof ApiError &&
      e.status === 400 &&
      e.message === HTTPS_REQUIRED_MESSAGE &&
      !/UnknownServiceException/.test(e.message),
  )
})
