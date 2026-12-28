"""SQLite schema and connection helpers."""

from __future__ import annotations

import sqlite3
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS raw_sessions (
    id          TEXT PRIMARY KEY,
    finished_at TEXT,
    payload     JSON NOT NULL,
    fetched_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    id          TEXT PRIMARY KEY,
    finished_at TEXT,
    date        TEXT NOT NULL,
    iso_year    INT NOT NULL,
    iso_week    INT NOT NULL,
    program     TEXT,
    title       TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_date ON sessions(date);
CREATE INDEX IF NOT EXISTS idx_sessions_week ON sessions(iso_year, iso_week);

CREATE TABLE IF NOT EXISTS sets (
    id           INTEGER PRIMARY KEY,
    session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    exercise_idx INT NOT NULL,
    exercise     TEXT NOT NULL,
    lift         TEXT NULL,
    set_idx      INT NOT NULL,
    weight_kg    REAL NOT NULL,
    reps         INT NOT NULL,
    volume_kg    REAL NOT NULL,
    e1rm_kg      REAL NULL
);
CREATE INDEX IF NOT EXISTS idx_sets_session ON sets(session_id);
CREATE INDEX IF NOT EXISTS idx_sets_lift ON sets(lift);

CREATE TABLE IF NOT EXISTS bodyweight (
    date TEXT PRIMARY KEY,
    kg   REAL NOT NULL
);

-- Single-row user profile (id is always 1). Boostcamp secrets are Fernet-encrypted.
CREATE TABLE IF NOT EXISTS profile (
    id                  INTEGER PRIMARY KEY CHECK (id = 1),
    name                TEXT NULL,
    sex                 TEXT NULL CHECK (sex IN ('m', 'f', 'other')),
    dots_formula        TEXT NOT NULL DEFAULT 'm' CHECK (dots_formula IN ('m', 'f')),
    units               TEXT NOT NULL DEFAULT 'kg' CHECK (units IN ('kg', 'lb')),
    height_cm           REAL NULL,
    birth_year          INT NULL,
    training_start      TEXT NULL,
    sync_interval_hours INT NULL,
    lift_map            JSON NULL,
    refresh_token_enc   TEXT NULL,
    api_key_enc         TEXT NULL,
    onboarded_at        TEXT NULL,
    updated_at          TEXT NULL
);
INSERT OR IGNORE INTO profile (id) VALUES (1);

CREATE TABLE IF NOT EXISTS sync_log (
    id            INTEGER PRIMARY KEY,
    started_at    TEXT NOT NULL,
    finished_at   TEXT,
    ok            INT NOT NULL DEFAULT 0,
    sessions_seen INT,
    error         TEXT NULL
);


-- Companion app: exercise library, programs and enrollments.
CREATE TABLE IF NOT EXISTS exercises (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    lift       TEXT NULL CHECK (lift IN ('squat', 'bench', 'deadlift')),
    equipment  TEXT NULL,
    notes      TEXT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS training_maxes (
    exercise_id INTEGER PRIMARY KEY REFERENCES exercises(id) ON DELETE CASCADE,
    weight_kg   REAL NOT NULL CHECK (weight_kg > 0),
    updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS programs (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL,
    description   TEXT NULL,
    weeks_count   INT NOT NULL DEFAULT 1 CHECK (weeks_count >= 1),
    days_per_week INT NOT NULL DEFAULT 1 CHECK (days_per_week >= 1),
    repeat        INT NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS program_days (
    id         INTEGER PRIMARY KEY,
    program_id INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    week_num   INT NOT NULL CHECK (week_num >= 1),
    day_num    INT NOT NULL CHECK (day_num >= 1),
    title      TEXT NULL,
    UNIQUE (program_id, week_num, day_num)
);

CREATE TABLE IF NOT EXISTS program_prescriptions (
    id               INTEGER PRIMARY KEY,
    program_day_id   INTEGER NOT NULL REFERENCES program_days(id) ON DELETE CASCADE,
    order_idx        INT NOT NULL,
    exercise_id      INTEGER NOT NULL REFERENCES exercises(id),
    sets_count       INT NOT NULL CHECK (sets_count >= 1),
    rep_min          INT NOT NULL CHECK (rep_min >= 0),
    rep_max          INT NULL,
    set_type         TEXT NOT NULL DEFAULT 'working'
                     CHECK (set_type IN ('warmup', 'working', 'amrap', 'dropset')),
    progression_type TEXT NOT NULL DEFAULT 'rpe'
                     CHECK (progression_type IN ('rpe', 'rir', 'pct_1rm', 'linear', 'double', 'staged')),
    target_rpe       REAL NULL CHECK (target_rpe IS NULL OR target_rpe BETWEEN 1 AND 10),
    target_rir       REAL NULL CHECK (target_rir IS NULL OR target_rir >= 0),
    target_pct_1rm   REAL NULL CHECK (target_pct_1rm IS NULL OR target_pct_1rm BETWEEN 0 AND 1.5),
    increment_kg     REAL NULL,
    rest_sec         INT NULL,
    notes            TEXT NULL,
    staged_rule_json TEXT NULL
);
CREATE INDEX IF NOT EXISTS idx_prescriptions_day ON program_prescriptions(program_day_id);

CREATE TABLE IF NOT EXISTS enrollments (
    id           INTEGER PRIMARY KEY,
    program_id   INTEGER NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
    started_at   TEXT NOT NULL,
    current_week INT NOT NULL DEFAULT 1,
    current_day  INT NOT NULL DEFAULT 1,
    active       INT NOT NULL DEFAULT 1,
    finished_at  TEXT NULL
);

-- Per-enrollment automatic stage progression state (GZCLP stages, working weight, cycle start).
CREATE TABLE IF NOT EXISTS program_progression_state (
    enrollment_id          INTEGER NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
    program_day_id         INTEGER NOT NULL REFERENCES program_days(id) ON DELETE CASCADE,
    exercise_id            INTEGER NOT NULL REFERENCES exercises(id),
    occurrence             INTEGER NOT NULL DEFAULT 0,
    stage_idx              INTEGER NOT NULL DEFAULT 0,
    weight_kg              REAL NOT NULL CHECK (weight_kg >= 0),
    cycle_start_weight_kg  REAL NOT NULL CHECK (cycle_start_weight_kg >= 0),
    updated_at             TEXT NOT NULL,
    PRIMARY KEY (enrollment_id, program_day_id, exercise_id, occurrence)
);

-- API access tokens (dashboard sessions and mobile devices). Only the SHA-256 is stored.
CREATE TABLE IF NOT EXISTS api_tokens (
    id           INTEGER PRIMARY KEY,
    token_hash   TEXT NOT NULL UNIQUE,
    name         TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    last_used_at TEXT NULL
);
"""

# Columns added after the first release. Applied idempotently on startup:
# (table, column, definition).
COLUMN_MIGRATIONS: tuple[tuple[str, str, str], ...] = (
    ("sessions", "source", "TEXT NOT NULL DEFAULT 'boostcamp'"),
    ("sessions", "enrollment_id", "INTEGER NULL"),
    ("sessions", "program_day_id", "INTEGER NULL"),
    ("sessions", "duration_sec", "INT NULL"),
    ("sessions", "notes", "TEXT NULL"),
    ("sets", "rpe", "REAL NULL"),
    ("sets", "rir", "REAL NULL"),
    ("sets", "set_type", "TEXT NOT NULL DEFAULT 'working'"),
    ("sets", "target_reps", "TEXT NULL"),
    ("sets", "target_weight_kg", "REAL NULL"),
    ("sets", "notes", "TEXT NULL"),
    ("profile", "plate_step_kg", "REAL NOT NULL DEFAULT 2.5"),
    # Optional per-set prescriptions (ramps, pyramids, 5/3/1...): JSON list of SetIn.
    ("program_prescriptions", "sets_json", "TEXT NULL"),
    ("program_prescriptions", "double_trigger", "TEXT NULL"),
    ("program_prescriptions", "amrap_rule_json", "TEXT NULL"),
    ("program_prescriptions", "staged_rule_json", "TEXT NULL"),
    ("programs", "repeat", "INTEGER NOT NULL DEFAULT 0"),
)

POST_MIGRATION = """
CREATE INDEX IF NOT EXISTS idx_sessions_source ON sessions(source);
CREATE INDEX IF NOT EXISTS idx_sets_exercise ON sets(exercise COLLATE NOCASE);
-- At most one active enrollment.
CREATE UNIQUE INDEX IF NOT EXISTS idx_enrollments_active ON enrollments(active) WHERE active = 1;
"""


def connect(path: str) -> sqlite3.Connection:
    if path != ":memory:":
        Path(path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    if path != ":memory:":
        conn.execute("PRAGMA journal_mode = WAL")
    return conn


def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA)
    migrate(conn)
    conn.executescript(POST_MIGRATION)
    conn.commit()


def _columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}


def migrate(conn: sqlite3.Connection) -> None:
    """Add columns introduced after the initial schema to existing databases."""
    for table, column, definition in COLUMN_MIGRATIONS:
        if column not in _columns(conn, table):
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
    conn.commit()
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'program_prescriptions'"
    ).fetchone()
    if row and "'staged'" not in row["sql"]:
        cols = ", ".join(r[1] for r in conn.execute("PRAGMA table_info(program_prescriptions)"))
        conn.execute("PRAGMA foreign_keys = OFF")
        try:
            conn.execute("""
                CREATE TABLE program_prescriptions_new (
                    id               INTEGER PRIMARY KEY,
                    program_day_id   INTEGER NOT NULL REFERENCES program_days(id) ON DELETE CASCADE,
                    order_idx        INTEGER NOT NULL,
                    exercise_id      INTEGER NOT NULL REFERENCES exercises(id),
                    sets_count       INTEGER NOT NULL CHECK (sets_count >= 1),
                    rep_min          INTEGER NOT NULL CHECK (rep_min >= 0),
                    rep_max          INTEGER NULL,
                    set_type         TEXT NOT NULL DEFAULT 'working'
                                     CHECK (set_type IN ('warmup', 'working', 'amrap', 'dropset')),
                    progression_type TEXT NOT NULL DEFAULT 'rpe'
                                     CHECK (progression_type IN ('rpe', 'rir', 'pct_1rm', 'linear', 'double', 'staged')),
                    target_rpe       REAL NULL CHECK (target_rpe IS NULL OR target_rpe BETWEEN 1 AND 10),
                    target_rir       REAL NULL CHECK (target_rir IS NULL OR target_rir >= 0),
                    target_pct_1rm   REAL NULL CHECK (target_pct_1rm IS NULL OR target_pct_1rm BETWEEN 0 AND 1.5),
                    increment_kg     REAL NULL,
                    rest_sec         INT NULL,
                    notes            TEXT NULL,
                    sets_json        TEXT NULL,
                    double_trigger   TEXT NULL,
                    amrap_rule_json  TEXT NULL,
                    staged_rule_json TEXT NULL
                )
            """)
            conn.execute(
                f"INSERT INTO program_prescriptions_new ({cols}) SELECT {cols} FROM program_prescriptions"
            )
            conn.execute("DROP TABLE program_prescriptions")
            conn.execute("ALTER TABLE program_prescriptions_new RENAME TO program_prescriptions")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_prescriptions_day ON program_prescriptions(program_day_id)")
            conn.commit()
        finally:
            conn.execute("PRAGMA foreign_keys = ON")
