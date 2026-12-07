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

## Phase 3 – Programs and progressions (done)

Backend:
- `exercises.py`: library seeded at startup and after every `normalize.rebuild()` from history names and the lift mapping; `workouts.save` adds new names. `exercises.lift` mirrors `profile.lift_map` (setting a lift through the library edits the mapping and rebuilds). Exercises with logged sets can't be renamed or deleted; ones used by a program can't be deleted. Training maxes: manual, or `from_estimate` × `pct`, rounded to `profile.plate_step_kg` (default 2.5).
- `progression.py`: pure math. `pct_1rm` = TM × pct; `rpe`/`rir` invert Brzycki on reps + RIR (RIR = 10 − RPE) using the exercise's rolling e1RM (lift estimate for mapped lifts, else that exercise's sets, else the TM); `linear`/`double` look at the previous session's non-drop sets at the working load.
- `programs.py`: `ProgramIn` validation (progression fields, rep ranges), full-replace CRUD, export (`format: weightroom.program/v1`, exercise names) and import (missing exercises are created). Training maxes for `pct_1rm` are checked when **enrolling** (422 listing the exercises), not when saving, so imported programs can be saved first.
- Enrollment: a partial unique index enforces one active enrollment; enrolling ends the previous one. `GET /api/workouts/next` resolves the current day. A workout advances the enrollment only on its **first** upload and only if `program_day_id` is the current day, so retries, edits and stale queued uploads never skip days. The last day finishes the enrollment.
- Sets store `target_reps` (text, e.g. `5`, `8-12`, `5+`) and `target_weight_kg`.

Mobile:
- Home: "Today" card (cached in `nextStore` for offline use, cleared when a program workout is finished), plus Programs and Training maxes buttons.
- `newDraftFromNext()` pre-fills sets; `ExerciseCard` shows a Target column and the progression note; targets are the placeholders (falling back to last session).
- Screens: `programs/index` (list, import pasted JSON), `programs/[id]` (detail, start/stop, share JSON, delete), `programs/edit` (builder, also for editing; "copy week"), `training-maxes` (TMs and plate step).
- **Set-by-set prescriptions** (ramps, pyramids, 5/3/1 waves, top set + back-offs, drop sets): `PrescriptionIn.sets` is a list of `SetIn` (`rep_min`, `rep_max`, `set_type` working/amrap/dropset, `progression_type` pct_1rm/rpe/rir and its target). Stored as JSON in `program_prescriptions.sets_json`; the summary columns (`sets_count`, `rep_min`, `rep_max`, `progression_type`) are derived from it. `programs.set_specs()` turns any prescription into one spec per set; `GET /api/workouts/next` returns `exercises[].sets[]` with per-set `target_weight_kg`/`target_reps`/`set_type` (top-level `target_*` = first set). The TM check on enroll looks at every set.
- Builder (`programs/edit.tsx`): week and day tabs (copy week, duplicate day), exercise picker modal, per-exercise "Straight sets" / "Set by set" toggle, set table (tap the number for AMRAP/drop, tap the load for %/RPE/RIR), "+ Drop set", and presets (`lib/programs.ts` `PRESETS`) applied as % of TM or RPE.
- **Double progression triggers** (`double_trigger`): `all` (every set reaches `rep_max`), `first` (first set at the working load does), `total` (reps over the sets ≥ sets × `rep_max`). The reason shows last session's reps.
- **AMRAP rules** (`amrap_rule: {mode, tiers: [{min_reps, increment_kg}]}`, stored in `amrap_rule_json`; highest tier with `min_reps ≤ reps` wins; negative increments allowed; default nSuns 0/+0, 2/+2.5, 4/+5, 6/+7.5 kg). The **first** AMRAP set counts (nSuns' 1+, not the closing 5+/8+).
  - `tm` (option A): needs an AMRAP set and % of TM loads. Applied in `workouts.save` via `programs.apply_amrap_tms()` only when the upload advanced the enrollment, so retries/edits/stale uploads never change the TM twice.
  - `load` (option B): straight sets, `linear`, last set AMRAP. Next load = last working load + tier (`progression.amrap_load`); `increment_kg` is optional.
  - Straight sets marked AMRAP now make only the **last** set AMRAP in `set_specs()`.
- Builder: double trigger chips, an "AMRAP progression" section (Off / Update TM / Increase load, only valid modes shown) with an editable tier table, nSuns presets (T1 1+, T1 bench 8+, T2) and "5/3/1+ (AMRAP updates TM)".
- Exercise pickers: token search (`lib/search.ts`, "bench barbell" finds "Bench Press (Barbell)"), matches ranked, the program picker caches the library and falls back to `GET /api/exercises` on servers without the library endpoint; "Create new exercise" is listed after the matches.
- Not done yet: on-device testing, showing TM changes after a workout in the app.

## Phase 3b – Tabs, free day order, streak, statistics (done)

Backend:
- **Days in any order (option A):** `programs.advance()` records a day the first time it is logged in an enrollment (`completed_day_ids()` = distinct `sessions.program_day_id` for that enrollment). Logging another day leaves the current ("next") day in place; logging the current day moves it to the next day **not yet done**, and the enrollment finishes when none is left. AMRAP TM rules apply on the first log of a day, whatever the order. Repeats, retries and stale uploads change nothing.
- `GET /api/workouts/next?day_id=` resolves any day of the active program (404 otherwise) and returns `current_week/current_day/completed`. `PUT /api/enrollments/active {week, day}` moves the next day (logged days kept). Enrollments include `completed_day_ids`.
- `GET /api/streak?weeks=` (`stats.week_streak`): consecutive ISO weeks with ≥ 1 session (any source). The current week doesn't break the streak until it ends.

Mobile (`src/app/(tabs)/`, JS tabs from `expo-router`; the stack screens stay at the root):
- **Today** (`index`): streak card (12-week strip, cached in `weightroom.streak`), in-progress workout (resume / abandon), next program day (start, abandon, "Choose another day" → `choose-day` modal), empty workout, upload queue, sign out.
- **History**: paginated sessions (infinite scroll) with a text filter over loaded sessions.
- **Statistics**: everything the dashboard shows — PR cards with rep maxes, e1RM (rolling + heaviest + optional per-set), heaviest sets, rep-max curve, SBD total + DOTS, weekly volume, intensity zones, PR timeline, bodyweight (log/delete). Date range chips (3M–All). Charts are hand-rolled with `react-native-svg` (`components/charts.tsx`; touch to inspect, "Open session").
- **Programs**: list, new, import, link to Training maxes. Program detail: tap a day to start it, make it the next day, or (not enrolled) start the program from it.
- `ActiveWorkoutBar` above the tab bar while a draft exists; "Abandon" everywhere goes through `confirmAbandon()` / `abandonDraft()`.
- `react-native-svg` is a native module: a new development/preview build is needed.

## Phase 4 – Dashboard

- `SessionDrawer.tsx`: show RPE/RIR and set-type badges. `SessionsTable.tsx`: label the source (Boostcamp or app).
- Optional: an RPE trend chart, plus training max and program management screens (building programs is easier on desktop).

## Backlog

- Editing a finished workout in the app (the API already supports it).
- App icon and splash screen (currently Expo defaults).
- Unit tests for `mobile/src/lib` (queue, `toUpload`, formatting).
- Decide whether `preview` builds should allow plain HTTP over ZeroTier.
- Duplicates when the same session is logged in both Boostcamp and the app (for now, log each session in one place only).
- The Phase 2 UI has not been tested on a device beyond sign-in.
