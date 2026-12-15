"""Generate an end-to-end parity scenario for the mobile repositories (mobile/src/lib/repo).

Run from backend/:  PYTHONPATH=. uv run python ../mobile/test/gen_scenario.py
Writes ../mobile/test/fixtures/scenario.json:
  - boostcamp: session and set rows imported from the backend's sample history;
  - steps: operations (profile, bodyweight, training maxes, programs, enrollments, workouts)
    and, after the program steps, the backend's answers to compare with;
  - stats: every statistics endpoint at a fixed `today`.
Ids differ between the two sides (ints vs uuids): programs are referred to by index and
program days by (week, day); the TS test strips id fields before comparing.
"""

from __future__ import annotations

import json
import random
from datetime import date, datetime, timedelta
from pathlib import Path

from app import exercises, programs, stats, workouts
from app.boostcamp import import_history
from app.db import connect, init_schema
from app.profile import plate_step, update as update_profile

ROOT = Path(__file__).resolve().parents[2]
HISTORY = ROOT / "backend" / "tests" / "fixtures" / "history_sample.json"
TODAY = date(2027, 3, 15)

rng = random.Random(7)
conn = connect(":memory:")
init_schema(conn)
import_history(conn, json.loads(HISTORY.read_text()))
exercises.seed(conn)

boostcamp = {
    "sessions": [dict(r) for r in conn.execute("SELECT * FROM sessions")],
    "sets": [{k: r[k] for k in r.keys() if k != "id"} for r in conn.execute("SELECT * FROM sets ORDER BY id")],
}
steps: list[dict] = []


_NO = object()


def step(op: dict, expect=_NO):
    if expect is not _NO:
        op["expect"] = expect
    steps.append(op)


# --- profile and bodyweight
update_profile(conn, {"plate_step_kg": 2.5})
step({"op": "profile", "patch": {"plate_step_kg": 2.5}})
d = date(2026, 6, 1)
while d < TODAY:
    kg = round(rng.uniform(80, 90), 1)
    stats.set_bodyweight(conn, d, kg)
    step({"op": "bodyweight", "date": d.isoformat(), "kg": kg})
    d += timedelta(days=rng.randint(5, 20))

# --- random free workouts over months, so the stats have something to chew on
NAMES = ["Squat (Barbell)", "Bench Press (Barbell)", "Deadlift (Barbell)", "Overhead Press", "Barbell Row",
         "Front Squat", "Pull Up"]
BASE = {"Squat (Barbell)": 120, "Bench Press (Barbell)": 90, "Deadlift (Barbell)": 150, "Overhead Press": 55,
        "Barbell Row": 80, "Front Squat": 90, "Pull Up": 0}


def local_iso(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds") + "+01:00"


def save(wid: str, body: dict):
    w = {**body, "id": wid, "finished_at": datetime.fromisoformat(body["finished_at"])}
    workouts.save(conn, w)


n = 0
day = date(2026, 12, 1)
while day < TODAY - timedelta(days=30):
    n += 1
    exs = []
    for name in rng.sample(NAMES, rng.randint(1, 4)):
        base = BASE[name] * (1 + (day - date(2026, 12, 1)).days / 900)
        sets = []
        for _ in range(rng.randint(1, 5)):
            w = round(base * rng.uniform(0.6, 1.05) / 2.5) * 2.5
            sets.append({"weight_kg": w, "reps": rng.randint(1, 12), "rpe": rng.choice([None, 7, 8, 9]),
                         "rir": None, "set_type": rng.choice(["working"] * 6 + ["amrap", "dropset"])})
        exs.append({"name": name, "sets": sets})
    body = {"finished_at": local_iso(datetime.combine(day, datetime.min.time()) + timedelta(hours=18, minutes=n)),
            "title": f"Free {n}", "notes": None, "duration_sec": 3600, "exercises": exs}
    save(f"wr-free-{n:04d}", body)
    step({"op": "workout", "id": f"wr-free-{n:04d}", "body": body})
    day += timedelta(days=rng.randint(1, 4))

# a lift-map change re-tags sets (Front Squat counts as squat)
lm = {"squat": ["Squat (Barbell)", "Squat", "Front Squat"], "bench": ["Bench Press (Barbell)", "Bench Press"],
      "deadlift": ["Deadlift (Barbell)", "Deadlift"]}
update_profile(conn, {"lift_map": lm})
from app import normalize  # noqa: E402

normalize.rebuild(conn)
step({"op": "profile", "patch": {"lift_map": lm}})

# --- programs
def ex_id(name: str) -> int:
    return exercises.id_for(conn, name, create=True)


for name, kg in [("Squat (Barbell)", 140), ("Bench Press (Barbell)", 100), ("Deadlift (Barbell)", 170)]:
    exercises.set_training_max(conn, ex_id(name), kg)
    step({"op": "tm", "exercise": name, "weight_kg": kg})
exercises.set_training_max(conn, ex_id("Overhead Press"), from_estimate=True, pct=0.9, step_kg=plate_step(conn))
step({"op": "tm", "exercise": "Overhead Press", "from_estimate": True, "pct": 0.9})

nsuns_t1 = {"exercise": "Bench Press (Barbell)", "sets": [
    {"rep_min": 5, "progression_type": "pct_1rm", "target_pct_1rm": 0.75},
    {"rep_min": 3, "progression_type": "pct_1rm", "target_pct_1rm": 0.85},
    {"rep_min": 1, "set_type": "amrap", "progression_type": "pct_1rm", "target_pct_1rm": 0.95},
    {"rep_min": 3, "progression_type": "pct_1rm", "target_pct_1rm": 0.9},
    {"rep_min": 5, "progression_type": "rpe", "target_rpe": 8},
], "amrap_rule": {"mode": "tm"}}
prog_a = {"name": "Test A", "description": "parity", "weeks": [
    {"days": [
        {"title": "Squat day", "prescriptions": [
            {"exercise": "Squat (Barbell)", "sets_count": 3, "rep_min": 5, "progression_type": "linear",
             "increment_kg": 2.5},
            {"exercise": "Barbell Row", "sets_count": 3, "rep_min": 8, "rep_max": 12, "progression_type": "double",
             "increment_kg": 2.5, "double_trigger": "total"},
            {"exercise": "Leg Curl", "sets_count": 3, "rep_min": 10, "progression_type": "rir", "target_rir": 2},
        ]},
        {"title": None, "prescriptions": [
            nsuns_t1,
            {"exercise": "Overhead Press", "sets_count": 3, "rep_min": 5, "set_type": "amrap",
             "progression_type": "linear", "amrap_rule": {"mode": "load"}},
        ]},
        {"prescriptions": [
            {"exercise": "Deadlift (Barbell)", "sets_count": 1, "rep_min": 5, "set_type": "amrap",
             "progression_type": "pct_1rm", "target_pct_1rm": 0.85, "amrap_rule": {"mode": "tm", "tiers": [
                 {"min_reps": 0, "increment_kg": -5}, {"min_reps": 3, "increment_kg": 0},
                 {"min_reps": 5, "increment_kg": 5}]}},
            {"exercise": "Pull Up", "sets_count": 3, "rep_min": 6, "rep_max": 10, "progression_type": "double",
             "increment_kg": 1.25, "double_trigger": "first"},
            {"exercise": "Bench Press (Barbell)", "sets_count": 2, "rep_min": 8, "progression_type": "rpe",
             "target_rpe": 7.5},
        ]},
    ]},
    {"days": [{"title": "Deload", "prescriptions": [
        {"exercise": "Squat (Barbell)", "sets_count": 2, "rep_min": 5, "progression_type": "pct_1rm",
         "target_pct_1rm": 0.65},
    ]}]},
]}
prog_b = {"name": "Test B", "weeks": [{"days": [{"prescriptions": [
    {"exercise": "Squat (Barbell)", "sets_count": 5, "rep_min": 5, "progression_type": "rpe", "target_rpe": 8},
]}]}]}

pa = programs.save(conn, programs.ProgramIn.model_validate(prog_a))
step({"op": "program", "body": prog_a}, programs.export(conn, pa))
pb = programs.save(conn, programs.ProgramIn.model_validate(prog_b))
step({"op": "program", "body": prog_b}, programs.export(conn, pb))
pids = [pa, pb]

for bad in [
    {"name": "x", "weeks": []},
    {"name": "x", "weeks": [{"days": [{"prescriptions": [{"exercise": "A", "sets_count": 3, "rep_min": 5,
                                                          "progression_type": "linear"}]}]}]},
    {"name": "x", "weeks": [{"days": [{"prescriptions": [{"exercise": "A", "sets_count": 3, "rep_min": 8,
                                                          "rep_max": 8, "progression_type": "double",
                                                          "increment_kg": 2.5}]}]}]},
    {"name": "x", "weeks": [{"days": [{"prescriptions": [{"exercise": "A", "sets_count": 3, "rep_min": 5,
                                                          "progression_type": "rpe", "target_rpe": 8,
                                                          "amrap_rule": {"mode": "tm"}}]}]}]},
]:
    step({"op": "invalid_program", "body": bad})


def strip(day_pos):
    return {"week": day_pos[0], "day": day_pos[1]}


def program_workout(n: int, when: datetime, day_pos=None):
    nxt = programs.next_workout(conn, None if day_pos is None else
                                conn.execute("SELECT id FROM program_days WHERE program_id = ? AND week_num = ? AND "
                                             "day_num = ?", (pids[0], *day_pos)).fetchone()[0])
    exs = []
    for e in nxt["exercises"]:
        sets = []
        for s in e["sets"]:
            w = s["target_weight_kg"] if s["target_weight_kg"] is not None else 40.0
            sets.append({"weight_kg": w, "reps": rng.randint(1, 12), "set_type": s["set_type"],
                         "target_reps": s["target_reps"], "target_weight_kg": s["target_weight_kg"]})
        exs.append({"name": e["exercise"], "sets": sets})
    body = {"finished_at": local_iso(when), "title": nxt["title"], "program": nxt["program"],
            "duration_sec": 3000, "exercises": exs}
    pos = (nxt["week_num"], nxt["day_num"])
    wid = f"wr-prog-{n:04d}"
    save(wid, {**body, "enrollment_id": nxt["enrollment_id"], "program_day_id": nxt["program_day_id"]})
    step({"op": "workout", "id": wid, "body": body, "program_day": strip(pos)})


try:
    programs.enroll(conn, pids[0])
except programs.ProgramError:
    raise
step({"op": "enroll", "program": 0, "week": 1, "day": 1}, programs.active_enrollment(conn))

when = datetime.combine(TODAY - timedelta(days=25), datetime.min.time()) + timedelta(hours=19)
for i in range(1, 4):
    step({"op": "next"}, programs.next_workout(conn))
    for pos in [(1, 1), (1, 2), (1, 3)]:
        step({"op": "next_day", "day": strip(pos)}, programs.next_workout(conn, conn.execute(
            "SELECT id FROM program_days WHERE program_id = ? AND week_num = ? AND day_num = ?",
            (pids[0], *pos)).fetchone()[0]))
    program_workout(i, when)
    step({"op": "tms"}, exercises.list_training_maxes(conn))
    when += timedelta(days=2)
# out of order: log day 1 again (repeat), then move and skip around
program_workout(10, when, (1, 1))
step({"op": "active"}, programs.active_enrollment(conn))
programs.move_enrollment(conn, 1, 2)
step({"op": "move", "week": 1, "day": 2}, programs.active_enrollment(conn))
step({"op": "next"}, programs.next_workout(conn))
programs.move_enrollment(conn, 2, 1)
step({"op": "move", "week": 2, "day": 1}, programs.active_enrollment(conn))
program_workout(11, when + timedelta(days=1))
step({"op": "active"}, programs.active_enrollment(conn))
step({"op": "list_programs"}, programs.list_programs(conn))

# enroll in B, it ends A
programs.enroll(conn, pids[1])
step({"op": "enroll", "program": 1, "week": 1, "day": 1}, programs.active_enrollment(conn))
step({"op": "next"}, programs.next_workout(conn))
programs.unenroll(conn)
step({"op": "unenroll"}, programs.active_enrollment(conn))

for name in ["Squat (Barbell)", "Barbell Row", "Unknown thing"]:
    step({"op": "previous", "exercise": name}, workouts.previous(conn, name))
step({"op": "library"}, exercises.list_all(conn))

out_stats = {
    "prs": stats.prs(conn, TODAY),
    "sessions": stats.list_sessions(conn, 20, 5),
    "detail": stats.session_detail(conn, "wr-prog-0002"),
    "weekly": stats.weekly_volume(conn, 16, TODAY),
    "streak": stats.week_streak(conn, TODAY, 12),
    "history": {lift: stats.lift_history(conn, lift) for lift in ("squat", "bench", "deadlift")},
    "estimate": {lift: stats.lift_estimate(conn, lift) for lift in ("squat", "bench", "deadlift")},
    "actual": {lift: stats.actual_maxes(conn, lift) for lift in ("squat", "bench", "deadlift")},
    "curve": {lift: stats.rep_max_curve(conn, lift, TODAY) for lift in ("squat", "bench", "deadlift")},
    "intensity": stats.intensity_distribution(conn, 20, None, TODAY),
    "intensity_bench": stats.intensity_distribution(conn, 20, "bench", TODAY),
    "timeline": stats.pr_timeline(conn, TODAY),
    "total": stats.total_series(conn, "m"),
    "bodyweight": stats.list_bodyweight(conn),
    "exercise_names": stats.exercise_names(conn),
}

out = Path(__file__).parent / "fixtures" / "scenario.json"
out.write_text(json.dumps({"today": TODAY.isoformat(), "boostcamp": boostcamp, "steps": steps, "stats": out_stats},
                          default=str))
print(f"wrote {out}: {len(steps)} steps")
