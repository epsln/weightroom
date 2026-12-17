/** Portable, versioned local backup. Auth tokens are deliberately never included. */
import { SCHEMA_VERSION } from './db/schema'
import { insert, type Param, type Sql } from './repo/sql'
import type { Draft } from './workout'
import type { PendingUpload } from './queue'

export const BACKUP_FORMAT = 'weightroom.backup/v1'
const SUPPORTED_SCHEMAS = [2, SCHEMA_VERSION]
// Parent tables precede dependent rows, so restored foreign keys are checked throughout.
export const TABLES = ['profile', 'exercises', 'programs', 'program_days', 'program_prescriptions', 'enrollments', 'training_maxes', 'bodyweight', 'sessions', 'sets', 'outbox', 'tombstones', 'sync_state'] as const
type Table = (typeof TABLES)[number]
type Row = Record<string, Param>

export interface Backup {
  format: typeof BACKUP_FORMAT
  schema: number
  created_at: string
  tables: Record<Table, Row[]>
  draft: Draft | null
  queue: PendingUpload[]
}

export async function collectBackup(db: Sql, draft: Draft | null, queue: PendingUpload[]): Promise<Backup> {
  const tables = {} as Backup['tables']
  for (const table of TABLES) tables[table] = await db.getAllAsync<Row>(`SELECT * FROM ${table}`, [])
  // Sync cursors and server identity belong to the old installation, not the restored phone.
  tables.sync_state = []
  return { format: BACKUP_FORMAT, schema: SCHEMA_VERSION, created_at: new Date().toISOString(), tables, draft, queue }
}

export function parseBackup(value: unknown): Backup {
  if (!value || typeof value !== 'object') throw new Error('Invalid backup file')
  const backup = value as Backup
  if (backup.format !== BACKUP_FORMAT || !SUPPORTED_SCHEMAS.includes(backup.schema)) throw new Error('Unsupported backup format or database version. Update the app or choose a compatible backup.')
  if (!backup.tables || TABLES.some((t) => !Array.isArray(backup.tables[t]))) throw new Error('Backup has missing tables')
  if (Object.keys(backup.tables).some((t) => !TABLES.includes(t as Table))) throw new Error('Backup has unknown tables')
  if ('token' in backup || 'session' in backup) throw new Error('Backup contains unsupported authentication data')
  for (const table of TABLES) for (const row of backup.tables[table]) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`Invalid row in ${table}`)
    if (Object.values(row).some((v) => v !== null && typeof v !== 'number' && typeof v !== 'string')) throw new Error(`Invalid value in ${table}`)
  }
  if (!Array.isArray(backup.queue) || (backup.draft !== null && (typeof backup.draft !== 'object' || !backup.draft))) throw new Error('Invalid draft or upload queue')
  if (backup.queue.some((p) => !p || typeof p.id !== 'string' || typeof p.body !== 'object' || (p.destination != null && typeof p.destination !== 'string'))) throw new Error('Invalid pending upload')
  if (backup.tables.profile.length !== 1 || backup.tables.profile[0].id !== 1) throw new Error('Backup has no valid profile')
  if (!Number.isFinite(Date.parse(backup.created_at))) throw new Error('Invalid backup date')
  if (backup.queue.some((p) => p.destination && !/^https?:\/\/[^/]+/i.test(p.destination))) throw new Error('Invalid upload destination')
  // Neither authentication tokens nor a pending restore marker belong in a portable backup.
  if (backup.tables.sync_state.some((r) => r.key === 'backup_restore_state')) throw new Error('Backup was made during an incomplete restore')
  if (backup.draft && (typeof backup.draft.id !== 'string' || !Array.isArray(backup.draft.exercises))) throw new Error('Invalid active workout draft')
  if (backup.queue.some((p) => !Array.isArray(p.body?.exercises) || typeof p.body.finished_at !== 'string')) throw new Error('Invalid pending workout')
  return backup
}

/** Caller wraps this in a write transaction. Foreign keys and uniqueness reject malformed relationships. */
export async function replaceBackup(db: Sql, backup: Backup): Promise<void> {
  for (const table of [...TABLES].reverse()) await db.runAsync(`DELETE FROM ${table}`, [])
  for (const table of TABLES) if (table !== 'sync_state') await insert(db, table, backup.tables[table])
  // Outbox records are retained for audit but cannot be sent to a different server by accident.
  await db.runAsync("UPDATE outbox SET failed = 1, last_error = 'Restored from backup; not synced automatically'", [])
  await db.runAsync('INSERT INTO sync_state (key, value) VALUES (?, ?)', ['legacy_queue_imported', new Date().toISOString()])
  const invalid = await db.getAllAsync<{ table: string }>('PRAGMA foreign_key_check', [])
  if (invalid.length) throw new Error('Backup contains broken relationships')
}
