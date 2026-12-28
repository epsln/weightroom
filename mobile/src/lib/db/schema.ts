/**
 * Local database schema. Mirrors the backend tables (`backend/app/db.py`) with two changes:
 * - records created on the phone need ids before the server knows them, so programs, days,
 *   prescriptions, exercises and enrollments use a text uuid `id`, and `server_id` keeps the
 *   server's integer id once synced;
 * - sync bookkeeping: `revision`/`updated_at` per record, `outbox`, `tombstones`, `sync_state`.
 *
 * Weights are kg. Dates are local `YYYY-MM-DD`; `finished_at` is naive local time like the server.
 */

/** Each entry upgrades the database from version index to index + 1. Never edit a shipped entry. */
export const MIGRATIONS: string[] = [
  // 1: initial schema
  `
CREATE TABLE sessions (
    id             TEXT PRIMARY KEY,
    finished_at    TEXT,
    date           TEXT NOT NULL,
    iso_year       INTEGER NOT NULL,
    iso_week       INTEGER NOT NULL,
    program        TEXT,
    title          TEXT,
    source         TEXT NOT NULL DEFAULT 'companion' CHECK (source IN ('boostcamp', 'companion')),
    enrollment_id  TEXT NULL,
    program_day_id TEXT NULL,
    duration_sec   INTEGER NULL,
    notes          TEXT NULL,
    revision       INTEGER NOT NULL DEFAULT 0,
    updated_at     TEXT NOT NULL
);
CREATE INDEX idx_sessions_date ON sessions(date);
CREATE INDEX idx_sessions_week ON sessions(iso_year, iso_week);
CREATE INDEX idx_sessions_enrollment ON sessions(enrollment_id, program_day_id);

CREATE TABLE sets (
    id               INTEGER PRIMARY KEY,
    session_id       TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    exercise_idx     INTEGER NOT NULL,
    exercise         TEXT NOT NULL,
    lift             TEXT NULL,
    set_idx          INTEGER NOT NULL,
    weight_kg        REAL NOT NULL,
    reps             INTEGER NOT NULL,
    volume_kg        REAL NOT NULL,
    e1rm_kg          REAL NULL,
    rpe              REAL NULL,
    rir              REAL NULL,
    set_type         TEXT NOT NULL DEFAULT 'working',
    target_reps      TEXT NULL,
    target_weight_kg REAL NULL,
    notes            TEXT NULL
);
CREATE INDEX idx_sets_session ON sets(session_id);
CREATE INDEX idx_sets_lift ON sets(lift);
CREATE INDEX idx_sets_exercise ON sets(exercise COLLATE NOCASE);

CREATE TABLE bodyweight (
    date       TEXT PRIMARY KEY,
    kg         REAL NOT NULL,
    updated_at TEXT NOT NULL
);

-- Single row (id = 1). Only what the app needs; Boostcamp secrets stay on the server.
CREATE TABLE profile (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    name          TEXT NULL,
    units         TEXT NOT NULL DEFAULT 'kg' CHECK (units IN ('kg', 'lb')),
    plate_step_kg REAL NOT NULL DEFAULT 2.5,
    dots_formula  TEXT NOT NULL DEFAULT 'm' CHECK (dots_formula IN ('m', 'f')),
    lift_map      TEXT NULL,
    onboarded_at  TEXT NULL,
    updated_at    TEXT NOT NULL
);

CREATE TABLE exercises (
    id         TEXT PRIMARY KEY,
    server_id  INTEGER NULL UNIQUE,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    lift       TEXT NULL CHECK (lift IN ('squat', 'bench', 'deadlift')),
    equipment  TEXT NULL,
    notes      TEXT NULL,
    created_at TEXT NOT NULL,
    revision   INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
);

CREATE TABLE training_maxes (
    exercise_id TEXT PRIMARY KEY REFERENCES exercises(id) ON DELETE CASCADE,
    weight_kg   REAL NOT NULL CHECK (weight_kg > 0),
    updated_at  TEXT NOT NULL,
    revision    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE programs (
    id            TEXT PRIMARY KEY,
    server_id     INTEGER NULL UNIQUE,
    name          TEXT NOT NULL,
    description   TEXT NULL,
    weeks_count   INTEGER NOT NULL DEFAULT 1 CHECK (weeks_count >= 1),
    days_per_week INTEGER NOT NULL DEFAULT 1 CHECK (days_per_week >= 1),
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    revision      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE program_days (
    id         TEXT PRIMARY KEY,
    server_id  INTEGER NULL UNIQUE,
    program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    week_num   INTEGER NOT NULL CHECK (week_num >= 1),
    day_num    INTEGER NOT NULL CHECK (day_num >= 1),
    title      TEXT NULL,
    UNIQUE (program_id, week_num, day_num)
);

CREATE TABLE program_prescriptions (
    id               TEXT PRIMARY KEY,
    program_day_id   TEXT NOT NULL REFERENCES program_days(id) ON DELETE CASCADE,
    order_idx        INTEGER NOT NULL,
    exercise_id      TEXT NOT NULL REFERENCES exercises(id),
    sets_count       INTEGER NOT NULL CHECK (sets_count >= 1),
    rep_min          INTEGER NOT NULL CHECK (rep_min >= 0),
    rep_max          INTEGER NULL,
    set_type         TEXT NOT NULL DEFAULT 'working' CHECK (set_type IN ('working', 'amrap', 'dropset')),
    progression_type TEXT NOT NULL DEFAULT 'rpe' CHECK (progression_type IN ('rpe', 'rir', 'pct_1rm', 'linear', 'double')),
    target_rpe       REAL NULL,
    target_rir       REAL NULL,
    target_pct_1rm   REAL NULL,
    increment_kg     REAL NULL,
    double_trigger   TEXT NULL,
    rest_sec         INTEGER NULL,
    notes            TEXT NULL,
    sets_json        TEXT NULL,
    amrap_rule_json  TEXT NULL
);
CREATE INDEX idx_prescriptions_day ON program_prescriptions(program_day_id);

CREATE TABLE enrollments (
    id           TEXT PRIMARY KEY,
    server_id    INTEGER NULL UNIQUE,
    program_id   TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    started_at   TEXT NOT NULL,
    current_week INTEGER NOT NULL DEFAULT 1,
    current_day  INTEGER NOT NULL DEFAULT 1,
    active       INTEGER NOT NULL DEFAULT 1,
    finished_at  TEXT NULL,
    revision     INTEGER NOT NULL DEFAULT 0,
    updated_at   TEXT NOT NULL
);
-- At most one active enrollment.
CREATE UNIQUE INDEX idx_enrollments_active ON enrollments(active) WHERE active = 1;

-- Local changes waiting to reach the server, in order. Written in the same transaction as the change.
CREATE TABLE outbox (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    op_id      TEXT NOT NULL UNIQUE,
    entity     TEXT NOT NULL,
    entity_id  TEXT NOT NULL,
    kind       TEXT NOT NULL CHECK (kind IN ('upsert', 'delete')),
    payload    TEXT NULL,
    created_at TEXT NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NULL,
    -- Set when the server rejected the op: it is no longer retried automatically.
    failed     INTEGER NOT NULL DEFAULT 0
);

-- Deleted records, so a later pull does not bring them back before the delete is pushed.
CREATE TABLE tombstones (
    entity     TEXT NOT NULL,
    entity_id  TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    PRIMARY KEY (entity, entity_id)
);

-- Key/value sync bookkeeping: server identity, pull cursor, last sync time...
CREATE TABLE sync_state (
    key   TEXT PRIMARY KEY,
    value TEXT NULL
);

INSERT INTO profile (id, updated_at) VALUES (1, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
`,
  // 2: original upload destination survives after the pending queue entry is sent.
  `ALTER TABLE sessions ADD COLUMN upload_destination TEXT NULL;`,
  // 3: repeating programs, staged progression rules (e.g. GZCLP) and progression state.
  `
ALTER TABLE programs ADD COLUMN repeat INTEGER NOT NULL DEFAULT 0;
CREATE TABLE program_prescriptions_new (
    id               TEXT PRIMARY KEY,
    program_day_id   TEXT NOT NULL REFERENCES program_days(id) ON DELETE CASCADE,
    order_idx        INTEGER NOT NULL,
    exercise_id      TEXT NOT NULL REFERENCES exercises(id),
    sets_count       INTEGER NOT NULL CHECK (sets_count >= 1),
    rep_min          INTEGER NOT NULL CHECK (rep_min >= 0),
    rep_max          INTEGER NULL,
    set_type         TEXT NOT NULL DEFAULT 'working' CHECK (set_type IN ('working', 'amrap', 'dropset')),
    progression_type TEXT NOT NULL DEFAULT 'rpe' CHECK (progression_type IN ('rpe', 'rir', 'pct_1rm', 'linear', 'double', 'staged')),
    target_rpe       REAL NULL,
    target_rir       REAL NULL,
    target_pct_1rm   REAL NULL,
    increment_kg     REAL NULL,
    double_trigger   TEXT NULL,
    rest_sec         INTEGER NULL,
    notes            TEXT NULL,
    sets_json        TEXT NULL,
    amrap_rule_json  TEXT NULL,
    staged_rule_json TEXT NULL
);
INSERT INTO program_prescriptions_new
    (id, program_day_id, order_idx, exercise_id, sets_count, rep_min, rep_max, set_type,
     progression_type, target_rpe, target_rir, target_pct_1rm, increment_kg, double_trigger,
     rest_sec, notes, sets_json, amrap_rule_json)
SELECT id, program_day_id, order_idx, exercise_id, sets_count, rep_min, rep_max, set_type,
     progression_type, target_rpe, target_rir, target_pct_1rm, increment_kg, double_trigger,
     rest_sec, notes, sets_json, amrap_rule_json
FROM program_prescriptions;
DROP TABLE program_prescriptions;
ALTER TABLE program_prescriptions_new RENAME TO program_prescriptions;
CREATE INDEX idx_prescriptions_day ON program_prescriptions(program_day_id);
CREATE TABLE program_progression_state (
    enrollment_id              TEXT NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
    program_day_id             TEXT NOT NULL REFERENCES program_days(id) ON DELETE CASCADE,
    exercise_id                TEXT NOT NULL REFERENCES exercises(id),
    occurrence                 INTEGER NOT NULL DEFAULT 0,
    stage_idx                  INTEGER NOT NULL DEFAULT 0,
    weight_kg                  REAL NOT NULL CHECK (weight_kg >= 0),
    cycle_start_weight_kg      REAL NOT NULL CHECK (cycle_start_weight_kg >= 0),
    updated_at                 TEXT NOT NULL,
    PRIMARY KEY (enrollment_id, program_day_id, exercise_id, occurrence)
);
`,
]

export const SCHEMA_VERSION = MIGRATIONS.length
