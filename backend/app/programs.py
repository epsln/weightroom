"""Training programs (weeks -> days -> prescriptions), enrollment and next-workout targets."""

from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator

from . import exercises, progression
from .profile import plate_step

EXPORT_FORMAT = "weightroom.program/v1"

ProgressionType = Literal["rpe", "rir", "pct_1rm", "linear", "double", "staged"]


class ProgramError(ValueError):
    def __init__(self, message: str, status: int = 409):
        super().__init__(message)
        self.status = status


SetLoad = Literal["rpe", "rir", "pct_1rm"]


def _check_load(kind: str, rpe: float | None, rir: float | None, pct: float | None) -> None:
    if kind == "rpe" and rpe is None:
        raise ValueError("progression 'rpe' needs target_rpe")
    if kind == "rir" and rir is None:
        raise ValueError("progression 'rir' needs target_rir")
    if kind == "pct_1rm" and pct is None:
        raise ValueError("progression 'pct_1rm' needs target_pct_1rm")


class SetIn(BaseModel):
    """One set of a set-by-set prescription, with its own reps and load."""

    rep_min: int = Field(ge=1, le=100)
    rep_max: int | None = Field(None, ge=1, le=100)
    set_type: Literal["working", "amrap", "dropset"] = "working"
    progression_type: SetLoad = "pct_1rm"
    target_rpe: float | None = Field(None, ge=1, le=10)
    target_rir: float | None = Field(None, ge=0, le=10)
    target_pct_1rm: float | None = Field(None, gt=0, le=1.5)

    @model_validator(mode="after")
    def _check(self) -> SetIn:
        if self.rep_max is not None and self.rep_max < self.rep_min:
            raise ValueError("rep_max must be >= rep_min")
        _check_load(self.progression_type, self.target_rpe, self.target_rir, self.target_pct_1rm)
        return self


class AmrapTier(BaseModel):
    min_reps: int = Field(ge=0, le=100)
    # Negative values allowed: e.g. reduce after a failed AMRAP.
    increment_kg: float = Field(ge=-50, le=50)


class AmrapRule(BaseModel):
    """Progress from the reps on the (first) AMRAP set.

    mode 'tm'   (option A): on upload, the exercise's training max moves by the matching tier.
    mode 'load' (option B): the next working load is last load + tier (straight sets, linear).
    """

    mode: Literal["tm", "load"]
    tiers: list[AmrapTier] = Field(
        default_factory=lambda: [AmrapTier(min_reps=r, increment_kg=k) for r, k in progression.DEFAULT_AMRAP_TIERS],
        min_length=1, max_length=10,
    )

    @model_validator(mode="after")
    def _check(self) -> AmrapRule:
        if len({t.min_reps for t in self.tiers}) != len(self.tiers):
            raise ValueError("AMRAP tiers need distinct min_reps")
        self.tiers.sort(key=lambda t: t.min_reps)
        return self

    def pairs(self) -> list[tuple[int, float]]:
        return [(t.min_reps, t.increment_kg) for t in self.tiers]


class StageIn(BaseModel):
    sets: int = Field(ge=1, le=20)
    reps: int = Field(ge=1, le=100)
    amrap: bool = False


class StagedRule(BaseModel):
    """Automatic stage progression, e.g. GZCLP 5x3 -> 6x2 -> 10x1."""

    stages: list[StageIn] = Field(min_length=1, max_length=10)
    increment_kg: float = Field(gt=0, le=50)
    start_pct_1rm: float | None = Field(None, gt=0, le=1.5)
    start_weight_kg: float | None = Field(None, ge=0, le=1000)
    reset: Literal["restart", "add"] = "restart"
    reset_add_kg: float | None = Field(None, gt=0, le=50)
    amrap_target_reps: int | None = Field(None, ge=1, le=100)
    fail_deload_pct: float | None = Field(None, gt=0, lt=1)

    @model_validator(mode="after")
    def _check(self) -> StagedRule:
        if self.start_pct_1rm is None and self.start_weight_kg is None:
            raise ValueError("staged progression needs start_pct_1rm or start_weight_kg")
        return self


class PrescriptionIn(BaseModel):
    # Either an existing library id or a name (created when missing; used by import).
    exercise_id: int | None = None
    exercise: str | None = Field(None, min_length=1, max_length=120)
    # Straight sets use sets_count/rep_min/... ; `sets` overrides them set by set.
    sets: list[SetIn] | None = Field(None, min_length=1, max_length=20)
    sets_count: int | None = Field(None, ge=1, le=20)
    rep_min: int | None = Field(None, ge=1, le=100)
    rep_max: int | None = Field(None, ge=1, le=100)
    set_type: Literal["working", "amrap", "dropset"] = "working"
    progression_type: ProgressionType = "rpe"
    target_rpe: float | None = Field(None, ge=1, le=10)
    target_rir: float | None = Field(None, ge=0, le=10)
    target_pct_1rm: float | None = Field(None, gt=0, le=1.5)
    increment_kg: float | None = Field(None, gt=0, le=50)
    # Double progression: which sets must reach rep_max ('all', 'first' or 'total' reps).
    # null / omitted = 'all' (and ignored for other progressions).
    double_trigger: Literal["all", "first", "total"] | None = None
    amrap_rule: AmrapRule | None = None
    staged_rule: StagedRule | None = None
    rest_sec: int | None = Field(None, ge=0, le=1800)
    notes: str | None = Field(None, max_length=500)

    @model_validator(mode="after")
    def _check(self) -> PrescriptionIn:
        if (self.exercise_id is None) == (self.exercise is None):
            raise ValueError("Give exactly one of exercise_id or exercise")
        rule = self.amrap_rule
        if self.progression_type == "staged":
            if self.staged_rule is None:
                raise ValueError("progression 'staged' needs staged_rule")
            if self.sets:
                raise ValueError("staged progression needs straight stages, not set-by-set rows")
            if rule is not None:
                raise ValueError("staged progression does not use amrap_rule")
            first = self.staged_rule.stages[0]
            self.sets_count = first.sets
            self.rep_min = first.reps
            self.rep_max = None
            self.set_type = "amrap" if first.amrap else "working"
            self.increment_kg = self.staged_rule.increment_kg
            return self
        if self.staged_rule is not None:
            raise ValueError("staged_rule needs progression 'staged'")
        if self.sets:
            if rule and rule.mode == "load":
                raise ValueError("AMRAP load progression needs straight sets with linear progression")
            if rule and not (any(x.set_type == "amrap" for x in self.sets)
                             and any(x.progression_type == "pct_1rm" for x in self.sets)):
                raise ValueError("AMRAP training-max progression needs an AMRAP set and % of TM sets")
            # Summary columns mirror the sets so older readers still make sense of the row.
            self.sets_count = len(self.sets)
            self.rep_min = min(s.rep_min for s in self.sets)
            self.rep_max = max((s.rep_max or s.rep_min) for s in self.sets)
            self.progression_type = self.sets[0].progression_type
            self.set_type = "working"
            return self
        if self.sets_count is None or self.rep_min is None:
            raise ValueError("Give sets_count and rep_min, or a list of sets")
        if self.rep_max is not None and self.rep_max < self.rep_min:
            raise ValueError("rep_max must be >= rep_min")
        p = self.progression_type
        _check_load(p, self.target_rpe, self.target_rir, self.target_pct_1rm)
        if rule and self.set_type != "amrap":
            raise ValueError("AMRAP progression needs the last set to be AMRAP")
        if rule and rule.mode == "tm" and p != "pct_1rm":
            raise ValueError("AMRAP training-max progression needs % of TM sets")
        if rule and rule.mode == "load" and p != "linear":
            raise ValueError("AMRAP load progression needs linear progression")
        if rule and rule.mode == "load":
            self.increment_kg = self.increment_kg or rule.tiers[-1].increment_kg or None
            return self
        if p in ("linear", "double") and self.increment_kg is None:
            raise ValueError(f"progression '{p}' needs increment_kg")
        if p == "double" and (self.rep_max is None or self.rep_max <= self.rep_min):
            raise ValueError("progression 'double' needs a rep range (rep_max > rep_min)")
        return self


class DayIn(BaseModel):
    title: str | None = Field(None, max_length=120)
    prescriptions: list[PrescriptionIn] = Field(min_length=1, max_length=30)


class WeekIn(BaseModel):
    days: list[DayIn] = Field(min_length=1, max_length=14)


class ProgramIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(None, max_length=2000)
    repeat: bool = False
    weeks: list[WeekIn] = Field(min_length=1, max_length=52)


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


# --- CRUD ------------------------------------------------------------------------------

def save(conn: sqlite3.Connection, body: ProgramIn, program_id: int | None = None) -> int:
    """Create (program_id None) or fully replace a program. Returns its id."""
    now = _now()
    with conn:
        for w in body.weeks:
            for d in w.days:
                for p in d.prescriptions:
                    if p.exercise_id is not None:
                        if exercises.get(conn, p.exercise_id) is None:
                            raise ProgramError(f"Unknown exercise_id {p.exercise_id}", 422)
                    else:
                        p.exercise_id = exercises.id_for(conn, p.exercise, create=True)
        meta = (body.name.strip(), body.description, len(body.weeks), max(len(w.days) for w in body.weeks),
                int(body.repeat), now)
        if program_id is None:
            program_id = conn.execute(
                """INSERT INTO programs (name, description, weeks_count, days_per_week, repeat,
                   updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)""", (*meta, now),
            ).lastrowid
        else:
            if conn.execute(
                """UPDATE programs SET name = ?, description = ?, weeks_count = ?, days_per_week = ?,
                   repeat = ?, updated_at = ? WHERE id = ?""", (*meta, program_id),
            ).rowcount == 0:
                raise ProgramError("Program not found", 404)
            conn.execute("DELETE FROM program_days WHERE program_id = ?", (program_id,))
        for wi, w in enumerate(body.weeks, 1):
            for di, d in enumerate(w.days, 1):
                day_id = conn.execute(
                    "INSERT INTO program_days (program_id, week_num, day_num, title) VALUES (?, ?, ?, ?)",
                    (program_id, wi, di, d.title),
                ).lastrowid
                for oi, p in enumerate(d.prescriptions):
                    conn.execute(
                        """INSERT INTO program_prescriptions (program_day_id, order_idx, exercise_id, sets_count,
                           rep_min, rep_max, set_type, progression_type, target_rpe, target_rir, target_pct_1rm,
                           increment_kg, rest_sec, notes, sets_json, double_trigger, amrap_rule_json, staged_rule_json)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                        (day_id, oi, p.exercise_id, p.sets_count, p.rep_min, p.rep_max, p.set_type,
                         p.progression_type, p.target_rpe, p.target_rir, p.target_pct_1rm, p.increment_kg,
                         p.rest_sec, p.notes,
                         json.dumps([x.model_dump(exclude_none=True) for x in p.sets]) if p.sets else None,
                         (p.double_trigger or "all") if p.progression_type == "double" and not p.sets else None,
                         p.amrap_rule.model_dump_json() if p.amrap_rule else None,
                         p.staged_rule.model_dump_json() if p.staged_rule else None),
                    )
    return program_id


def active_enrollment(conn: sqlite3.Connection) -> dict | None:
    row = conn.execute("SELECT * FROM enrollments WHERE active = 1").fetchone()
    if row is None:
        return None
    return {**dict(row), "completed_day_ids": sorted(completed_day_ids(conn, row["id"]))}


def list_programs(conn: sqlite3.Connection) -> list[dict]:
    active = active_enrollment(conn)
    rows = conn.execute("SELECT * FROM programs ORDER BY updated_at DESC").fetchall()
    return [{**dict(r), "enrollment": active if active and active["program_id"] == r["id"] else None}
            for r in rows]


_PRESCRIPTION_COLS = (
    "sets_count", "rep_min", "rep_max", "set_type", "progression_type", "target_rpe", "target_rir",
    "target_pct_1rm", "increment_kg", "rest_sec", "notes", "double_trigger",
)


def _days(conn: sqlite3.Connection, program_id: int, day_id: int | None = None) -> list[dict]:
    where, params = "d.program_id = ?", [program_id]
    if day_id is not None:
        where += " AND d.id = ?"
        params.append(day_id)
    rows = conn.execute(
        f"""SELECT d.id AS day_id, d.week_num, d.day_num, d.title, p.id AS prescription_id, p.order_idx,
                   p.exercise_id, e.name AS exercise, e.lift, p.sets_json, p.amrap_rule_json, p.staged_rule_json, {', '.join('p.' + c for c in _PRESCRIPTION_COLS)}
            FROM program_days d
            LEFT JOIN program_prescriptions p ON p.program_day_id = d.id
            LEFT JOIN exercises e ON e.id = p.exercise_id
            WHERE {where} ORDER BY d.week_num, d.day_num, p.order_idx""",
        params,
    ).fetchall()
    days: dict[int, dict] = {}
    for r in rows:
        day = days.setdefault(r["day_id"], {
            "id": r["day_id"], "week_num": r["week_num"], "day_num": r["day_num"], "title": r["title"],
            "prescriptions": [],
        })
        if r["prescription_id"] is not None:
            day["prescriptions"].append({
                "id": r["prescription_id"], "exercise_id": r["exercise_id"], "exercise": r["exercise"],
                "lift": r["lift"], **{c: r[c] for c in _PRESCRIPTION_COLS},
                "sets": json.loads(r["sets_json"]) if r["sets_json"] else None,
                "amrap_rule": json.loads(r["amrap_rule_json"]) if r["amrap_rule_json"] else None,
                "staged_rule": json.loads(r["staged_rule_json"]) if r["staged_rule_json"] else None,
            })
    return list(days.values())


def get(conn: sqlite3.Connection, program_id: int) -> dict | None:
    row = conn.execute("SELECT * FROM programs WHERE id = ?", (program_id,)).fetchone()
    if row is None:
        return None
    weeks: dict[int, list] = {}
    for d in _days(conn, program_id):
        weeks.setdefault(d["week_num"], []).append(d)
    active = active_enrollment(conn)
    return {
        **dict(row),
        "enrollment": active if active and active["program_id"] == program_id else None,
        "weeks": [{"week_num": n, "days": days} for n, days in sorted(weeks.items())],
    }


def delete(conn: sqlite3.Connection, program_id: int) -> bool:
    with conn:
        return conn.execute("DELETE FROM programs WHERE id = ?", (program_id,)).rowcount > 0


def export(conn: sqlite3.Connection, program_id: int) -> dict | None:
    """Portable JSON: exercise names instead of ids; accepted by `POST /api/programs/import`."""
    p = get(conn, program_id)
    if p is None:
        return None
    out = {
        "format": EXPORT_FORMAT,
        "name": p["name"],
        "description": p["description"],
        "weeks": [{"days": [{
            "title": d["title"],
            "prescriptions": [_export_rx(rx) for rx in d["prescriptions"]],
        } for d in w["days"]]} for w in p["weeks"]],
    }
    if p.get("repeat"):
        out["repeat"] = True
    return out


def _export_rx(rx: dict) -> dict:
    extra = {}
    if rx["amrap_rule"]:
        extra["amrap_rule"] = rx["amrap_rule"]
    if rx.get("staged_rule"):
        extra["staged_rule"] = rx["staged_rule"]
    if rx["sets"]:
        keep = ("rest_sec", "notes")
        return {"exercise": rx["exercise"], "sets": rx["sets"], **{c: rx[c] for c in keep if rx[c] is not None}, **extra}
    return {"exercise": rx["exercise"], **{c: rx[c] for c in _PRESCRIPTION_COLS if rx[c] is not None}, **extra}


def set_specs(rx: dict) -> list[dict]:
    """The prescription as one spec per set (straight sets are repeated)."""
    if rx.get("sets"):
        return [dict(x) for x in rx["sets"]]
    one = {k: rx[k] for k in ("rep_min", "rep_max", "set_type", "progression_type",
                              "target_rpe", "target_rir", "target_pct_1rm")}
    out = [dict(one) for _ in range(rx["sets_count"])]
    # Straight sets marked AMRAP: only the last set is AMRAP.
    for spec in out[:-1]:
        if spec["set_type"] == "amrap":
            spec["set_type"] = "working"
    return out


# --- enrollment ------------------------------------------------------------------------

def _needs_tm(rx: dict) -> bool:
    if rx["progression_type"] == "staged":
        rule = rx.get("staged_rule") or {}
        return rule.get("start_pct_1rm") is not None
    return any(x["progression_type"] == "pct_1rm" for x in set_specs(rx))


def missing_training_maxes(conn: sqlite3.Connection, program_id: int) -> list[str]:
    """Exercises with a %-of-TM set or staged %-of-TM start but no training max."""
    missing = set()
    for day in _days(conn, program_id):
        for rx in day["prescriptions"]:
            if _needs_tm(rx) and exercises.training_max(conn, rx["exercise_id"]) is None:
                missing.add(rx["exercise"])
    return sorted(missing)


def enroll(conn: sqlite3.Connection, program_id: int, week: int = 1, day: int = 1) -> dict:
    """Start a program. Any other active enrollment is ended (at most one is active)."""
    if conn.execute("SELECT 1 FROM programs WHERE id = ?", (program_id,)).fetchone() is None:
        raise ProgramError("Program not found", 404)
    missing = missing_training_maxes(conn, program_id)
    if missing:
        raise ProgramError(f"Set a training max first for: {', '.join(missing)}", 422)
    if _day_id(conn, program_id, week, day) is None:
        raise ProgramError(f"Program has no week {week} day {day}", 422)
    now = _now()
    with conn:
        conn.execute("UPDATE enrollments SET active = 0, finished_at = ? WHERE active = 1", (now,))
        conn.execute(
            """INSERT INTO enrollments (program_id, started_at, current_week, current_day, active)
               VALUES (?, ?, ?, ?, 1)""",
            (program_id, now, week, day),
        )
    return active_enrollment(conn)


def unenroll(conn: sqlite3.Connection) -> bool:
    with conn:
        return conn.execute(
            "UPDATE enrollments SET active = 0, finished_at = ? WHERE active = 1", (_now(),)
        ).rowcount > 0


def _day_id(conn: sqlite3.Connection, program_id: int, week: int, day: int) -> int | None:
    row = conn.execute(
        "SELECT id FROM program_days WHERE program_id = ? AND week_num = ? AND day_num = ?",
        (program_id, week, day),
    ).fetchone()
    return row[0] if row else None


def next_position(conn: sqlite3.Connection, program_id: int, week: int, day: int) -> tuple[int, int] | None:
    """The day after (week, day), or None when the program is complete."""
    row = conn.execute(
        """SELECT week_num, day_num FROM program_days WHERE program_id = ?
           AND (week_num > ? OR (week_num = ? AND day_num > ?))
           ORDER BY week_num, day_num LIMIT 1""",
        (program_id, week, week, day),
    ).fetchone()
    return (row[0], row[1]) if row else None


def _current(conn: sqlite3.Connection, e: dict) -> tuple[int, int, int] | None:
    """(week, day, program_day_id) of the enrollment's current day. If the program was edited
    and that day no longer exists, the next existing day."""
    week, day = e["current_week"], e["current_day"]
    day_id = _day_id(conn, e["program_id"], week, day)
    if day_id is None:
        nxt = next_position(conn, e["program_id"], week, day)
        if nxt is None:
            return None
        week, day = nxt
        day_id = _day_id(conn, e["program_id"], week, day)
    return week, day, day_id


def completed_day_ids(conn: sqlite3.Connection, enrollment_id: int, exclude: str | None = None) -> set[int]:
    """Program days with at least one logged session in this enrollment."""
    rows = conn.execute(
        """SELECT DISTINCT program_day_id FROM sessions
           WHERE enrollment_id = ? AND program_day_id IS NOT NULL AND id != ?""",
        (enrollment_id, exclude or ""),
    ).fetchall()
    return {r[0] for r in rows}


def _day_order(conn: sqlite3.Connection, program_id: int) -> list[tuple[int, int, int]]:
    return [tuple(r) for r in conn.execute(
        "SELECT week_num, day_num, id FROM program_days WHERE program_id = ? ORDER BY week_num, day_num",
        (program_id,),
    ).fetchall()]


def advance(conn: sqlite3.Connection, enrollment_id: int, program_day_id: int | None,
            session_id: str | None = None) -> bool:
    """Record a logged program day on an active enrollment. Does not commit.

    Days can be done in any order. Returns True when progression effects apply to this
    session. A normal program applies them once per day in the enrollment; a repeating
    program applies them every time a day is logged and wraps to the first day after the
    last one. The enrollment's current day only moves when the current day itself is
    logged. Repeated or stale uploads never skip days.
    """
    e = conn.execute("SELECT * FROM enrollments WHERE id = ? AND active = 1", (enrollment_id,)).fetchone()
    if e is None or program_day_id is None:
        return False
    order = _day_order(conn, e["program_id"])
    if program_day_id not in {d[2] for d in order}:
        return False
    program = conn.execute("SELECT repeat FROM programs WHERE id = ?", (e["program_id"],)).fetchone()
    repeat = bool(program and program["repeat"])
    done_before = completed_day_ids(conn, enrollment_id, exclude=session_id)
    if not repeat and program_day_id in done_before:
        return False
    cur = _current(conn, dict(e))
    if cur is not None and cur[2] == program_day_id:
        if repeat:
            pos = next((i for i, d in enumerate(order) if d[2] == cur[2]), None)
            nxt = order[(pos + 1) % len(order)] if pos is not None else order[0]
            conn.execute(
                "UPDATE enrollments SET current_week = ?, current_day = ? WHERE id = ?", (nxt[0], nxt[1], enrollment_id)
            )
        else:
            done = done_before | {program_day_id}
            nxt = next((d for d in order if (d[0], d[1]) > (cur[0], cur[1]) and d[2] not in done), None)
            if nxt is None:
                conn.execute("UPDATE enrollments SET active = 0, finished_at = ? WHERE id = ?", (_now(), enrollment_id))
            else:
                conn.execute(
                    "UPDATE enrollments SET current_week = ?, current_day = ? WHERE id = ?", (nxt[0], nxt[1], enrollment_id)
                )
    return True


def move_enrollment(conn: sqlite3.Connection, week: int, day: int) -> dict:
    """Set the active enrollment's current day (logged days are kept)."""
    e = active_enrollment(conn)
    if e is None:
        raise ProgramError("No active enrollment", 404)
    if _day_id(conn, e["program_id"], week, day) is None:
        raise ProgramError(f"Program has no week {week} day {day}", 422)
    with conn:
        conn.execute("UPDATE enrollments SET current_week = ?, current_day = ? WHERE id = ?", (week, day, e["id"]))
    return active_enrollment(conn)


def apply_amrap_tms(conn: sqlite3.Connection, program_day_id: int, logged: dict[str, list[dict]],
                    step_kg: float) -> list[dict]:
    """Option A: move training maxes from the first AMRAP set of each 'tm' prescription. Does not commit.

    `logged`: lower-cased exercise name -> uploaded sets. Returns the changes made.
    """
    row = conn.execute("SELECT program_id FROM program_days WHERE id = ?", (program_day_id,)).fetchone()
    if row is None:
        return []
    changes = []
    for rx in _days(conn, row[0], program_day_id)[0]["prescriptions"]:
        rule = rx["amrap_rule"]
        if not rule or rule["mode"] != "tm":
            continue
        amrap = [x for x in logged.get(rx["exercise"].lower(), []) if x.get("set_type") == "amrap"]
        tm = exercises.training_max(conn, rx["exercise_id"])
        if not amrap or tm is None:
            continue
        reps = int(amrap[0]["reps"])
        inc = progression.amrap_increment(reps, [(t["min_reps"], t["increment_kg"]) for t in rule["tiers"]])
        if inc == 0:
            continue
        new = progression.round_step(tm + inc, step_kg)
        conn.execute("UPDATE training_maxes SET weight_kg = ?, updated_at = ? WHERE exercise_id = ?",
                     (new, _now(), rx["exercise_id"]))
        changes.append({"exercise": rx["exercise"], "reps": reps, "from_kg": tm, "to_kg": new})
    return changes


def _staged_state(conn: sqlite3.Connection, enrollment_id: int, program_day_id: int,
                  exercise_id: int, occurrence: int) -> dict | None:
    row = conn.execute(
        """SELECT stage_idx, weight_kg, cycle_start_weight_kg FROM program_progression_state
           WHERE enrollment_id = ? AND program_day_id = ? AND exercise_id = ? AND occurrence = ?""",
        (enrollment_id, program_day_id, exercise_id, occurrence),
    ).fetchone()
    return dict(row) if row else None


def apply_staged_progression(conn: sqlite3.Connection, enrollment_id: int, program_day_id: int | None,
                             logged: dict[str, list[dict]], step_kg: float) -> list[dict]:
    """Advance every staged prescription of the logged day. Does not commit."""
    if program_day_id is None:
        return []
    row = conn.execute("SELECT program_id FROM program_days WHERE id = ?", (program_day_id,)).fetchone()
    if row is None:
        return []
    changes: list[dict] = []
    occurrences: dict[int, int] = {}
    for rx in _days(conn, row[0], program_day_id)[0]["prescriptions"]:
        occ = occurrences.get(rx["exercise_id"], 0)
        occurrences[rx["exercise_id"]] = occ + 1
        if rx["progression_type"] != "staged" or not rx.get("staged_rule"):
            continue
        sets = logged.get(rx["exercise"].lower(), [])
        if not sets:
            continue
        rule = rx["staged_rule"]
        tm = exercises.training_max(conn, rx["exercise_id"])
        state = _staged_state(conn, enrollment_id, program_day_id, rx["exercise_id"], occ)
        old_idx = state["stage_idx"] if state else 0
        old_weight = state["weight_kg"] if state else progression.staged_initial(rule, tm, step_kg)
        if old_weight is None:
            old_weight = max((float(x["weight_kg"]) for x in sets if x.get("set_type") != "dropset"), default=0.0)
        logged_sets = [(float(x["weight_kg"]), int(x["reps"]), x.get("set_type")) for x in sets]
        idx, weight, cycle_start, outcome, message = progression.staged_advance(
            rule, old_idx, state["weight_kg"] if state else None,
            state["cycle_start_weight_kg"] if state else None,
            logged_sets, tm_kg=tm, step_kg=step_kg,
        )
        if outcome == "none":
            continue
        now = _now()
        conn.execute(
            """INSERT INTO program_progression_state
               (enrollment_id, program_day_id, exercise_id, occurrence, stage_idx, weight_kg,
                cycle_start_weight_kg, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(enrollment_id, program_day_id, exercise_id, occurrence) DO UPDATE SET
                 stage_idx = excluded.stage_idx, weight_kg = excluded.weight_kg,
                 cycle_start_weight_kg = excluded.cycle_start_weight_kg, updated_at = excluded.updated_at""",
            (enrollment_id, program_day_id, rx["exercise_id"], occ, idx, weight, cycle_start, now),
        )
        if outcome != "repeat":
            changes.append({
                "exercise": rx["exercise"], "from_stage": old_idx, "to_stage": idx,
                "from_kg": old_weight, "to_kg": weight, "outcome": outcome, "message": message,
            })
    return changes


# --- next workout --------------------------------------------------------------------

def _last_working_sets(
    conn: sqlite3.Connection, exercise: str,
) -> tuple[list[tuple[float, int]], str | None, int | None]:
    """(weight, reps) of last session's non-drop sets, its date, and reps on its first AMRAP set."""
    from .workouts import previous

    prev = previous(conn, exercise)
    if prev is None:
        return [], None, None
    amrap = next((s["reps"] for s in prev["sets"] if s["set_type"] == "amrap"), None)
    working = [(s["weight_kg"], s["reps"]) for s in prev["sets"] if s["set_type"] != "dropset"]
    return working, prev["date"], amrap


def _load_label(spec: dict) -> str:
    p = spec["progression_type"]
    if p == "pct_1rm":
        return f"{spec['target_pct_1rm'] * 100:g}%"
    if p == "rpe":
        return f"RPE {spec['target_rpe']:g}"
    return f"{spec['target_rir']:g} RIR"


def resolve(conn: sqlite3.Connection, rx: dict, step_kg: float, *,
            enrollment_id: int | None = None, program_day_id: int | None = None,
            occurrence: int = 0) -> dict:
    """Targets for one prescription, per set and summarized."""
    last, last_date, last_amrap = _last_working_sets(conn, rx["exercise"])
    last_weight = max((w for w, _ in last), default=None)
    tm = exercises.training_max(conn, rx["exercise_id"])
    if rx["progression_type"] == "staged" and rx.get("staged_rule"):
        rule = rx["staged_rule"]
        state = None
        if enrollment_id is not None and program_day_id is not None:
            state = _staged_state(conn, enrollment_id, program_day_id, rx["exercise_id"], occurrence)
        idx = state["stage_idx"] if state else 0
        idx = max(0, min(idx, len(rule["stages"]) - 1))
        stage = rule["stages"][idx]
        weight = state["weight_kg"] if state else progression.staged_initial(rule, tm, step_kg)
        sets = [{
            "set_type": "amrap" if (stage.get("amrap") and i == stage["sets"] - 1) else "working",
            "progression_type": "staged",
            "target_rpe": None,
            "target_rir": None,
            "target_pct_1rm": None,
            "target_reps": progression.rep_label(stage["reps"], None, bool(stage.get("amrap")) and i == stage["sets"] - 1),
            "target_weight_kg": weight,
        } for i in range(stage["sets"])]
        scheme = progression.staged_scheme(stage)
        if weight is None:
            reason = f"{scheme}: set a training max" if rule.get("start_pct_1rm") is not None else f"{scheme}: no starting weight"
        else:
            reason = f"Stage {idx + 1}/{len(rule['stages'])}: {scheme} @ {weight:g} kg · +{rule['increment_kg']:g} kg on success"
        return {
            **rx,
            "sets": sets,
            "target_reps": sets[0]["target_reps"],
            "target_weight_kg": weight,
            "last_weight_kg": last_weight,
            "last_date": last_date,
            "e1rm_kg": None,
            "training_max_kg": tm,
            "reason": reason,
            "stage_index": idx,
            "stage_count": len(rule["stages"]),
        }
    specs = set_specs(rx)
    e1rm = None
    if any(x["progression_type"] in ("rpe", "rir") for x in specs):
        e1rm = exercises.estimated_1rm(conn, rx["exercise_id"]) or tm

    def load(spec: dict) -> float | None:
        p = spec["progression_type"]
        if p == "pct_1rm":
            return progression.pct_target(tm, spec["target_pct_1rm"], step_kg)
        if p in ("rpe", "rir"):
            return progression.effort_target(e1rm, spec["rep_min"], step_kg,
                                              rpe=spec.get("target_rpe"), rir=spec.get("target_rir"))
        return None

    p = rx["progression_type"]
    reason: str | None = None
    shared: float | None = None
    rule = rx.get("amrap_rule")
    if p == "linear" and rule and rule["mode"] == "load":
        tiers = [(t["min_reps"], t["increment_kg"]) for t in rule["tiers"]]
        shared, reason = progression.amrap_load(last_weight, last_amrap, tiers, step_kg)
    elif p == "linear":
        shared, reason = progression.linear(last, rx["sets_count"], rx["rep_min"], rx["increment_kg"], step_kg)
    elif p == "double":
        shared, reason = progression.double(last, rx["sets_count"], rx["rep_min"], rx["rep_max"],
                                            rx["increment_kg"], step_kg, rx.get("double_trigger") or "all")
    sets = []
    for spec in specs:
        sets.append({
            **{k: spec.get(k) for k in ("set_type", "progression_type", "target_rpe", "target_rir",
                                        "target_pct_1rm")},
            "target_reps": progression.rep_label(spec["rep_min"], spec.get("rep_max"),
                                                 spec.get("set_type") == "amrap"),
            "target_weight_kg": shared if p in ("linear", "double") else load(spec),
        })
    if reason is None:
        labels = [_load_label(x) for x in specs]
        summary = labels[0] if len(set(labels)) == 1 else " / ".join(labels)
        if any(x["progression_type"] == "pct_1rm" for x in specs) and not tm:
            reason = f"{summary} of TM: set a training max"
        elif any(x["progression_type"] in ("rpe", "rir") for x in specs) and not e1rm:
            reason = f"{summary}: no history to suggest a load"
        elif all(x["progression_type"] == "pct_1rm" for x in specs):
            reason = f"{summary} of TM"
        else:
            reason = f"{summary} from e1RM / TM"
    if rule and rule["mode"] == "tm":
        reason += " · AMRAP set updates the TM"
    return {
        **rx,
        "sets": sets,
        # First set's targets, kept for simple clients.
        "target_reps": sets[0]["target_reps"],
        "target_weight_kg": sets[0]["target_weight_kg"],
        "last_weight_kg": last_weight,
        "last_date": last_date,
        "e1rm_kg": e1rm,
        "training_max_kg": tm,
        "reason": reason,
    }


def next_workout(conn: sqlite3.Connection, day_id: int | None = None) -> dict | None:
    """The active enrollment's current day, or `day_id` (any day of the active program)."""
    e = active_enrollment(conn)
    if e is None:
        return None
    program = conn.execute("SELECT * FROM programs WHERE id = ?", (e["program_id"],)).fetchone()
    if day_id is None:
        cur = _current(conn, e)
        if cur is None:
            return None
        day_id = cur[2]
    days = _days(conn, e["program_id"], day_id)
    if not days:
        raise ProgramError("That day is not part of the active program", 404)
    day = days[0]
    step = plate_step(conn)
    return {
        "enrollment_id": e["id"],
        "program_id": program["id"],
        "program": program["name"],
        "weeks_count": program["weeks_count"],
        "program_day_id": day["id"],
        "week_num": day["week_num"],
        "day_num": day["day_num"],
        "current_week": e["current_week"],
        "current_day": e["current_day"],
        "completed": day["id"] in e["completed_day_ids"],
        "title": day["title"] or f"Week {day['week_num']} · Day {day['day_num']}",
        "plate_step_kg": step,
        "exercises": _resolve_day(conn, day["prescriptions"], e["id"], day["id"], step),
    }


def _resolve_day(conn: sqlite3.Connection, prescriptions: list[dict], enrollment_id: int,
                 program_day_id: int, step: float) -> list[dict]:
    out = []
    occurrences: dict[int, int] = {}
    for rx in prescriptions:
        occ = occurrences.get(rx["exercise_id"], 0)
        occurrences[rx["exercise_id"]] = occ + 1
        out.append(resolve(conn, rx, step, enrollment_id=enrollment_id,
                           program_day_id=program_day_id, occurrence=occ))
    return out
