import * as SQLite from 'expo-sqlite'
import { MIGRATIONS, SCHEMA_VERSION } from './schema'

export type Db = SQLite.SQLiteDatabase

const NAME = 'weightroom.db'

/** Bring `db` to the latest schema. Each step runs in its own transaction. */
export async function migrate(db: Db): Promise<void> {
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version')
  let version = row?.user_version ?? 0
  if (version > SCHEMA_VERSION) {
    throw new Error(`Database version ${version} is newer than this app (${SCHEMA_VERSION}). Update the app.`)
  }
  while (version < SCHEMA_VERSION) {
    const sql = MIGRATIONS[version]
    const next = version + 1
    await db.withTransactionAsync(async () => {
      await db.execAsync(sql)
      // PRAGMA can't take bound parameters; `next` is a number we control.
      await db.execAsync(`PRAGMA user_version = ${next}`)
    })
    version = next
  }
}

let opening: Promise<Db> | null = null

/** The app's database, opened and migrated once. */
export function getDb(): Promise<Db> {
  opening ??= (async () => {
    const db = await SQLite.openDatabaseAsync(NAME)
    try {
      await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
      await migrate(db)
      return db
    } catch (e) {
      await db.closeAsync()
      throw e
    }
  })().catch((e) => {
    opening = null
    throw e
  })
  return opening
}

let tail: Promise<unknown> = Promise.resolve()

/**
 * Run `fn` inside a transaction, after every write queued before it. All writes go through
 * here so a workout save and a sync never interleave (`withTransactionAsync` would otherwise
 * pull concurrent queries into the same transaction).
 */
export function write<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const run = tail.then(async () => {
    const db = await getDb()
    let out!: T
    await db.withTransactionAsync(async () => {
      out = await fn(db)
    })
    return out
  })
  tail = run.catch(() => {})
  return run
}

/** Read without waiting for queued writes. */
export async function read<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  return fn(await getDb())
}
