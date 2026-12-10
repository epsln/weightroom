"""FastAPI routes + static frontend serving."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi import Path as PathParam
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from . import access, exercises, normalize, profile, programs, stats, workouts
from .auth import BoostcampAuthError, TokenManager, verify_credentials
from .boostcamp import run_sync
from .config import LIFTS, Settings
from .crypto import load_cipher
from .db import connect, init_schema
from .scheduler import create_scheduler, reschedule

Day = date


class BodyweightIn(BaseModel):
    date: Day
    kg: float = Field(gt=20, lt=400)


Lift = Literal["squat", "bench", "deadlift"]


class ProfileIn(BaseModel):
    """Partial update: only fields that are sent are changed."""

    name: str | None = Field(None, max_length=60)
    sex: Literal["m", "f", "other"] | None = None
    dots_formula: Literal["m", "f"] | None = None
    units: Literal["kg", "lb"] | None = None
    height_cm: float | None = Field(None, ge=100, le=250)
    birth_year: int | None = Field(None, ge=1900, le=2100)
    training_start: Day | None = None
    sync_interval_hours: int | None = Field(None, ge=1, le=168)
    lift_map: dict[Lift, list[str]] | None = None
    plate_step_kg: float | None = Field(None, gt=0, le=50)
    bodyweight: BodyweightIn | None = None
    complete: bool = False


class CredentialsIn(BaseModel):
    refresh_token: str = Field(min_length=20, max_length=4096)
    api_key: str = Field(min_length=10, max_length=200)


class LoginIn(BaseModel):
    password: str = Field(min_length=1, max_length=1024)
    # Label shown in the token list, e.g. "Pixel 8" or "Dashboard".
    device_name: str = Field("Dashboard", min_length=1, max_length=60)
    # Browsers get an HttpOnly cookie; the mobile app asks for the token in the body only.
    cookie: bool = True


class WorkoutSetIn(BaseModel):
    weight_kg: float = Field(ge=0, le=1000)
    reps: int = Field(ge=1, le=100)
    rpe: float | None = Field(None, ge=1, le=10)
    rir: float | None = Field(None, ge=0, le=10)
    # Warm-ups are not logged.
    set_type: Literal["working", "amrap", "dropset"] = "working"
    notes: str | None = Field(None, max_length=500)
    # Program targets the set was logged against, e.g. "5", "8-12" or "5+".
    target_reps: str | None = Field(None, max_length=20)
    target_weight_kg: float | None = Field(None, ge=0, le=1000)


class WorkoutExerciseIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    sets: list[WorkoutSetIn] = Field(max_length=50)


class WorkoutIn(BaseModel):
    finished_at: datetime
    title: str | None = Field(None, max_length=120)
    program: str | None = Field(None, max_length=120)
    notes: str | None = Field(None, max_length=2000)
    duration_sec: int | None = Field(None, ge=0, le=86400)
    exercises: list[WorkoutExerciseIn] = Field(min_length=1, max_length=50)
    enrollment_id: int | None = None
    program_day_id: int | None = None


class ExerciseIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    lift: Lift | None = None
    equipment: str | None = Field(None, max_length=60)
    notes: str | None = Field(None, max_length=500)


class ExercisePatch(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    lift: Lift | None = None
    equipment: str | None = Field(None, max_length=60)
    notes: str | None = Field(None, max_length=500)


class TrainingMaxIn(BaseModel):
    weight_kg: float | None = Field(None, gt=0, le=1000)
    # Take the current 1RM estimate instead (times `pct`, rounded to the plate step).
    from_estimate: bool = False
    pct: float = Field(1.0, gt=0, le=1.2)


class EnrollIn(BaseModel):
    week: int = Field(1, ge=1)
    day: int = Field(1, ge=1)


WORKOUT_ID = r"^wr-[A-Za-z0-9-]{8,64}$"


logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
# httpx logs full URLs at INFO, which include the Firebase API key as a query param.
logging.getLogger("httpx").setLevel(logging.WARNING)


def create_app(settings: Settings | None = None, enable_scheduler: bool = True) -> FastAPI:
    settings = settings or Settings.from_env()
    conn = connect(settings.database_path)
    init_schema(conn)
    exercises.seed(conn)
    cipher = load_cipher(settings)
    refresh, api_key, _source = profile.credentials(conn, settings, cipher)

    def persist_rotated(new_token: str) -> None:
        # Only DB-stored tokens are persisted; .env is the user's to manage.
        if profile.credentials(conn, settings, cipher)[2] == "db":
            profile.save_refresh_token(conn, cipher, new_token)

    tokens = TokenManager(refresh, api_key, on_rotate=persist_rotated)
    state: dict = {"scheduler": None}

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        if enable_scheduler:
            state["scheduler"] = create_scheduler(
                conn, tokens, settings, lambda: profile.sync_interval(conn, settings)
            )
            state["scheduler"].start()
        try:
            yield
        finally:
            if state["scheduler"]:
                state["scheduler"].shutdown(wait=False)
            conn.close()

    app = FastAPI(title="Weightroom", lifespan=lifespan)
    app.state.conn = conn
    app.state.settings = settings

    def local_today() -> date:
        return (datetime.now(UTC) + timedelta(hours=settings.timezone_offset)).date()

    throttle = access.LoginThrottle()

    @app.middleware("http")
    async def require_auth(request: Request, call_next):
        path = request.url.path
        request.state.token_id = None
        if path == "/api" or path.startswith("/api/"):
            token = access.extract_token(
                request.headers.get("authorization"), request.cookies.get(access.COOKIE_NAME)
            )
            request.state.token_id = access.lookup_token(conn, token) if token else None
            if (
                settings.auth_enabled
                and path not in access.PUBLIC_PATHS
                and request.state.token_id is None
            ):
                return JSONResponse(
                    {"detail": "Authentication required"},
                    status_code=401,
                    headers={"WWW-Authenticate": "Bearer"},
                )
        return await call_next(request)

    # --- auth ---------------------------------------------------------------

    @app.get("/api/health")
    async def get_health():
        return {"ok": True}

    @app.get("/api/auth/status")
    async def get_auth_status(request: Request):
        return {
            "required": settings.auth_enabled,
            "authenticated": (not settings.auth_enabled) or request.state.token_id is not None,
        }

    @app.post("/api/auth/login")
    async def post_login(body: LoginIn, request: Request, response: Response):
        if not settings.auth_enabled:
            raise HTTPException(409, "Authentication is disabled (WEIGHTROOM_PASSWORD is unset)")
        client = request.client.host if request.client else "?"
        if throttle.blocked(client):
            raise HTTPException(429, "Too many failed logins; try again later")
        if not access.check_password(settings.password, body.password):
            throttle.fail(client)
            raise HTTPException(401, "Wrong password")
        throttle.reset(client)
        token_id, token = access.issue_token(conn, body.device_name.strip())
        if body.cookie:
            response.set_cookie(
                access.COOKIE_NAME, token, max_age=access.COOKIE_MAX_AGE, httponly=True,
                samesite="strict", secure=request.url.scheme == "https", path="/api",
            )
            return {"token_id": token_id}
        return {"token_id": token_id, "token": token}

    @app.post("/api/auth/logout")
    async def post_logout(request: Request, response: Response):
        if request.state.token_id is not None:
            access.revoke_token(conn, request.state.token_id)
        response.delete_cookie(access.COOKIE_NAME, path="/api")
        return {"ok": True}

    @app.get("/api/auth/tokens")
    async def get_tokens(request: Request):
        current = request.state.token_id
        return [{**t, "current": t["id"] == current} for t in access.list_tokens(conn)]

    @app.delete("/api/auth/tokens/{token_id}")
    async def delete_token(token_id: int):
        if not access.revoke_token(conn, token_id):
            raise HTTPException(404, "Token not found")
        return access.list_tokens(conn)

    @app.delete("/api/auth/tokens")
    async def delete_all_tokens(response: Response):
        response.delete_cookie(access.COOKIE_NAME, path="/api")
        return {"revoked": access.revoke_all(conn)}

    # Endpoints are `async` on purpose: they run on the event loop thread, which
    # serializes access to the single SQLite connection.

    @app.get("/api/prs")
    async def get_prs():
        return stats.prs(conn, today=local_today())

    @app.get("/api/sessions")
    async def get_sessions(limit: int = Query(50, ge=1, le=500), offset: int = Query(0, ge=0)):
        return stats.list_sessions(conn, limit, offset)

    @app.get("/api/sessions/{session_id}")
    async def get_session(session_id: str):
        detail = stats.session_detail(conn, session_id)
        if detail is None:
            raise HTTPException(404, "Session not found")
        return detail

    # --- companion workouts ------------------------------------------------------

    @app.put("/api/workouts/{workout_id}")
    async def put_workout(body: WorkoutIn, workout_id: str = PathParam(pattern=WORKOUT_ID)):
        try:
            workouts.save(conn, {"id": workout_id, **body.model_dump()})
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        return stats.session_detail(conn, workout_id)

    @app.delete("/api/workouts/{workout_id}")
    async def delete_workout(workout_id: str = PathParam(pattern=WORKOUT_ID)):
        if not workouts.delete(conn, workout_id):
            raise HTTPException(404, "Workout not found")
        return {"ok": True}

    @app.get("/api/workouts/next")
    async def get_next_workout(day_id: int | None = None):
        try:
            return programs.next_workout(conn, day_id)
        except programs.ProgramError as exc:
            raise HTTPException(exc.status, str(exc)) from exc

    @app.get("/api/streak")
    async def get_streak(weeks: int = Query(12, ge=1, le=104)):
        return stats.week_streak(conn, today=local_today(), weeks=weeks)

    @app.get("/api/workouts/previous")
    async def get_previous(exercise: str = Query(min_length=1, max_length=120),
                           exclude: str | None = None):
        return workouts.previous(conn, exercise, exclude)

    @app.get("/api/volume/weekly")
    async def get_weekly(weeks: int = Query(12, ge=1, le=520)):
        return stats.weekly_volume(conn, weeks, today=local_today())

    def check_lift(lift: str) -> None:
        if lift not in LIFTS:
            raise HTTPException(404, f"Unknown lift; expected one of {', '.join(LIFTS)}")

    @app.get("/api/lifts/{lift}/history")
    async def get_lift_history(lift: str):
        check_lift(lift)
        return stats.lift_history(conn, lift)

    @app.get("/api/lifts/{lift}/estimate")
    async def get_lift_estimate(lift: str):
        check_lift(lift)
        return stats.lift_estimate(conn, lift)

    @app.get("/api/lifts/{lift}/actual-maxes")
    async def get_actual_maxes(lift: str):
        check_lift(lift)
        return stats.actual_maxes(conn, lift)

    @app.get("/api/lifts/{lift}/rep-curve")
    async def get_rep_curve(lift: str):
        check_lift(lift)
        return stats.rep_max_curve(conn, lift, today=local_today())

    @app.get("/api/intensity")
    async def get_intensity(weeks: int = Query(12, ge=1, le=520), lift: str | None = None):
        if lift is not None:
            check_lift(lift)
        return stats.intensity_distribution(conn, weeks, lift, today=local_today())

    @app.get("/api/prs/timeline")
    async def get_pr_timeline():
        return stats.pr_timeline(conn, today=local_today())

    @app.get("/api/total")
    async def get_total(sex: Literal["m", "f"] | None = None):
        return stats.total_series(conn, sex or profile.dots_formula(conn))

    @app.get("/api/bodyweight")
    async def get_bodyweight():
        return stats.list_bodyweight(conn)

    @app.post("/api/bodyweight")
    async def post_bodyweight(body: BodyweightIn):
        stats.set_bodyweight(conn, body.date, body.kg)
        return stats.list_bodyweight(conn)

    @app.delete("/api/bodyweight/{day}")
    async def delete_bodyweight(day: date):
        if not stats.delete_bodyweight(conn, day):
            raise HTTPException(404, "No entry for that date")
        return stats.list_bodyweight(conn)

    @app.post("/api/sync")
    async def post_sync():
        return await run_sync(conn, tokens, settings.timezone_offset)

    @app.get("/api/sync/status")
    async def get_sync_status():
        return {
            "last": stats.last_sync(conn),
            "configured": tokens.configured,
            "interval_hours": profile.sync_interval(conn, settings),
        }

    @app.get("/api/profile")
    async def get_profile():
        return profile.public(conn, settings, cipher)

    @app.put("/api/profile")
    async def put_profile(body: ProfileIn):
        fields = body.model_dump(exclude_unset=True, exclude={"bodyweight", "complete"})
        if fields.get("sex") == "other" and "dots_formula" not in fields:
            raise HTTPException(422, "Choose a DOTS formula (m or f) when sex is 'other'")
        old_map = profile.lift_map(conn)
        old_interval = profile.sync_interval(conn, settings)
        profile.update(conn, fields, complete=body.complete)
        if body.bodyweight:
            stats.set_bodyweight(conn, body.bodyweight.date, body.bodyweight.kg)
        if profile.lift_map(conn) != old_map:
            normalize.rebuild(conn)
        new_interval = profile.sync_interval(conn, settings)
        if new_interval != old_interval:
            reschedule(state["scheduler"], new_interval)
        return profile.public(conn, settings, cipher)

    @app.get("/api/exercises")
    async def get_exercises():
        return stats.exercise_names(conn)

    # --- exercise library and training maxes -------------------------------------------

    def exercise_error(exc: exercises.ExerciseError | programs.ProgramError) -> HTTPException:
        return HTTPException(exc.status, str(exc))

    @app.get("/api/exercises/library")
    async def get_library():
        return exercises.list_all(conn)

    @app.post("/api/exercises/library", status_code=201)
    async def post_library(body: ExerciseIn):
        try:
            ex, changed = exercises.create(conn, body.model_dump())
        except exercises.ExerciseError as exc:
            raise exercise_error(exc) from exc
        if changed:
            normalize.rebuild(conn)
        return ex

    @app.put("/api/exercises/library/{exercise_id}")
    async def put_library(exercise_id: int, body: ExercisePatch):
        try:
            _ex, changed = exercises.update(conn, exercise_id, body.model_dump(exclude_unset=True))
        except exercises.ExerciseError as exc:
            raise exercise_error(exc) from exc
        if changed:
            normalize.rebuild(conn)
        return exercises.get(conn, exercise_id)

    @app.delete("/api/exercises/library/{exercise_id}")
    async def delete_library(exercise_id: int):
        try:
            exercises.delete(conn, exercise_id)
        except exercises.ExerciseError as exc:
            raise exercise_error(exc) from exc
        return {"ok": True}

    @app.get("/api/training-maxes")
    async def get_training_maxes():
        return exercises.list_training_maxes(conn)

    @app.put("/api/training-maxes/{exercise_id}")
    async def put_training_max(exercise_id: int, body: TrainingMaxIn):
        try:
            return exercises.set_training_max(
                conn, exercise_id, body.weight_kg, body.from_estimate, body.pct, profile.plate_step(conn)
            )
        except exercises.ExerciseError as exc:
            raise exercise_error(exc) from exc

    @app.delete("/api/training-maxes/{exercise_id}")
    async def delete_training_max(exercise_id: int):
        if not exercises.delete_training_max(conn, exercise_id):
            raise HTTPException(404, "No training max for that exercise")
        return {"ok": True}

    # --- programs ------------------------------------------------------------------------

    def program_or_404(program_id: int) -> dict:
        p = programs.get(conn, program_id)
        if p is None:
            raise HTTPException(404, "Program not found")
        return p

    @app.get("/api/programs")
    async def get_programs():
        return programs.list_programs(conn)

    @app.post("/api/programs", status_code=201)
    async def post_program(body: programs.ProgramIn):
        try:
            return program_or_404(programs.save(conn, body))
        except programs.ProgramError as exc:
            raise exercise_error(exc) from exc

    # Import takes the export format; unknown keys like "format" are ignored.
    @app.post("/api/programs/import", status_code=201)
    async def import_program(body: programs.ProgramIn):
        return await post_program(body)

    @app.get("/api/programs/{program_id}")
    async def get_program(program_id: int):
        return program_or_404(program_id)

    @app.put("/api/programs/{program_id}")
    async def put_program(program_id: int, body: programs.ProgramIn):
        try:
            return program_or_404(programs.save(conn, body, program_id))
        except programs.ProgramError as exc:
            raise exercise_error(exc) from exc

    @app.delete("/api/programs/{program_id}")
    async def delete_program(program_id: int):
        if not programs.delete(conn, program_id):
            raise HTTPException(404, "Program not found")
        return {"ok": True}

    @app.get("/api/programs/{program_id}/export")
    async def export_program(program_id: int):
        out = programs.export(conn, program_id)
        if out is None:
            raise HTTPException(404, "Program not found")
        return out

    @app.post("/api/programs/{program_id}/enroll")
    async def enroll_program(program_id: int, body: EnrollIn | None = None):
        body = body or EnrollIn()
        try:
            return programs.enroll(conn, program_id, body.week, body.day)
        except programs.ProgramError as exc:
            raise exercise_error(exc) from exc

    @app.get("/api/enrollments/active")
    async def get_active_enrollment():
        return programs.active_enrollment(conn)

    @app.put("/api/enrollments/active")
    async def put_active_enrollment(body: EnrollIn):
        try:
            return programs.move_enrollment(conn, body.week, body.day)
        except programs.ProgramError as exc:
            raise exercise_error(exc) from exc

    @app.delete("/api/enrollments/active")
    async def delete_active_enrollment():
        if not programs.unenroll(conn):
            raise HTTPException(404, "No active enrollment")
        return {"ok": True}

    @app.put("/api/boostcamp/credentials")
    async def put_credentials(body: CredentialsIn):
        if settings.has_credentials:
            raise HTTPException(409, "Credentials are set in the environment (.env); edit them there")
        refresh_token, api_key = body.refresh_token.strip(), body.api_key.strip()
        try:
            refresh_token = await verify_credentials(refresh_token, api_key)
        except BoostcampAuthError as exc:
            raise HTTPException(400, f"Boostcamp rejected these credentials: {exc}") from exc
        profile.save_credentials(conn, cipher, refresh_token, api_key)
        tokens.set_credentials(refresh_token, api_key)
        return profile.public(conn, settings, cipher)

    @app.delete("/api/boostcamp/credentials")
    async def delete_credentials():
        if settings.has_credentials:
            raise HTTPException(409, "Credentials are set in the environment (.env); remove them there")
        profile.clear_credentials(conn)
        tokens.set_credentials("", "")
        return profile.public(conn, settings, cipher)

    @app.api_route("/api/{_path:path}", methods=["GET", "POST", "PUT", "DELETE", "PATCH"])
    async def api_not_found(_path: str):
        raise HTTPException(404, "Not found")

    dist = Path(settings.frontend_dist).resolve()
    if (dist / "index.html").is_file():

        @app.get("/{path:path}", include_in_schema=False)
        async def spa(path: str):
            target = (dist / path).resolve()
            if path and target.is_file() and target.is_relative_to(dist):
                return FileResponse(target)
            if path.startswith("assets/"):
                raise HTTPException(404, "Not found")
            return FileResponse(dist / "index.html")

    return app
