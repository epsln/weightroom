# Companion app – plan and status

A native mobile app (Expo / React Native, in `mobile/`) for creating and following training programs and logging workouts, similar to Boostcamp. It shares the Weightroom backend and SQLite database with the dashboard, so every logged workout feeds the dashboard stats.

This file is the hand-off for agents picking up later phases. Read `README.md` (setup, API table) and `docs/PLAN.md` (Boostcamp data rules) first.

## Decisions

- **Monorepo:** `backend/` (FastAPI + SQLite), `frontend/` (React dashboard), `mobile/` (Expo SDK 58, Expo Router, TypeScript).
- **Native app**, built in the cloud with Expo Build (`mobile/eas.json`), because the owner has no local Android SDK. Use the `development` profile (dev client + `npx expo start --dev-client`, run from `mobile/`) or `preview` (standalone APK). Expo Go is not supported: it skips the config plugins.
- **Runs alongside Boostcamp:** Boostcamp sync keeps working. App workouts are stored with `sessions.source = 'companion'`, and `normalize.rebuild()` only deletes and rebuilds `source = 'boostcamp'` rows.
- **No warm-up sets** are logged. Allowed set types: `working`, `amrap`, `dropset`.
- **Access:** the phone reaches the server over ZeroTier. HTTPS comes from the optional Caddy compose profile (`Caddyfile`, `WEIGHTROOM_TLS=internal` → private CA). Auth is enabled by `WEIGHTROOM_PASSWORD`.
- **Units:** the API always speaks kg. The app converts using the profile's `units`.

## Conventions to keep

- Backend: endpoints are `async` so they share the single SQLite connection on the event loop. Schema changes go in `db.SCHEMA` (new tables) or `db.COLUMN_MIGRATIONS` (new columns); both are applied idempotently at startup. Run `uv run pytest` and `uv run ruff check` in `backend/`.
- Frontend: `npm run lint` and `npm run build` in `frontend/`.
- Mobile: `npm run typecheck` and `npm run lint` in `mobile/`. Install packages with `npx expo install`. Check versioned Expo docs (`https://docs.expo.dev/llms.txt`) before using an Expo API; see `mobile/AGENTS.md`.
- Git: gitflow. Feature branches come from `develop`; open PRs into `develop`.

## Phase 1 – Foundation (done)

- Schema: new tables `exercises`, `training_maxes`, `programs`, `program_days`, `program_prescriptions`, `enrollments` and `api_tokens`. New columns: `sessions.source/enrollment_id/program_day_id/duration_sec/notes` and `sets.rpe/rir/set_type/target_reps/target_weight_kg/notes`.
- `normalize.rebuild()` leaves companion sessions alone and re-applies the lift mapping to them.
- Auth (`backend/app/access.py`): password login issues `wr_…` tokens, stored as SHA-256. The browser gets an HttpOnly cookie; the app uses a Bearer token. Failed logins are throttled. The dashboard has a login screen and **Settings → Devices** for revoking tokens.
- Caddy HTTPS compose profile. `/api/health` is used for the Docker health check.

## Phase 2 – Workout logging (done)

Backend (`backend/app/workouts.py`):
- `PUT /api/workouts/{wr-<uuid>}` creates or replaces a workout. The id is generated on the phone, so retries are idempotent. Writing over a Boostcamp id returns 409.
- `DELETE /api/workouts/{id}` deletes companion workouts only.
- `GET /api/workouts/previous?exercise&exclude` returns the sets from the latest session containing that exercise.
- Session list and detail include `source`, `duration_sec`, `notes`, and per set `rpe`, `rir`, `set_type`, `notes`.

Mobile (`mobile/src`):
- `lib/api.ts`: typed client with timeouts. `ApiError.permanent` separates rejections from network errors.
- `lib/auth.tsx`: server + token kept in `expo-secure-store`. Server addresses without a scheme get `https://`.
- `lib/workout.ts`: draft model (persisted in AsyncStorage) and `toUpload()`. Only checked sets are sent, converted to kg.
- `lib/queue.ts`: offline upload queue, flushed on launch, on foreground and on refresh.
- `lib/timer.ts`: rest timer, with a local notification when the app is backgrounded.
- Screens: `sign-in`, `index` (start/resume, upload queue, recent sessions), `workout` (runner), `exercise-picker`, `session/[id]`.
- `plugins/withUserCertificates.js`: Android trusts user CAs (needed for Caddy's internal CA). Release builds are HTTPS-only; debug builds allow HTTP.

## Phase 3 – Programs and progressions (next)

The tables exist already; nothing uses them yet.

1. **Exercise library:** seed `exercises` from distinct `sets.exercise` values plus `config.LIFT_MAP`, and keep it in sync when workouts are saved. Add CRUD at `/api/exercises/library` (keep the existing `GET /api/exercises` working for the dashboard's lift mapping).
2. **Training maxes:** `GET/PUT /api/training-maxes`. A TM can be set by hand or taken from `stats.lift_estimate()`. Add a configurable rounding step (profile field such as `plate_step_kg`, default 2.5).
3. **Programs CRUD:** `/api/programs` with nested weeks → days → prescriptions. Validate that each `progression_type` has its fields (`rpe` → `target_rpe`, `rir` → `target_rir`, `pct_1rm` → `target_pct_1rm` and a TM, `linear`/`double` → `increment_kg` and a rep range). Add JSON import/export.
4. **Enrollment:** `POST /api/programs/{id}/enroll`, at most one active enrollment. `GET /api/workouts/next` returns the next day with resolved targets:
   - `pct_1rm`: TM × pct, rounded to the plate step.
   - `rpe`/`rir`: suggested load from the e1RM (Brzycki via an RPE table, or reps + RIR), plus the last load used.
   - `linear`: last load + increment if every set hit the target reps, otherwise repeat the load.
   - `double`: increase the load when all sets reach `rep_max`; otherwise keep the load and aim for more reps.
5. **Logging against a program:** extend `WorkoutIn` with optional `enrollment_id`, `program_day_id` and per-set `target_reps`/`target_weight_kg`. On save, advance `current_day`/`current_week`, and finish the enrollment at the end.
6. **Mobile:** a "Today" card on the home screen from `/api/workouts/next`. Starting it pre-fills the draft with targets (placeholders plus a target column). Add a program list, enrollment, and a simple program builder.
7. **Tests:** progression math (pure functions), enrollment advance, validation.

## Phase 4 – Dashboard

- `SessionDrawer.tsx`: show RPE/RIR and set-type badges. `SessionsTable.tsx`: label the source (Boostcamp or app).
- Optional: an RPE trend chart, plus training max and program management screens (building programs is easier on desktop).

## Backlog

- Editing a finished workout in the app (the API already supports it).
- Logging bodyweight from the app (`POST /api/bodyweight` exists).
- App icon and splash screen (currently Expo defaults).
- Unit tests for `mobile/src/lib` (queue, `toUpload`, formatting).
- Decide whether `preview` builds should allow plain HTTP over ZeroTier.
- Duplicates when the same session is logged in both Boostcamp and the app (for now, log each session in one place only).
- The Phase 2 UI has not been tested on a device beyond sign-in.
