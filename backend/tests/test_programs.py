import pytest

from app import progression as pg

from .test_api import client  # noqa: F401  (fixture)

# --- progression math (pure) -----------------------------------------------------------


def test_round_step():
    assert pg.round_step(101.2, 2.5) == 100.0
    assert pg.round_step(101.3, 2.5) == 102.5
    assert pg.round_step(101.3, 0) == 101.3


def test_pct_target():
    assert pg.pct_target(200, 0.75, 2.5) == 150.0
    assert pg.pct_target(183, 0.8, 2.5) == 147.5  # 146.4 -> 147.5
    assert pg.pct_target(None, 0.8, 2.5) is None


def test_effort_target():
    # RPE 10 x 1 is the e1RM itself; RPE 8 x 5 == 7 reps to failure.
    assert pg.effort_target(150, 1, 0.25, rpe=10) == 150
    assert pg.effort_target(150, 5, 0.25, rpe=8) == pytest.approx(150 * 30 / 36, abs=0.25)
    assert pg.effort_target(150, 5, 0.25, rir=2) == pg.effort_target(150, 5, 0.25, rpe=8)
    assert pg.effort_target(None, 5, 2.5, rpe=8) is None
    assert pg.load_for(150, 30, 5) is None


def test_rep_label():
    assert pg.rep_label(5, None) == "5"
    assert pg.rep_label(8, 12) == "8-12"
    assert pg.rep_label(5, 5, amrap=True) == "5+"


def test_linear():
    assert pg.linear([], 3, 5, 2.5, 2.5)[0] is None
    assert pg.linear([(100, 5)] * 3, 3, 5, 2.5, 2.5)[0] == 102.5
    assert pg.linear([(100, 5), (100, 5), (100, 4)], 3, 5, 2.5, 2.5)[0] == 100
    # Too few sets at the working load: repeat.
    assert pg.linear([(100, 5), (100, 5), (90, 8)], 3, 5, 2.5, 2.5)[0] == 100


def test_double():
    assert pg.double([(60, 12)] * 3, 3, 8, 12, 2.5, 2.5)[0] == 62.5
    assert pg.double([(60, 12), (60, 11), (60, 10)], 3, 8, 12, 2.5, 2.5)[0] == 60


# --- API ------------------------------------------------------------------------------

def rx(exercise, **kw):
    return {"exercise": exercise, "sets_count": 3, "rep_min": 5, **kw}


def program_body(**kw):
    body = {
        "name": "Test program",
        "weeks": [
            {"days": [
                {"title": "Heavy", "prescriptions": [
                    rx("Squat (Barbell)", progression_type="pct_1rm", target_pct_1rm=0.8),
                    rx("Test Curl", rep_min=8, rep_max=12, progression_type="double", increment_kg=2.5),
                ]},
                {"prescriptions": [rx("Bench Press (Barbell)", target_rpe=8)]},
            ]},
            {"days": [{"prescriptions": [rx("Deadlift (Barbell)", progression_type="linear", increment_kg=5)]}]},
        ],
    }
    body.update(kw)
    return body


def lib_id(client, name):  # noqa: F811
    return next(e["id"] for e in client.get("/api/exercises/library").json() if e["name"] == name)


def test_library_seeded_and_crud(client):  # noqa: F811
    lib = {e["name"]: e for e in client.get("/api/exercises/library").json()}
    assert lib["Squat (Barbell)"]["lift"] == "squat" and lib["Squat (Barbell)"]["sets"] > 0
    assert "Deadlift" in lib  # from the lift mapping, never logged
    assert client.post("/api/exercises/library", json={"name": "squat (barbell)"}).status_code == 409
    new = client.post("/api/exercises/library", json={"name": "Hack Squat", "equipment": "machine"}).json()
    renamed = client.put(f"/api/exercises/library/{new['id']}", json={"name": "Hack Squat (Machine)"}).json()
    assert renamed["name"] == "Hack Squat (Machine)" and renamed["equipment"] == "machine"
    # Mapping a library exercise to a lift updates the profile mapping.
    client.put(f"/api/exercises/library/{new['id']}", json={"lift": "squat"})
    assert "Hack Squat (Machine)" in client.get("/api/profile").json()["lift_map"]["squat"]
    sq = lib["Squat (Barbell)"]["id"]
    assert client.put(f"/api/exercises/library/{sq}", json={"name": "Other"}).status_code == 409
    assert client.delete(f"/api/exercises/library/{sq}").status_code == 409
    assert client.delete(f"/api/exercises/library/{new['id']}").json() == {"ok": True}
    assert "Hack Squat (Machine)" not in client.get("/api/profile").json()["lift_map"]["squat"]
    # Saving a workout adds new names.
    client.put("/api/workouts/wr-00000000-aaaa", json={
        "finished_at": "2026-03-02T18:30:00+01:00",
        "exercises": [{"name": "Nordic Curl", "sets": [{"weight_kg": 0, "reps": 5}]}],
    })
    assert lib_id(client, "Nordic Curl")


def test_training_maxes(client):  # noqa: F811
    sq = lib_id(client, "Squat (Barbell)")
    tm = client.put(f"/api/training-maxes/{sq}", json={"weight_kg": 150}).json()
    assert tm["weight_kg"] == 150 and tm["estimated_1rm_kg"] > 0
    est = client.put(f"/api/training-maxes/{sq}", json={"from_estimate": True, "pct": 0.9}).json()
    assert est["weight_kg"] % 2.5 == 0
    assert est["weight_kg"] == pytest.approx(est["estimated_1rm_kg"] * 0.9, abs=1.25)
    nope = client.post("/api/exercises/library", json={"name": "Zercher Squat"}).json()["id"]  # no history
    assert client.put(f"/api/training-maxes/{nope}", json={"from_estimate": True}).status_code == 422
    assert client.put(f"/api/training-maxes/{nope}", json={}).status_code == 422
    assert len(client.get("/api/training-maxes").json()) == 1
    assert client.delete(f"/api/training-maxes/{sq}").json() == {"ok": True}
    assert client.delete(f"/api/training-maxes/{sq}").status_code == 404


def test_plate_step_profile(client):  # noqa: F811
    assert client.get("/api/profile").json()["plate_step_kg"] == 2.5
    assert client.put("/api/profile", json={"plate_step_kg": 1.25}).json()["plate_step_kg"] == 1.25
    assert client.put("/api/profile", json={"plate_step_kg": 0}).status_code == 422


@pytest.mark.parametrize("bad", [
    {"progression_type": "rpe"},
    {"progression_type": "rir"},
    {"progression_type": "pct_1rm"},
    {"progression_type": "linear"},
    {"progression_type": "double", "increment_kg": 2.5},
    {"progression_type": "double", "increment_kg": 2.5, "rep_max": 5},
    {"target_rpe": 8, "rep_max": 3},
    {"target_rpe": 8, "set_type": "warmup"},
])
def test_program_validation(client, bad):  # noqa: F811
    body = program_body(weeks=[{"days": [{"prescriptions": [rx("Squat", **bad)]}]}])
    assert client.post("/api/programs", json=body).status_code == 422


def test_program_crud_and_export(client):  # noqa: F811
    p = client.post("/api/programs", json=program_body()).json()
    assert p["weeks_count"] == 2 and p["days_per_week"] == 2
    assert [len(w["days"]) for w in p["weeks"]] == [2, 1]
    assert p["weeks"][0]["days"][0]["prescriptions"][1]["exercise"] == "Test Curl"
    exported = client.get(f"/api/programs/{p['id']}/export").json()
    assert exported["format"] == "weightroom.program/v1"
    copy = client.post("/api/programs/import", json=exported).json()
    assert client.get(f"/api/programs/{copy['id']}/export").json() == exported
    edited = client.put(f"/api/programs/{p['id']}", json=program_body(name="Renamed", weeks=program_body()["weeks"][:1])).json()
    assert edited["name"] == "Renamed" and edited["weeks_count"] == 1
    assert len(client.get("/api/programs").json()) == 2
    assert client.delete(f"/api/programs/{copy['id']}").json() == {"ok": True}
    assert client.get(f"/api/programs/{copy['id']}").status_code == 404


def log(client, wid, nxt, sets_for=lambda e: [{"weight_kg": e["target_weight_kg"] or 50, "reps": 12}]):  # noqa: F811
    body = {
        # After the fixture's sessions, so it is the latest history.
        "finished_at": f"2030-01-{int(wid[-2:]):02d}T18:30:00+01:00",
        "enrollment_id": nxt["enrollment_id"], "program_day_id": nxt["program_day_id"],
        "exercises": [
            {"name": e["exercise"], "sets": [{**s, "target_reps": e["target_reps"],
                                              "target_weight_kg": e["target_weight_kg"]} for s in sets_for(e)]}
            for e in nxt["exercises"]
        ],
    }
    r = client.put(f"/api/workouts/{wid}", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_enrollment_flow(client):  # noqa: F811
    assert client.get("/api/workouts/next").json() is None
    p = client.post("/api/programs", json=program_body()).json()
    # pct_1rm needs a training max.
    r = client.post(f"/api/programs/{p['id']}/enroll")
    assert r.status_code == 422 and "Squat (Barbell)" in r.json()["detail"]
    client.put(f"/api/training-maxes/{lib_id(client, 'Squat (Barbell)')}", json={"weight_kg": 150})
    assert client.post(f"/api/programs/{p['id']}/enroll").json()["current_day"] == 1

    nxt = client.get("/api/workouts/next").json()
    assert (nxt["week_num"], nxt["day_num"], nxt["title"]) == (1, 1, "Heavy")
    squat, curl = nxt["exercises"]
    assert squat["target_weight_kg"] == 120 and squat["target_reps"] == "5"
    assert curl["target_weight_kg"] is None and curl["target_reps"] == "8-12"

    d = log(client, "wr-prog-00000001", nxt)
    assert d["exercises"][0]["sets"][0]["target_weight_kg"] == 120
    assert d["exercises"][0]["sets"][0]["target_reps"] == "5"
    # Retrying the same upload doesn't skip a day.
    log(client, "wr-prog-00000001", nxt)
    nxt2 = client.get("/api/workouts/next").json()
    assert (nxt2["week_num"], nxt2["day_num"]) == (1, 2)
    bench = nxt2["exercises"][0]
    assert bench["target_weight_kg"] and bench["e1rm_kg"] and bench["last_weight_kg"]

    # A stale upload for an old day is stored but doesn't move the enrollment.
    log(client, "wr-prog-00000002", nxt)
    assert client.get("/api/workouts/next").json()["day_num"] == 2

    log(client, "wr-prog-00000003", nxt2)
    nxt3 = client.get("/api/workouts/next").json()
    assert (nxt3["week_num"], nxt3["day_num"]) == (2, 1)
    dl = nxt3["exercises"][0]
    log(client, "wr-prog-00000004", nxt3,
        lambda e: [{"weight_kg": e["target_weight_kg"], "reps": 5}] * 3)
    # Last day done: enrollment finished.
    assert client.get("/api/workouts/next").json() is None
    assert client.get("/api/enrollments/active").json() is None
    assert dl["target_weight_kg"] == pytest.approx(dl["last_weight_kg"] + 5) or dl["target_weight_kg"] == dl["last_weight_kg"]


def test_one_active_enrollment(client):  # noqa: F811
    body = program_body(weeks=[{"days": [{"prescriptions": [rx("Squat", target_rpe=8)]}]}])
    a = client.post("/api/programs", json=body).json()
    b = client.post("/api/programs", json=body).json()
    client.post(f"/api/programs/{a['id']}/enroll")
    client.post(f"/api/programs/{b['id']}/enroll", json={"week": 1, "day": 1})
    progs = {p["id"]: p for p in client.get("/api/programs").json()}
    assert progs[a["id"]]["enrollment"] is None and progs[b["id"]]["enrollment"]["active"] == 1
    assert client.post(f"/api/programs/{a['id']}/enroll", json={"week": 3}).status_code == 422
    assert client.delete("/api/enrollments/active").json() == {"ok": True}
    assert client.delete("/api/enrollments/active").status_code == 404


def test_linear_and_double_from_history(client):  # noqa: F811
    body = program_body(weeks=[{"days": [{"prescriptions": [
        rx("Test Press", progression_type="linear", increment_kg=5),
        rx("Test Curl", rep_min=8, rep_max=12, progression_type="double", increment_kg=2.5),
    ]}]}] * 3)
    p = client.post("/api/programs", json=body).json()
    client.post(f"/api/programs/{p['id']}/enroll")
    nxt = client.get("/api/workouts/next").json()
    log(client, "wr-lin-00000001", nxt, lambda e: [{"weight_kg": 100 if e["exercise"] == "Test Press" else 40,
                                                   "reps": 12 if e["exercise"] == "Test Curl" else 5}] * 3)
    press, curl = client.get("/api/workouts/next").json()["exercises"]
    assert press["target_weight_kg"] == 105 and curl["target_weight_kg"] == 42.5
    nxt = client.get("/api/workouts/next").json()
    log(client, "wr-lin-00000002", nxt, lambda e: [{"weight_kg": e["target_weight_kg"], "reps": 4}] * 3)
    press, curl = client.get("/api/workouts/next").json()["exercises"]
    assert press["target_weight_kg"] == 105 and curl["target_weight_kg"] == 42.5


def wave(*rows, kind="pct_1rm"):
    """rows: (reps, value, set_type)."""
    out = []
    for reps, value, set_type in rows:
        key = {"pct_1rm": "target_pct_1rm", "rpe": "target_rpe", "rir": "target_rir"}[kind]
        out.append({"rep_min": reps, "set_type": set_type, "progression_type": kind, key: value})
    return out


def test_set_by_set_prescriptions(client):  # noqa: F811
    five31 = wave((5, 0.75, "working"), (3, 0.85, "working"), (1, 0.95, "amrap"))
    pyramid = wave((8, 7, "working"), (5, 8, "working"), (3, 9, "working"), (5, 8, "working"), (8, 7, "dropset"),
                   kind="rpe")
    body = program_body(weeks=[{"days": [{"prescriptions": [
        {"exercise": "Squat (Barbell)", "sets": five31, "rest_sec": 240},
        {"exercise": "Bench Press (Barbell)", "sets": pyramid},
    ]}]}])
    p = client.post("/api/programs", json=body).json()
    sq = p["weeks"][0]["days"][0]["prescriptions"][0]
    assert sq["sets_count"] == 3 and sq["rep_min"] == 1 and sq["progression_type"] == "pct_1rm"
    assert [x["rep_min"] for x in sq["sets"]] == [5, 3, 1]

    exported = client.get(f"/api/programs/{p['id']}/export").json()
    assert exported["weeks"][0]["days"][0]["prescriptions"][0]["sets"] == five31
    copy = client.post("/api/programs/import", json=exported).json()
    assert client.get(f"/api/programs/{copy['id']}/export").json() == exported

    # %-of-TM sets need a training max to enroll.
    assert client.post(f"/api/programs/{p['id']}/enroll").status_code == 422
    client.put(f"/api/training-maxes/{lib_id(client, 'Squat (Barbell)')}", json={"weight_kg": 200})
    client.post(f"/api/programs/{p['id']}/enroll")
    squat, bench = client.get("/api/workouts/next").json()["exercises"]
    assert [(x["target_weight_kg"], x["target_reps"], x["set_type"]) for x in squat["sets"]] == [
        (150, "5", "working"), (170, "3", "working"), (190, "1+", "amrap")]
    assert squat["reason"] == "75% / 85% / 95% of TM"
    w = [x["target_weight_kg"] for x in bench["sets"]]
    assert w[0] < w[1] < w[2] and w[1] == w[3] and w[0] == w[4]
    assert bench["sets"][4]["set_type"] == "dropset"


def test_set_by_set_validation(client):  # noqa: F811
    def post(sets):
        body = program_body(weeks=[{"days": [{"prescriptions": [{"exercise": "Squat", "sets": sets}]}]}])
        return client.post("/api/programs", json=body).status_code

    assert post([]) == 422
    assert post([{"rep_min": 5, "progression_type": "rpe"}]) == 422
    assert post([{"rep_min": 5, "progression_type": "linear", "increment_kg": 2.5}]) == 422
    assert post([{"rep_min": 5, "rep_max": 3, "target_pct_1rm": 0.7}]) == 422
    assert post([{"rep_min": 5, "target_pct_1rm": 0.7}, {"rep_min": 5, "progression_type": "rir", "target_rir": 2}]) == 201


# --- double triggers and AMRAP rules ------------------------------------------------------

def test_double_triggers():
    last = [(60, 12), (60, 10), (60, 9)]
    assert pg.double(last, 3, 8, 12, 2.5, 2.5, "all")[0] == 60
    w, why = pg.double(last, 3, 8, 12, 2.5, 2.5, "first")
    assert w == 62.5 and "first set" in why
    assert pg.double(last, 3, 8, 12, 2.5, 2.5, "total")[0] == 60  # 31 < 36
    assert pg.double([(60, 12), (60, 12), (60, 12)], 3, 8, 12, 2.5, 2.5, "total")[0] == 62.5
    assert "last 12, 10, 9" in pg.double(last, 3, 8, 12, 2.5, 2.5, "all")[1]


def test_amrap_tiers():
    tiers = pg.DEFAULT_AMRAP_TIERS
    assert [pg.amrap_increment(r, tiers) for r in (0, 1, 2, 3, 4, 5, 6, 12)] == [0, 0, 2.5, 2.5, 5, 5, 7.5, 7.5]
    custom = [(0, -5), (3, 0), (5, 2.5)]
    assert [pg.amrap_increment(r, custom) for r in (1, 3, 8)] == [-5, 0, 2.5]
    assert pg.amrap_load(100, 4, tiers, 2.5) == (105, "+5 kg: 4 reps on the AMRAP set")
    assert pg.amrap_load(100, None, tiers, 2.5)[0] == 100
    assert pg.amrap_load(None, 4, tiers, 2.5)[0] is None


def test_amrap_rule_validation(client):  # noqa: F811
    def post(rx_):
        body = program_body(weeks=[{"days": [{"prescriptions": [rx_]}]}])
        return client.post("/api/programs", json=body).status_code

    tm = {"mode": "tm"}
    assert post(rx("Squat", progression_type="pct_1rm", target_pct_1rm=0.8, amrap_rule=tm)) == 422  # no AMRAP set
    assert post(rx("Squat", progression_type="pct_1rm", target_pct_1rm=0.8, set_type="amrap", amrap_rule=tm)) == 201
    assert post(rx("Squat", target_rpe=8, set_type="amrap", amrap_rule=tm)) == 422
    load = {"mode": "load", "tiers": [{"min_reps": 0, "increment_kg": 0}, {"min_reps": 0, "increment_kg": 5}]}
    assert post(rx("Squat", progression_type="linear", set_type="amrap", amrap_rule=load)) == 422  # duplicate tier
    load["tiers"] = [{"min_reps": 8, "increment_kg": 5}, {"min_reps": 0, "increment_kg": 0}]
    assert post(rx("Squat", progression_type="linear", set_type="amrap", amrap_rule=load)) == 201  # no increment_kg needed
    assert post({"exercise": "Squat", "sets": wave((5, 0.85, "working")), "amrap_rule": tm}) == 422
    assert post({"exercise": "Squat", "sets": wave((5, 0.85, "working"), (1, 0.95, "amrap")), "amrap_rule": tm}) == 201
    assert post({"exercise": "Squat", "sets": wave((5, 0.85, "amrap")), "amrap_rule": {"mode": "load"}}) == 422


def test_amrap_updates_training_max(client):  # noqa: F811
    tiers = [{"min_reps": 0, "increment_kg": -5}, {"min_reps": 2, "increment_kg": 2.5}, {"min_reps": 4, "increment_kg": 5}]
    nsuns = {"exercise": "Squat (Barbell)", "amrap_rule": {"mode": "tm", "tiers": tiers},
             "sets": wave((5, 0.75, "working"), (1, 0.95, "amrap"), (5, 0.65, "amrap"))}
    body = program_body(weeks=[{"days": [{"prescriptions": [nsuns]}]}] * 3)
    p = client.post("/api/programs", json=body).json()
    assert client.get(f"/api/programs/{p['id']}/export").json()["weeks"][0]["days"][0]["prescriptions"][0]["amrap_rule"]["tiers"] == tiers
    sq = lib_id(client, "Squat (Barbell)")
    client.put(f"/api/training-maxes/{sq}", json={"weight_kg": 200})
    client.post(f"/api/programs/{p['id']}/enroll")
    nxt = client.get("/api/workouts/next").json()
    assert "updates the TM" in nxt["exercises"][0]["reason"]

    def amrap_reps(first_amrap):
        return lambda e: [{"weight_kg": 150, "reps": 5}, {"weight_kg": 190, "reps": first_amrap, "set_type": "amrap"},
                          {"weight_kg": 130, "reps": 10, "set_type": "amrap"}]

    log(client, "wr-tm-00000001", nxt, amrap_reps(5))  # first AMRAP set (1+) counts, not the last (5+)
    tm = lambda: next(t["weight_kg"] for t in client.get("/api/training-maxes").json() if t["exercise_id"] == sq)
    assert tm() == 205
    log(client, "wr-tm-00000001", nxt, amrap_reps(5))  # retry: no double update
    assert tm() == 205
    nxt = client.get("/api/workouts/next").json()
    assert nxt["exercises"][0]["sets"][1]["target_weight_kg"] == 195  # 95% of 205 -> 194.75
    log(client, "wr-tm-00000002", nxt, amrap_reps(1))
    assert tm() == 200


def test_amrap_load_progression(client):  # noqa: F811
    rule = {"mode": "load", "tiers": [{"min_reps": 0, "increment_kg": 0}, {"min_reps": 8, "increment_kg": 2.5},
                                      {"min_reps": 12, "increment_kg": 5}]}
    body = program_body(weeks=[{"days": [{"prescriptions": [
        rx("Test Row", progression_type="linear", set_type="amrap", amrap_rule=rule)]}]}] * 3)
    p = client.post("/api/programs", json=body).json()
    client.post(f"/api/programs/{p['id']}/enroll")
    nxt = client.get("/api/workouts/next").json()
    assert [x["set_type"] for x in nxt["exercises"][0]["sets"]] == ["working", "working", "amrap"]
    log(client, "wr-ld-00000001", nxt, lambda e: [{"weight_kg": 80, "reps": 5}] * 2
        + [{"weight_kg": 80, "reps": 9, "set_type": "amrap"}])
    e = client.get("/api/workouts/next").json()["exercises"][0]
    assert e["target_weight_kg"] == 82.5 and "9 reps" in e["reason"]


def test_double_trigger_null_accepted(client):  # noqa: F811
    body = program_body(weeks=[{"days": [{"prescriptions": [
        rx("Squat", target_rpe=8, double_trigger=None),
        rx("Leg Curl", rep_min=8, rep_max=12, progression_type="double", increment_kg=2.5, double_trigger=None),
    ]}]}])
    r = client.post("/api/programs", json=body)
    assert r.status_code == 201, r.text
    curl = r.json()["weeks"][0]["days"][0]["prescriptions"][1]
    assert curl["double_trigger"] == "all"


def test_days_out_of_order(client):  # noqa: F811
    client.put(f"/api/training-maxes/{lib_id(client, 'Squat (Barbell)')}", json={"weight_kg": 150})
    p = client.post("/api/programs", json=program_body()).json()
    client.post(f"/api/programs/{p['id']}/enroll")
    days = [d for w in p["weeks"] for d in w["days"]]
    # Any day of the active program can be resolved.
    d2 = client.get(f"/api/workouts/next?day_id={days[1]['id']}").json()
    assert (d2["week_num"], d2["day_num"], d2["completed"]) == (1, 2, False)
    assert (d2["current_week"], d2["current_day"]) == (1, 1)
    assert client.get("/api/workouts/next?day_id=999999").status_code == 404

    # Doing day 2 first leaves day 1 as the current day, and marks day 2 done.
    log(client, "wr-ooo-00000011", d2)
    nxt = client.get("/api/workouts/next").json()
    assert (nxt["week_num"], nxt["day_num"]) == (1, 1)
    e = client.get("/api/enrollments/active").json()
    assert e["completed_day_ids"] == [days[1]["id"]]
    assert client.get(f"/api/programs/{p['id']}").json()["enrollment"]["completed_day_ids"] == [days[1]["id"]]

    # Logging day 1 then skips the already done day 2.
    log(client, "wr-ooo-00000012", nxt)
    nxt = client.get("/api/workouts/next").json()
    assert (nxt["week_num"], nxt["day_num"]) == (2, 1)

    # Jump the pointer back; logged days are kept.
    r = client.put("/api/enrollments/active", json={"week": 1, "day": 2})
    assert r.status_code == 200 and len(r.json()["completed_day_ids"]) == 2
    assert client.put("/api/enrollments/active", json={"week": 9, "day": 1}).status_code == 422
    nxt = client.get("/api/workouts/next").json()
    assert nxt["completed"] is True
    # Redoing a done day doesn't advance.
    log(client, "wr-ooo-00000013", nxt)
    assert client.get("/api/workouts/next").json()["day_num"] == 2


def test_week_streak(conn):
    from datetime import date

    from app import stats

    conn.execute("DELETE FROM sets")
    conn.execute("DELETE FROM sessions")

    def add(i, d):
        iso = d.isocalendar()
        conn.execute(
            "INSERT INTO sessions (id, date, finished_at, iso_year, iso_week) VALUES (?, ?, ?, ?, ?)",
            (f"s{i}", d.isoformat(), f"{d.isoformat()} 10:00:00", iso.year, iso.week),
        )

    today = date(2030, 1, 16)  # Wednesday
    for i, d in enumerate([date(2030, 1, 7), date(2030, 1, 1), date(2029, 12, 24),  # 3 weeks running
                           date(2029, 12, 3), date(2029, 11, 26)]):
        add(i, d)
    s = stats.week_streak(conn, today=today, weeks=4)
    # Nothing this week yet: the streak still counts up to last week.
    assert (s["current"], s["best"], s["this_week_sessions"], s["this_week_done"]) == (3, 3, 0, False)
    assert [w["active"] for w in s["weeks"]] == [True, True, True, False]
    add(9, today)
    s = stats.week_streak(conn, today=today)
    assert (s["current"], s["best"], s["this_week_sessions"]) == (4, 4, 1)
    assert stats.week_streak(conn, today=date(2030, 2, 1))["current"] == 0


def staged_rule(**kw):
    rule = {
        "stages": [{"sets": 5, "reps": 3, "amrap": True},
                   {"sets": 6, "reps": 2, "amrap": True},
                   {"sets": 10, "reps": 1, "amrap": True}],
        "increment_kg": 5,
        "start_pct_1rm": 0.85,
        "reset": "restart",
    }
    rule.update(kw)
    return rule


def staged_program(exercise="Squat (Barbell)", rule=None, repeat=True, days=1):
    rx_ = {"exercise": exercise, "progression_type": "staged", "staged_rule": rule or staged_rule()}
    return {
        "name": "Staged",
        "repeat": repeat,
        "weeks": [{"days": [{"title": f"Day {i + 1}", "prescriptions": [rx_]} for i in range(days)]}],
    }


def log_staged_sets(client, wid, nxt, sets_for):  # noqa: F811
    body = {
        "finished_at": "2031-01-01T18:00:00+01:00",
        "enrollment_id": nxt["enrollment_id"],
        "program_day_id": nxt["program_day_id"],
        "exercises": [{"name": e["exercise"], "sets": sets_for(e)} for e in nxt["exercises"]],
    }
    r = client.put(f"/api/workouts/{wid}", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def reps_for(exercise, reps, set_type="working"):
    return [{"weight_kg": exercise["target_weight_kg"], "reps": r, "set_type": set_type} for r in reps]


def test_staged_validation_and_export(client):  # noqa: F811
    bad_rules = [
        None,
        staged_rule(start_pct_1rm=None),
        staged_rule(stages=[]),
        staged_rule(increment_kg=0),
        staged_rule(stages=[{"sets": 0, "reps": 3}]),
        staged_rule(reset="bogus"),
    ]
    for rule in bad_rules:
        body = staged_program(rule=rule if rule is not None else staged_rule())
        if rule is None:
            body["weeks"][0]["days"][0]["prescriptions"][0].pop("staged_rule")
        assert client.post("/api/programs", json=body).status_code == 422
    # staged does not mix with set-by-set rows or amrap_rule
    body = staged_program()
    body["weeks"][0]["days"][0]["prescriptions"][0]["amrap_rule"] = {"mode": "load", "tiers": [{"min_reps": 0, "increment_kg": 0}]}
    assert client.post("/api/programs", json=body).status_code == 422
    body = staged_program()
    body["weeks"][0]["days"][0]["prescriptions"][0]["sets"] = [{"rep_min": 3, "progression_type": "pct_1rm", "target_pct_1rm": 0.8}]
    assert client.post("/api/programs", json=body).status_code == 422

    ok = client.post("/api/programs", json=staged_program()).json()
    assert ok["repeat"] == 1
    rx_ = ok["weeks"][0]["days"][0]["prescriptions"][0]
    assert rx_["progression_type"] == "staged" and rx_["staged_rule"]["stages"][0]["reps"] == 3
    exported = client.get(f"/api/programs/{ok['id']}/export").json()
    assert exported["repeat"] is True and exported["weeks"][0]["days"][0]["prescriptions"][0]["staged_rule"] == rx_["staged_rule"]
    copy = client.post("/api/programs/import", json=exported).json()
    assert client.get(f"/api/programs/{copy['id']}/export").json() == exported


def test_gzclp_t1_stages_and_reset(client):  # noqa: F811
    p = client.post("/api/programs", json=staged_program()).json()
    client.put(f"/api/training-maxes/{lib_id(client, 'Squat (Barbell)')}", json={"weight_kg": 100})
    client.post(f"/api/programs/{p['id']}/enroll")
    nxt = client.get("/api/workouts/next").json()
    sq = nxt["exercises"][0]
    assert sq["stage_index"] == 0 and sq["stage_count"] == 3
    assert sq["target_weight_kg"] == 85 and sq["target_reps"] == "3"
    assert len(sq["sets"]) == 5 and sq["sets"][-1]["set_type"] == "amrap"
    assert sq["sets"][-1]["target_reps"] == "3+"

    # success: all 15 reps -> +5 kg, same stage
    log_staged_sets(client, "wr-stg-00000001", nxt, lambda e: reps_for(e, [3, 3, 3, 3, 3], "amrap"))
    nxt = client.get("/api/workouts/next").json()
    sq = nxt["exercises"][0]
    assert sq["target_weight_kg"] == 90 and sq["stage_index"] == 0 and len(sq["sets"]) == 5
    # re-uploading the same workout does not advance again
    log_staged_sets(client, "wr-stg-00000001", nxt, lambda e: reps_for(e, [3, 3, 3, 3, 3], "amrap"))
    assert client.get("/api/workouts/next").json()["exercises"][0]["target_weight_kg"] == 90

    # fail 5x3 at 90 -> 6x2 same weight
    log_staged_sets(client, "wr-stg-00000002", nxt, lambda e: reps_for(e, [3, 3, 3, 3, 2], "amrap"))
    sq = client.get("/api/workouts/next").json()["exercises"][0]
    assert sq["target_weight_kg"] == 90 and sq["stage_index"] == 1 and len(sq["sets"]) == 6
    assert sq["sets"][-1]["target_reps"] == "2+"

    # success 6x2 -> +5 kg, still 6x2
    nxt = client.get("/api/workouts/next").json()
    log_staged_sets(client, "wr-stg-00000003", nxt, lambda e: reps_for(e, [2] * 6, "amrap"))
    sq = client.get("/api/workouts/next").json()["exercises"][0]
    assert sq["target_weight_kg"] == 95 and sq["stage_index"] == 1 and len(sq["sets"]) == 6

    # fail 6x2 -> 10x1
    nxt = client.get("/api/workouts/next").json()
    log_staged_sets(client, "wr-stg-00000004", nxt, lambda e: reps_for(e, [2, 2, 2, 2, 2, 1], "amrap"))
    sq = client.get("/api/workouts/next").json()["exercises"][0]
    assert sq["target_weight_kg"] == 95 and sq["stage_index"] == 2 and len(sq["sets"]) == 10

    # fail 10x1 -> reset to 5x3 at 85% of the current TM
    nxt = client.get("/api/workouts/next").json()
    log_staged_sets(client, "wr-stg-00000005", nxt, lambda e: reps_for(e, [1] * 9, "amrap"))
    sq = client.get("/api/workouts/next").json()["exercises"][0]
    assert sq["target_weight_kg"] == 85 and sq["stage_index"] == 0 and len(sq["sets"]) == 5


def test_gzclp_t2_reset_adds_weight_and_t3_amrap_target(client):  # noqa: F811
    t2 = staged_rule(
        stages=[{"sets": 3, "reps": 10}, {"sets": 3, "reps": 8}, {"sets": 3, "reps": 6}],
        increment_kg=2.5, start_pct_1rm=0.65, reset="add", reset_add_kg=7.5,
    )
    p = client.post("/api/programs", json=staged_program("Bench Press (Barbell)", t2)).json()
    client.put(f"/api/training-maxes/{lib_id(client, 'Bench Press (Barbell)')}", json={"weight_kg": 100})
    client.post(f"/api/programs/{p['id']}/enroll")
    nxt = client.get("/api/workouts/next").json()
    assert nxt["exercises"][0]["target_weight_kg"] == 65
    log_staged_sets(client, "wr-t2-00000001", nxt, lambda e: reps_for(e, [10, 10, 10]))
    assert client.get("/api/workouts/next").json()["exercises"][0]["target_weight_kg"] == 67.5
    nxt = client.get("/api/workouts/next").json()
    log_staged_sets(client, "wr-t2-00000002", nxt, lambda e: reps_for(e, [10, 10, 9]))
    assert client.get("/api/workouts/next").json()["exercises"][0]["target_reps"] == "8"
    nxt = client.get("/api/workouts/next").json()
    log_staged_sets(client, "wr-t2-00000003", nxt, lambda e: reps_for(e, [8, 8, 7]))
    assert client.get("/api/workouts/next").json()["exercises"][0]["target_reps"] == "6"
    nxt = client.get("/api/workouts/next").json()
    log_staged_sets(client, "wr-t2-00000004", nxt, lambda e: reps_for(e, [6, 6, 5]))
    nxt = client.get("/api/workouts/next").json()
    assert nxt["exercises"][0]["target_weight_kg"] == 72.5 and nxt["exercises"][0]["target_reps"] == "10"

    t3 = staged_rule(
        stages=[{"sets": 3, "reps": 15, "amrap": True}],
        increment_kg=2.5, start_pct_1rm=None, start_weight_kg=20,
        amrap_target_reps=25, fail_deload_pct=0.1,
    )
    p3 = client.post("/api/programs", json=staged_program("Lat Pulldown", t3)).json()
    client.post(f"/api/programs/{p3['id']}/enroll")
    nxt = client.get("/api/workouts/next").json()
    assert nxt["exercises"][0]["target_weight_kg"] == 20
    # base reps met, last AMRAP only 20 (<25): same weight
    log_staged_sets(client, "wr-t3-00000001", nxt, lambda e: reps_for(e, [15, 15, 20], "working")[:2] + [{"weight_kg": 20, "reps": 20, "set_type": "amrap"}])
    assert client.get("/api/workouts/next").json()["exercises"][0]["target_weight_kg"] == 20
    nxt = client.get("/api/workouts/next").json()
    # last AMRAP reaches 25 -> +2.5 kg
    log_staged_sets(client, "wr-t3-00000002", nxt, lambda e: reps_for(e, [15, 15, 25], "working")[:2] + [{"weight_kg": 20, "reps": 25, "set_type": "amrap"}])
    assert client.get("/api/workouts/next").json()["exercises"][0]["target_weight_kg"] == 22.5
    nxt = client.get("/api/workouts/next").json()
    # fail base volume -> deload 10% (22.5 * 0.9 = 20.25 -> 20)
    log_staged_sets(client, "wr-t3-00000003", nxt, lambda e: [
        {"weight_kg": 22.5, "reps": 15, "set_type": "working"},
        {"weight_kg": 22.5, "reps": 15, "set_type": "working"},
        {"weight_kg": 22.5, "reps": 5, "set_type": "amrap"},
    ])
    assert client.get("/api/workouts/next").json()["exercises"][0]["target_weight_kg"] == 20


def test_repeating_program_wraps_and_never_finishes(client):  # noqa: F811
    body = {
        "name": "Loop",
        "repeat": True,
        "weeks": [{"days": [
            {"title": "A", "prescriptions": [rx("Squat", progression_type="rpe", target_rpe=8)]},
            {"title": "B", "prescriptions": [rx("Squat", progression_type="rpe", target_rpe=8)]},
        ]}],
    }
    p = client.post("/api/programs", json=body).json()
    client.post(f"/api/programs/{p['id']}/enroll")
    nxt = client.get("/api/workouts/next").json()
    log(client, "wr-loop-00000001", nxt)
    nxt = client.get("/api/workouts/next").json()
    assert nxt["day_num"] == 2
    log(client, "wr-loop-00000002", nxt)
    nxt = client.get("/api/workouts/next").json()
    assert nxt["day_num"] == 1
    assert client.get("/api/enrollments/active").json()["active"] == 1
