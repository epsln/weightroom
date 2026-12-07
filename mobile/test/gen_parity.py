"""Generate parity fixtures for the mobile domain port (mobile/src/lib/domain).

Run from backend/:  uv run python ../mobile/test/gen_parity.py
Writes ../mobile/test/fixtures/parity.json. The TypeScript tests replay every case.
"""

from __future__ import annotations

import json
import random
from datetime import date, timedelta
from pathlib import Path

from app import estimate, progression
from app.normalize import brzycki

rng = random.Random(42)
cases: dict[str, list] = {k: [] for k in (
    "round", "brzycki", "round_step", "rep_label", "effort_target", "pct_target",
    "linear", "double", "amrap_load", "estimate", "dots",
)}

for x in [0.5, 1.5, 2.5, 2.675, 1.005, 92.125, 111.115, -2.5, 0.125, 33.335, 101.25]:
    for nd in (0, 2):
        cases["round"].append({"x": x, "nd": nd, "out": round(x, nd)})
for _ in range(300):
    x = round(rng.uniform(-200, 400), rng.choice([1, 2, 3, 4]))
    nd = rng.choice([0, 1, 2])
    cases["round"].append({"x": x, "nd": nd, "out": round(x, nd)})

for _ in range(200):
    w, r = round(rng.uniform(20, 300) * 4) / 4, rng.randint(0, 15)
    cases["brzycki"].append({"w": w, "r": r, "out": brzycki(w, r)})

steps = [0, 1, 1.25, 2.5, 5, 2.268]
for _ in range(300):
    w, s = rng.uniform(10, 300), rng.choice(steps)
    cases["round_step"].append({"w": w, "s": s, "out": progression.round_step(w, s)})

for lo, hi, a in [(5, None, False), (5, 5, False), (8, 12, False), (5, None, True), (3, 5, True)]:
    cases["rep_label"].append({"lo": lo, "hi": hi, "a": a, "out": progression.rep_label(lo, hi, a)})

for _ in range(300):
    e1 = rng.choice([None, rng.uniform(40, 300)])
    reps = rng.randint(1, 15)
    s = rng.choice(steps)
    rpe = rng.choice([None, 6, 7, 7.5, 8, 8.5, 9, 10])
    rir = rng.choice([None, 0, 1, 2, 3]) if rpe is None else None
    cases["effort_target"].append({"e1": e1, "reps": reps, "s": s, "rpe": rpe, "rir": rir,
                                   "out": progression.effort_target(e1, reps, s, rpe=rpe, rir=rir)})
    tm, pct = rng.choice([None, rng.uniform(40, 300)]), rng.choice([0.65, 0.75, 0.85, 0.9, 0.95, 1.0])
    cases["pct_target"].append({"tm": tm, "pct": pct, "s": s, "out": progression.pct_target(tm, pct, s)})


def rand_last():
    if rng.random() < 0.1:
        return []
    load = round(rng.uniform(40, 200) / 2.5) * 2.5
    return [[load if rng.random() < 0.8 else load - 10, rng.randint(3, 12)] for _ in range(rng.randint(1, 5))]


for _ in range(300):
    last = rand_last()
    sc, rmin = rng.randint(1, 5), rng.randint(3, 8)
    inc, s = rng.choice([1.25, 2.5, 5]), rng.choice(steps)
    tl = [tuple(x) for x in last]
    cases["linear"].append({"last": last, "sc": sc, "rmin": rmin, "inc": inc, "s": s,
                            "out": list(progression.linear(tl, sc, rmin, inc, s))})
    rmax = rmin + rng.randint(1, 5)
    trig = rng.choice(progression.DOUBLE_TRIGGERS)
    cases["double"].append({"last": last, "sc": sc, "rmin": rmin, "rmax": rmax, "inc": inc, "s": s, "t": trig,
                            "out": list(progression.double(tl, sc, rmin, rmax, inc, s, trig))})
    load = None if not last else max(w for w, _ in last)
    ar = rng.choice([None, 0, 1, 2, 3, 5, 7, 10])
    tiers = rng.choice([list(progression.DEFAULT_AMRAP_TIERS), [(0, -5.0), (3, 0.0), (5, 2.5)]])
    cases["amrap_load"].append({"load": load, "ar": ar, "tiers": tiers, "s": s,
                                "out": list(progression.amrap_load(load, ar, tiers, s))})

start = date(2026, 1, 1)
for _ in range(60):
    sets = []
    for _ in range(rng.randint(0, 40)):
        d = start + timedelta(days=rng.randint(0, 120))
        sets.append({"date": d.isoformat(), "weight_kg": round(rng.uniform(40, 200) * 4) / 4, "reps": rng.randint(0, 15)})
    obs = [estimate.SetObs(date.fromisoformat(s["date"]), s["weight_kg"], s["reps"]) for s in sets]
    as_of = start + timedelta(days=rng.randint(0, 130))
    cases["estimate"].append({"sets": sets, "as_of": as_of.isoformat(),
                              "out": estimate.estimate_1rm(obs, as_of),
                              "series": estimate.estimate_series(obs)})

for _ in range(100):
    t, bw, sex = rng.uniform(100, 900), rng.uniform(30, 220), rng.choice(["m", "f"])
    cases["dots"].append({"t": t, "bw": bw, "sex": sex, "out": estimate.dots(t, bw, sex)})

out = Path(__file__).parent / "fixtures" / "parity.json"
out.parent.mkdir(exist_ok=True)
out.write_text(json.dumps(cases))
print(f"wrote {out} ({sum(len(v) for v in cases.values())} cases)")
