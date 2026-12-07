/// <reference types="node" />
/** Shared test helpers: an in-memory database over node:sqlite with the app's schema. */
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { MIGRATIONS } from '../src/lib/db/schema'
import { setIdFactory, type Param, type Sql } from '../src/lib/repo/sql'

setIdFactory(randomUUID)

const plain = <T>(row: unknown): T => (row == null ? (null as T) : ({ ...(row as object) } as T))

export function memoryDb(): Sql & { raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:')
  raw.exec('PRAGMA foreign_keys = ON')
  for (const sql of MIGRATIONS) raw.exec(sql)
  return {
    raw,
    async getAllAsync<T>(source: string, params: Param[]) {
      return raw
        .prepare(source)
        .all(...params)
        .map((r) => plain<T>(r))
    },
    async getFirstAsync<T>(source: string, params: Param[]) {
      return plain<T | null>(raw.prepare(source).get(...params) ?? null)
    },
    async runAsync(source: string, params: Param[]) {
      const r = raw.prepare(source).run(...params)
      return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) }
    },
    async execAsync(source: string) {
      raw.exec(source)
    },
  }
}

const VOLATILE = new Set(['created_at', 'updated_at', 'started_at', 'revision'])

/** Drop ids and timestamps, which legitimately differ between the server and the phone. */
export function strip(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(strip)
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v)
        .filter(([k]) => !(k === 'id' || k.endsWith('_id') || k.endsWith('_ids') || VOLATILE.has(k)))
        .map(([k, x]) => [k, strip(x)]),
    )
  }
  return v
}
