/// <reference types="node" />
/**
 * Server address validation: scheme-less addresses default to HTTPS, explicit HTTP is
 * allowed for trusted self-hosted servers, and plaintext/TLS errors get actionable messages.
 */
import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import {
  ApiError,
  CLEARTEXT_BLOCKED_MESSAGE,
  PLAINTEXT_TLS_MESSAGE,
  createApi,
  isInsecureServer,
  normalizeServer,
  validateServer,
} from '../src/lib/api'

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

test('HTTPS and explicit HTTP addresses are accepted and normalized', () => {
  assert.equal(validateServer('weightroom.example.com/'), 'https://weightroom.example.com')
  assert.equal(validateServer('https://weightroom.example.com/'), 'https://weightroom.example.com')
  assert.equal(validateServer('http://weightroom.example.com:8000/'), 'http://weightroom.example.com:8000')
  assert.equal(validateServer('192.168.1.10'), 'https://192.168.1.10')
})

test('insecure server detection follows the effective scheme', () => {
  assert.equal(isInsecureServer('http://192.168.1.10:8000'), true)
  assert.equal(isInsecureServer('192.168.1.10:8000'), false)
  assert.equal(isInsecureServer('https://weightroom.example.com'), false)
  assert.equal(isInsecureServer(''), false)
})

test('malformed server addresses are rejected', () => {
  assert.throws(() => validateServer('https://'), (e: unknown) => e instanceof ApiError && e.status === 400)
  assert.throws(() => validateServer(''), (e: unknown) => e instanceof ApiError && e.status === 400)
  assert.throws(() => validateServer('ftp://weightroom.example.com'), (e: unknown) => e instanceof ApiError && e.status === 400)
})

test('explicit HTTP requests are sent to the normalized server', async () => {
  let url = ''
  mockFetch(async (input) => {
    url = String(input)
    return new Response('{}', { status: 200 })
  })
  const api = createApi('http://weightroom.example.com:8000/', null)
  await api.profile()
  assert.equal(url, 'http://weightroom.example.com:8000/api/profile')
})

test('TLS against a plain HTTP server is explained instead of showing the raw native error', async () => {
  mockFetch(async () => {
    throw new Error('Network request failed: javax.net.ssl.SSLException: Unable to parse TLS packet header')
  })
  const api = createApi('https://weightroom.example.com:8000', null)
  await assert.rejects(
    api.profile(),
    (e: unknown) =>
      e instanceof ApiError &&
      e.status === 400 &&
      e.message === PLAINTEXT_TLS_MESSAGE &&
      !/TLS packet header/.test(e.message),
  )
})

test('a cleartext-policy rejection is shown as an actionable message, not a raw native error', async () => {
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
      e.message === CLEARTEXT_BLOCKED_MESSAGE &&
      !/UnknownServiceException/.test(e.message),
  )
})
