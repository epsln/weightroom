/**
 * Minimal database interface used by the repositories. `expo-sqlite`'s SQLiteDatabase
 * satisfies it; the tests use an adapter over `node:sqlite`. Repositories never open
 * transactions themselves: callers run them inside `write()` (lib/db).
 */
export type Param = string | number | null

export interface Sql {
  getAllAsync<T>(source: string, params: Param[]): Promise<T[]>
  getFirstAsync<T>(source: string, params: Param[]): Promise<T | null>
  runAsync(source: string, params: Param[]): Promise<{ changes: number; lastInsertRowId: number }>
  execAsync(source: string): Promise<void>
}

/** Rejected change; `status` mirrors the HTTP status the server would use. */
export class RepoError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message)
  }
}

/** UTC timestamp, same format as the backend (`2026-03-02T18:30:00+00:00`). */
export function nowIso(): string {
  return new Date().toISOString().replace(/\.\d+Z$/, '+00:00')
}

let idFactory: () => string = () => {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (!c?.randomUUID) throw new Error('No uuid generator: call setIdFactory() at startup')
  return c.randomUUID()
}

/** The app passes expo-crypto's randomUUID at startup (Hermes has no crypto.randomUUID). */
export function setIdFactory(f: () => string) {
  idFactory = f
}

export const newId = () => idFactory()

export async function scalar<T extends Param>(db: Sql, source: string, params: Param[] = []): Promise<T | null> {
  const row = await db.getFirstAsync<Record<string, T>>(source, params)
  return row ? (Object.values(row)[0] ?? null) : null
}

export async function insert(db: Sql, table: string, rows: Record<string, Param>[]): Promise<void> {
  for (const row of rows) {
    const cols = Object.keys(row)
    await db.runAsync(
      `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      cols.map((c) => row[c]),
    )
  }
}

/** Remember a local change for the next sync. Payload null = send the record's current state. */
export async function outbox(
  db: Sql,
  entity: string,
  entityId: string,
  kind: 'upsert' | 'delete',
  payload: unknown = null,
): Promise<void> {
  if (kind === 'delete') {
    await db.runAsync('INSERT OR REPLACE INTO tombstones (entity, entity_id, deleted_at) VALUES (?, ?, ?)', [
      entity,
      entityId,
      nowIso(),
    ])
  }
  await db.runAsync(
    'INSERT INTO outbox (op_id, entity, entity_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [newId(), entity, entityId, kind, payload == null ? null : JSON.stringify(payload), nowIso()],
  )
}
