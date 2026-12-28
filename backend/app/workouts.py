"""Workouts logged with the companion app (sessions.source = 'companion').

The app generates the session id itself (`wr-<uuid>`) and uploads with PUT, so a
retry after a dropped connection overwrites the same session instead of
duplicating it. Boostcamp syncs never touch these rows (see normalize.rebuild).
"""

from __future__ import annotations

import sqlite3
from datetime import datetime

from . import exercises, programs
from .normalize import brzycki, lift_for
from .profile import plate_step

SOURCE = "companion"
ID_PREFIX = "wr-"


def save(conn: sqlite3.Connection, workout: dict) -> None:
    """Insert or replace a companion workout.

    `workout`: {id, finished_at (datetime, the phone's local time), title, notes,
    duration_sec, exercises: [{name, sets: [{weight_kg, reps, rpe, rir, set_type, notes}]}]}
    """
    from .profile import exercise_to_lift

    mapping = exercise_to_lift(conn)
    finished: datetime = workout["finished_at"]
    day = finished.date()
    iso = day.isocalendar()
    session = {
        "id": workout["id"],
        # Same naive local-time format as Boostcamp sessions.
        "finished_at": finished.replace(tzinfo=None).isoformat(sep=" ", timespec="seconds"),
        "date": day.isoformat(),
        "iso_year": iso.year,
        "iso_week": iso.week,
        "program": workout.get("program"),
        "title": workout.get("title"),
        "source": SOURCE,
        "duration_sec": workout.get("duration_sec"),
        "notes": workout.get("notes"),
        "enrollment_id": workout.get("enrollment_id"),
        "program_day_id": workout.get("program_day_id"),
    }
    sets = []
    for ex_idx, ex in enumerate(workout.get("exercises") or []):
        name = ex["name"].strip()
        lift = lift_for(name, mapping)
        for set_idx, s in enumerate(ex.get("sets") or []):
            weight, reps = float(s["weight_kg"]), int(s["reps"])
            sets.append({
                "session_id": workout["id"],
                "exercise_idx": ex_idx,
                "exercise": name,
                "lift": lift,
                "set_idx": set_idx,
                "weight_kg": weight,
                "reps": reps,
                "volume_kg": round(weight * reps, 2),
                "e1rm_kg": brzycki(weight, reps) if weight > 0 else None,
                "rpe": s.get("rpe"),
                "rir": s.get("rir"),
                "set_type": s.get("set_type") or "working",
                "notes": s.get("notes"),
                "target_reps": s.get("target_reps"),
                "target_weight_kg": s.get("target_weight_kg"),
            })
    with conn:
        existing = conn.execute("SELECT source FROM sessions WHERE id = ?", (workout["id"],)).fetchone()
        if existing is not None and existing["source"] != SOURCE:
            raise ValueError("Session id belongs to a Boostcamp session")
        conn.execute("DELETE FROM sets WHERE session_id = ?", (workout["id"],))
        conn.execute("DELETE FROM sessions WHERE id = ?", (workout["id"],))
        _insert(conn, "sessions", [session])
        _insert(conn, "sets", sets)
        exercises.ensure(conn, {s["exercise"] for s in sets})
        # Only the first upload of a program day counts (days may be done in any order):
        # retries, edits and repeats must not skip days or move TMs twice.
        # The AMRAP sets of that day then move training maxes (option A), once.
        if (
            existing is None
            and session["enrollment_id"] is not None
            and programs.advance(conn, session["enrollment_id"], session["program_day_id"], workout["id"])
        ):
            logged: dict[str, list[dict]] = {}
            for ex in workout.get("exercises") or []:
                logged.setdefault(ex["name"].strip().lower(), []).extend(ex.get("sets") or [])
            step = plate_step(conn)
            programs.apply_amrap_tms(conn, session["program_day_id"], logged, step)
            programs.apply_staged_progression(
                conn, session["enrollment_id"], session["program_day_id"], logged, step
            )


def delete(conn: sqlite3.Connection, session_id: str) -> bool:
    with conn:
        conn.execute(
            "DELETE FROM sets WHERE session_id IN (SELECT id FROM sessions WHERE id = ? AND source = ?)",
            (session_id, SOURCE),
        )
        return conn.execute(
            "DELETE FROM sessions WHERE id = ? AND source = ?", (session_id, SOURCE)
        ).rowcount > 0


def previous(conn: sqlite3.Connection, exercise: str, before: str | None = None) -> dict | None:
    """Sets from the most recent session (any source) containing `exercise`."""
    params: list = [exercise.strip()]
    where = ""
    if before:
        where = "AND ss.id != ?"
        params.append(before)
    row = conn.execute(
        f"""SELECT ss.id, ss.date, ss.title, ss.source FROM sessions ss
            JOIN sets s ON s.session_id = ss.id
            WHERE s.exercise = ? COLLATE NOCASE {where}
            ORDER BY ss.date DESC, ss.finished_at DESC LIMIT 1""",
        params,
    ).fetchone()
    if row is None:
        return None
    sets = conn.execute(
        """SELECT weight_kg, reps, rpe, rir, set_type, e1rm_kg FROM sets
           WHERE session_id = ? AND exercise = ? COLLATE NOCASE ORDER BY exercise_idx, set_idx""",
        (row["id"], exercise.strip()),
    ).fetchall()
    return {
        "session_id": row["id"], "date": row["date"], "title": row["title"],
        "source": row["source"], "sets": [dict(s) for s in sets],
    }


def _insert(conn: sqlite3.Connection, table: str, rows: list[dict]) -> None:
    if not rows:
        return
    cols = list(rows[0])
    conn.executemany(
        f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join(':' + c for c in cols)})",
        rows,
    )
