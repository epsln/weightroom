import sqlite3

import pytest
from fastapi.testclient import TestClient

from app import access
from app.api import create_app
from app.boostcamp import import_history
from app.db import connect, init_schema
from app.normalize import rebuild

from .test_api import make_settings

PASSWORD = "correct horse battery staple"


@pytest.fixture
def secured(tmp_path, history):
    app = create_app(make_settings(tmp_path, password=PASSWORD), enable_scheduler=False)
    import_history(app.state.conn, history)
    with TestClient(app) as c:
        yield c


def test_auth_disabled_by_default(tmp_path):
    with TestClient(create_app(make_settings(tmp_path), enable_scheduler=False)) as c:
        assert c.get("/api/auth/status").json() == {"required": False, "authenticated": True}
        assert c.get("/api/prs").status_code == 200
        assert c.post("/api/auth/login", json={"password": "x"}).status_code == 409


def test_requires_token(secured):
    assert secured.get("/api/prs").status_code == 401
    assert secured.get("/api/nope").status_code == 401  # no endpoint probing either
    assert secured.get("/api/health").json() == {"ok": True}
    assert secured.get("/api/auth/status").json() == {"required": True, "authenticated": False}
    assert secured.post("/api/auth/login", json={"password": "wrong"}).status_code == 401


def test_bearer_token_for_mobile(secured):
    r = secured.post("/api/auth/login", json={"password": PASSWORD, "device_name": "Phone", "cookie": False})
    token = r.json()["token"]
    assert token.startswith("wr_") and access.COOKIE_NAME not in r.cookies
    h = {"Authorization": f"Bearer {token}"}
    assert secured.get("/api/prs", headers=h).status_code == 200
    assert secured.get("/api/prs", headers={"Authorization": "Bearer wr_bogus"}).status_code == 401
    # Only the hash is stored.
    stored = [r[0] for r in secured.app.state.conn.execute("SELECT token_hash FROM api_tokens")]
    assert stored == [access.hash_token(token)]
    tokens = secured.get("/api/auth/tokens", headers=h).json()
    assert [(t["name"], t["current"]) for t in tokens] == [("Phone", True)]
    assert secured.post("/api/auth/logout", headers=h).status_code == 200
    assert secured.get("/api/prs", headers=h).status_code == 401


def test_cookie_for_browser(secured):
    r = secured.post("/api/auth/login", json={"password": PASSWORD})
    assert "token" not in r.json()
    assert "httponly" in r.headers["set-cookie"].lower()
    assert "samesite=strict" in r.headers["set-cookie"].lower()
    assert secured.get("/api/prs").status_code == 200  # TestClient keeps the cookie
    assert secured.get("/api/auth/status").json()["authenticated"] is True


def test_revoke_tokens(secured):
    a = secured.post("/api/auth/login", json={"password": PASSWORD, "cookie": False}).json()
    b = secured.post("/api/auth/login", json={"password": PASSWORD, "cookie": False}).json()
    ha = {"Authorization": f"Bearer {a['token']}"}
    hb = {"Authorization": f"Bearer {b['token']}"}
    assert secured.delete(f"/api/auth/tokens/{b['token_id']}", headers=ha).status_code == 200
    assert secured.get("/api/prs", headers=hb).status_code == 401
    assert secured.delete("/api/auth/tokens/999", headers=ha).status_code == 404
    assert secured.delete("/api/auth/tokens", headers=ha).json() == {"revoked": 1}
    assert secured.get("/api/prs", headers=ha).status_code == 401


def test_login_throttled(secured):
    for _ in range(access.MAX_FAILURES):
        assert secured.post("/api/auth/login", json={"password": "nope"}).status_code == 401
    assert secured.post("/api/auth/login", json={"password": PASSWORD}).status_code == 429


def test_throttle_window_expires():
    now = [0.0]
    t = access.LoginThrottle(clock=lambda: now[0])
    for _ in range(access.MAX_FAILURES):
        t.fail("ip")
    assert t.blocked("ip")
    now[0] = access.WINDOW_SEC + 1
    assert not t.blocked("ip")


# --- schema migration / companion coexistence ------------------------------------

OLD_SCHEMA = """
CREATE TABLE sessions (id TEXT PRIMARY KEY, finished_at TEXT, date TEXT NOT NULL,
    iso_year INT NOT NULL, iso_week INT NOT NULL, program TEXT, title TEXT);
CREATE TABLE sets (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id)
    ON DELETE CASCADE, exercise_idx INT NOT NULL, exercise TEXT NOT NULL, lift TEXT NULL,
    set_idx INT NOT NULL, weight_kg REAL NOT NULL, reps INT NOT NULL, volume_kg REAL NOT NULL,
    e1rm_kg REAL NULL);
INSERT INTO sessions VALUES ('old', '2025-01-01', '2025-01-01', 2025, 1, 'P', 'T');
INSERT INTO sets VALUES (1, 'old', 0, 'Squat', 'squat', 0, 100, 5, 500, 112.5);
"""


def test_migrates_existing_database(tmp_path):
    path = str(tmp_path / "old.db")
    raw = sqlite3.connect(path)
    raw.executescript(OLD_SCHEMA)
    raw.close()
    c = connect(path)
    init_schema(c)
    init_schema(c)  # idempotent
    assert c.execute("SELECT source FROM sessions").fetchone()[0] == "boostcamp"
    row = c.execute("SELECT set_type, rpe, rir FROM sets").fetchone()
    assert tuple(row) == ("working", None, None)
    for table in ("programs", "program_days", "program_prescriptions", "enrollments",
                  "exercises", "training_maxes", "api_tokens"):
        assert c.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0
    c.close()


def test_rebuild_keeps_companion_sessions(conn):
    boostcamp_count = conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0]
    with conn:
        conn.execute(
            """INSERT INTO sessions (id, finished_at, date, iso_year, iso_week, title, source)
               VALUES ('wr-1', '2026-02-01 10:00:00', '2026-02-01', 2026, 5, 'Day 1', 'companion')"""
        )
        conn.execute(
            """INSERT INTO sets (session_id, exercise_idx, exercise, lift, set_idx, weight_kg,
                                 reps, volume_kg, e1rm_kg, rpe, set_type)
               VALUES ('wr-1', 0, 'Squat (Barbell)', NULL, 0, 140, 3, 420, 148.24, 8.5, 'working')"""
        )
    assert rebuild(conn) == boostcamp_count
    assert conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == boostcamp_count + 1
    row = conn.execute("SELECT lift, rpe FROM sets WHERE session_id = 'wr-1'").fetchone()
    assert tuple(row) == ("squat", 8.5)  # lift mapping applied to companion sets too
