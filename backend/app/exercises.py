"""Exercise library and training maxes.

The library is seeded from every exercise name in history plus the lift mapping, and
new names are added whenever a workout is saved. `exercises.lift` mirrors the profile's
lift mapping (the single source of truth); changing it through the library edits the mapping.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterable
from datetime import UTC, date, datetime

from .config import LIFT_MAP
from .estimate import SetObs, estimate_1rm


class ExerciseError(ValueError):
    """Rejected change; `status` is the HTTP status to report."""

    def __init__(self, message: str, status: int = 409):
        super().__init__(message)
        self.status = status


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def ensure(conn: sqlite3.Connection, names: Iterable[str]) -> None:
    """Add missing names to the library. Does not commit (callers may be in a transaction)."""
    from .profile import exercise_to_lift

    mapping = None
    for raw in names:
        name = raw.strip()
        if not name:
            continue
        if conn.execute("SELECT 1 FROM exercises WHERE name = ?", (name,)).fetchone():
            continue
        mapping = mapping if mapping is not None else exercise_to_lift(conn)
        conn.execute(
            "INSERT INTO exercises (name, lift, created_at) VALUES (?, ?, ?)",
            (name, mapping.get(name), _now()),
        )


def seed(conn: sqlite3.Connection) -> None:
    """Idempotent: add every known exercise name and refresh `lift` from the mapping."""
    from .profile import exercise_to_lift

    mapping = exercise_to_lift(conn)
    names = [r[0] for r in conn.execute("SELECT DISTINCT exercise FROM sets")]
    with conn:
        ensure(conn, [*names, *LIFT_MAP, *mapping])
        for row in conn.execute("SELECT id, name, lift FROM exercises").fetchall():
            lift = mapping.get(row["name"].strip())
            if lift != row["lift"]:
                conn.execute("UPDATE exercises SET lift = ? WHERE id = ?", (lift, row["id"]))


def id_for(conn: sqlite3.Connection, name: str, create: bool = False) -> int | None:
    row = conn.execute("SELECT id FROM exercises WHERE name = ?", (name.strip(),)).fetchone()
    if row is None and create:
        ensure(conn, [name])
        row = conn.execute("SELECT id FROM exercises WHERE name = ?", (name.strip(),)).fetchone()
    return row["id"] if row else None


_LIST = """
    SELECT e.id, e.name, e.lift, e.equipment, e.notes, e.created_at,
           tm.weight_kg AS training_max_kg,
           (SELECT COUNT(*) FROM sets s WHERE s.exercise = e.name COLLATE NOCASE) AS sets
    FROM exercises e LEFT JOIN training_maxes tm ON tm.exercise_id = e.id
"""


def list_all(conn: sqlite3.Connection) -> list[dict]:
    return [dict(r) for r in conn.execute(_LIST + " ORDER BY sets DESC, e.name COLLATE NOCASE")]


def get(conn: sqlite3.Connection, exercise_id: int) -> dict | None:
    row = conn.execute(_LIST + " WHERE e.id = ?", (exercise_id,)).fetchone()
    return dict(row) if row else None


def _set_lift(conn: sqlite3.Connection, name: str, lift: str | None, old_name: str | None = None) -> bool:
    """Put `name` under `lift` in the profile mapping. Returns True when it changed."""
    from . import profile

    current = profile.lift_map(conn)
    new = {lf: [n for n in names if n.lower() not in {name.lower(), (old_name or name).lower()}]
           for lf, names in current.items()}
    if lift:
        new[lift].append(name)
    if {k: sorted(v) for k, v in new.items()} == {k: sorted(v) for k, v in current.items()}:
        return False
    profile.update(conn, {"lift_map": new})
    return True


def create(conn: sqlite3.Connection, fields: dict) -> tuple[dict, bool]:
    """Returns (exercise, lift_map_changed)."""
    name = fields["name"].strip()
    if id_for(conn, name) is not None:
        raise ExerciseError(f"An exercise named '{name}' already exists")
    with conn:
        cur = conn.execute(
            "INSERT INTO exercises (name, equipment, notes, created_at) VALUES (?, ?, ?, ?)",
            (name, fields.get("equipment"), fields.get("notes"), _now()),
        )
    changed = _set_lift(conn, name, fields.get("lift"))
    seed(conn)
    return get(conn, cur.lastrowid), changed


def update(conn: sqlite3.Connection, exercise_id: int, fields: dict) -> tuple[dict, bool]:
    ex = get(conn, exercise_id)
    if ex is None:
        raise ExerciseError("Exercise not found", 404)
    name = (fields.get("name") or ex["name"]).strip()
    if name != ex["name"]:
        if ex["sets"]:
            raise ExerciseError("Exercises with logged sets can't be renamed")
        other = id_for(conn, name)
        if other is not None and other != exercise_id:
            raise ExerciseError(f"An exercise named '{name}' already exists")
    with conn:
        conn.execute(
            "UPDATE exercises SET name = ?, equipment = ?, notes = ? WHERE id = ?",
            (name, fields.get("equipment", ex["equipment"]), fields.get("notes", ex["notes"]), exercise_id),
        )
    changed = False
    if "lift" in fields or name != ex["name"]:
        changed = _set_lift(conn, name, fields.get("lift", ex["lift"]), old_name=ex["name"])
    seed(conn)
    return get(conn, exercise_id), changed


def delete(conn: sqlite3.Connection, exercise_id: int) -> None:
    ex = get(conn, exercise_id)
    if ex is None:
        raise ExerciseError("Exercise not found", 404)
    if conn.execute("SELECT 1 FROM program_prescriptions WHERE exercise_id = ?", (exercise_id,)).fetchone():
        raise ExerciseError("This exercise is used by a program")
    if ex["sets"]:
        # It would be re-added by the next seed anyway.
        raise ExerciseError("Exercises with logged sets can't be deleted")
    with conn:
        conn.execute("DELETE FROM exercises WHERE id = ?", (exercise_id,))
    _set_lift(conn, ex["name"], None)


# --- estimates and training maxes -------------------------------------------------------

def estimated_1rm(conn: sqlite3.Connection, exercise_id: int) -> float | None:
    """Rolling 1RM estimate: the lift estimate for mapped lifts, else from this exercise's sets."""
    from .stats import lift_estimate

    ex = get(conn, exercise_id)
    if ex is None:
        return None
    if ex["lift"]:
        cur = lift_estimate(conn, ex["lift"])["current"]
        return cur["e1rm_kg"] if cur else None
    rows = conn.execute(
        """SELECT ss.date, s.weight_kg, s.reps FROM sets s JOIN sessions ss ON ss.id = s.session_id
           WHERE s.exercise = ? COLLATE NOCASE AND s.weight_kg > 0""",
        (ex["name"],),
    ).fetchall()
    obs = [SetObs(date.fromisoformat(r["date"]), r["weight_kg"], r["reps"]) for r in rows]
    if not obs:
        return None
    return estimate_1rm(obs, max(o.date for o in obs))


def training_max(conn: sqlite3.Connection, exercise_id: int) -> float | None:
    row = conn.execute("SELECT weight_kg FROM training_maxes WHERE exercise_id = ?", (exercise_id,)).fetchone()
    return row["weight_kg"] if row else None


def list_training_maxes(conn: sqlite3.Connection) -> list[dict]:
    rows = conn.execute(
        """SELECT tm.exercise_id, e.name AS exercise, e.lift, tm.weight_kg, tm.updated_at
           FROM training_maxes tm JOIN exercises e ON e.id = tm.exercise_id
           ORDER BY e.name COLLATE NOCASE"""
    ).fetchall()
    out = []
    for r in rows:
        out.append({**dict(r), "estimated_1rm_kg": estimated_1rm(conn, r["exercise_id"])})
    return out


def set_training_max(
    conn: sqlite3.Connection, exercise_id: int, weight_kg: float | None = None,
    from_estimate: bool = False, pct: float = 1.0, step_kg: float | None = None,
) -> dict:
    from .progression import round_step

    if get(conn, exercise_id) is None:
        raise ExerciseError("Exercise not found", 404)
    if from_estimate:
        est = estimated_1rm(conn, exercise_id)
        if est is None:
            raise ExerciseError("No 1RM estimate for this exercise yet; enter the training max by hand", 422)
        weight_kg = est * pct
        if step_kg:
            weight_kg = round_step(weight_kg, step_kg)
    if weight_kg is None or weight_kg <= 0:
        raise ExerciseError("weight_kg or from_estimate is required", 422)
    with conn:
        conn.execute(
            """INSERT INTO training_maxes (exercise_id, weight_kg, updated_at) VALUES (?, ?, ?)
               ON CONFLICT(exercise_id) DO UPDATE SET weight_kg = excluded.weight_kg,
               updated_at = excluded.updated_at""",
            (exercise_id, round(weight_kg, 2), _now()),
        )
    return next(t for t in list_training_maxes(conn) if t["exercise_id"] == exercise_id)


def delete_training_max(conn: sqlite3.Connection, exercise_id: int) -> bool:
    with conn:
        return conn.execute("DELETE FROM training_maxes WHERE exercise_id = ?", (exercise_id,)).rowcount > 0
