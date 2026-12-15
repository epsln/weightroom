from .test_api import client  # noqa: F401  (fixture)

WID = "wr-0b6f2c1e-1111-4a5b-9c3d-000000000001"


def workout(**kw):
    body = {
        "finished_at": "2026-03-02T18:30:00+01:00",
        "title": "Lower A",
        "duration_sec": 3600,
        "exercises": [
            {"name": "Squat (Barbell)", "sets": [
                {"weight_kg": 140, "reps": 3, "rpe": 8},
                {"weight_kg": 140, "reps": 3, "rpe": 8.5},
                {"weight_kg": 120, "reps": 8, "rir": 2, "set_type": "amrap"},
            ]},
            {"name": "Leg Curl", "sets": [{"weight_kg": 40, "reps": 12}]},
        ],
    }
    body.update(kw)
    return body


def test_log_workout_feeds_dashboard(client):  # noqa: F811
    before = client.get("/api/sessions").json()["total"]
    d = client.put(f"/api/workouts/{WID}", json=workout()).json()
    assert d["source"] == "companion" and d["date"] == "2026-03-02"
    assert d["finished_at"] == "2026-03-02 18:30:00" and d["duration_sec"] == 3600
    squat = d["exercises"][0]
    assert squat["lift"] == "squat" and [s["rpe"] for s in squat["sets"]] == [8, 8.5, None]
    assert squat["sets"][2]["set_type"] == "amrap" and squat["sets"][2]["rir"] == 2
    assert client.get("/api/sessions").json()["total"] == before + 1
    assert client.get("/api/prs").json()["squat"]["heaviest"]["weight_kg"] == 140


def test_put_is_idempotent(client):  # noqa: F811
    client.put(f"/api/workouts/{WID}", json=workout())
    total = client.get("/api/sessions").json()["total"]
    d = client.put(f"/api/workouts/{WID}", json=workout(title="Edited")).json()
    assert d["title"] == "Edited" and sum(len(e["sets"]) for e in d["exercises"]) == 4
    assert client.get("/api/sessions").json()["total"] == total


def test_survives_boostcamp_rebuild(client):  # noqa: F811
    from app.normalize import rebuild

    client.put(f"/api/workouts/{WID}", json=workout())
    rebuild(client.app.state.conn)
    assert client.get(f"/api/sessions/{WID}").status_code == 200


def test_validation(client):  # noqa: F811
    assert client.put("/api/workouts/bad-id", json=workout()).status_code == 422
    assert client.put(f"/api/workouts/{WID}", json=workout(exercises=[])).status_code == 422
    warm = workout(exercises=[{"name": "Squat", "sets": [{"weight_kg": 60, "reps": 5, "set_type": "warmup"}]}])
    assert client.put(f"/api/workouts/{WID}", json=warm).status_code == 422
    rpe = workout(exercises=[{"name": "Squat", "sets": [{"weight_kg": 60, "reps": 5, "rpe": 11}]}])
    assert client.put(f"/api/workouts/{WID}", json=rpe).status_code == 422


def test_delete_only_companion(client):  # noqa: F811
    client.put(f"/api/workouts/{WID}", json=workout())
    assert client.delete(f"/api/workouts/{WID}").json() == {"ok": True}
    assert client.delete(f"/api/workouts/{WID}").status_code == 404
    assert client.get(f"/api/sessions/{WID}").status_code == 404


def test_cannot_overwrite_boostcamp_session(client):  # noqa: F811
    conn = client.app.state.conn
    with conn:
        conn.execute(
            """INSERT INTO sessions (id, date, iso_year, iso_week, source)
               VALUES (?, '2026-01-01', 2026, 1, 'boostcamp')""", (WID,))
    assert client.put(f"/api/workouts/{WID}", json=workout()).status_code == 409
    assert client.delete(f"/api/workouts/{WID}").status_code == 404


def test_previous_performance(client):  # noqa: F811
    assert client.get("/api/workouts/previous?exercise=Nope").json() is None
    boostcamp = client.get("/api/workouts/previous?exercise=squat (barbell)").json()
    assert boostcamp["source"] == "boostcamp" and boostcamp["sets"]
    client.put(f"/api/workouts/{WID}", json=workout())
    p = client.get("/api/workouts/previous?exercise=Squat (Barbell)").json()
    assert p["session_id"] == WID and [s["weight_kg"] for s in p["sets"]] == [140, 140, 120]
    # Excluding the workout being edited falls back to the session before it.
    p = client.get(f"/api/workouts/previous?exercise=Squat (Barbell)&exclude={WID}").json()
    assert p["session_id"] == boostcamp["session_id"]
