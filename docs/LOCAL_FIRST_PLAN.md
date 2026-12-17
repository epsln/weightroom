# Mobile app – local-first with optional sync

Goal: the Expo app (`mobile/`) works fully without a server. History, programs, training maxes, statistics and progression live on the phone. When a Weightroom server is configured and reachable, the phone syncs both ways so the web dashboard stays up to date.

Scope: the native mobile app only. The web dashboard keeps using the backend.

Read `docs/COMPANION_PLAN.md` first (current architecture and conventions).

## Current state (what ties the app to the server)

- `lib/auth.tsx` and `app/_layout.tsx`: every screen is behind sign-in.
- AsyncStorage (`lib/store.ts`) only keeps the workout draft, the upload queue (`lib/queue.ts`) and a few caches (`nextStore`, streak, exercise lists).
- History, session detail, programs, training maxes and statistics are fetched from the API on every view.
- Program advancement (`programs.advance`) and AMRAP training-max updates (`programs.apply_amrap_tms`) only happen when the server receives a workout. Logging several program days offline does not move the program.
- Programs, days, prescriptions, exercises and enrollments use server-generated integer ids, so they can't be created offline.

## Decisions

- **Storage:** `expo-sqlite` (Expo SDK 58), one local database with versioned migrations (`PRAGMA user_version`), foreign keys on, WAL. Needs a new development/preview build.
- **Identity:** every synced record gets a stable `uuid` generated where it is created (phone or server). Existing server integer ids stay as a mapping column. Workout ids keep the `wr-<uuid>` format.
- **Units:** kg everywhere in storage, as on the server.
- **Source of truth on the phone** is the local database. The network never blocks a save.
- **Server is optional:** onboarding is local; connecting a server is a setting.

## Phase 1 – Local database and data layer

- Add `expo-sqlite` (`npx expo install expo-sqlite`).
- `lib/db/schema.ts`: tables mirroring the backend (`sessions`, `sets`, `exercises`, `training_maxes`, `programs`, `program_days`, `program_prescriptions`, `enrollments`, `bodyweight`, `profile`), plus `outbox` (pending sync operations), `sync_state` (server identity, cursor, last sync) and `tombstones`. Indexes for history and statistics queries.
- `lib/db/migrate.ts`: versioned migrations.
- `lib/repo/*`: repository functions used by screens (sessions, programs, exercises, training maxes, bodyweight, profile). Writes commit locally and append an outbox row **in the same transaction**, then notify subscribers.
- Split domain types out of `lib/api.ts` into `lib/types.ts`; `api.ts` stays the HTTP client only.
- Finishing a workout awaits the database commit before clearing the draft (the current AsyncStorage store writes fire-and-forget).
- Serialize writes (one queue) so workout completion and sync never interleave.

## Phase 2 – Domain logic on the phone

Port to TypeScript (`lib/domain/`), with tests checking parity against the backend on shared fixtures:

- `progression.py` → targets for % of TM, RPE/RIR, linear, double (all triggers), AMRAP load and tiers, `round_step`.
- `programs.py` → validation (`ProgramIn` rules), `set_specs`, enrollment, free day order, `advance`, `apply_amrap_tms`, `next_workout`/`resolve`, export/import (`weightroom.program/v1`).
- `workouts.py` → save, `previous`.
- `estimate.py`, `stats.py`, `normalize.brzycki`, lift mapping → PRs, rolling e1RM, rep-max curve, weekly volume, intensity zones, PR timeline, totals + DOTS, streak.
- Watch out: Python `round()` is banker's rounding, ISO weeks, local dates vs UTC.

Result: logging several program days offline advances the program and the next targets are correct immediately.

## Phase 3 – Screens on local data

- Replace `useApi()` calls in every screen with repositories: Today, History, Statistics, Programs (list, detail, builder, presets, pick exercise), Training maxes, session detail, exercise pickers, choose-day, workout runner.
- Remove the ad-hoc caches (`nextStore`, streak store, exercise/library stores) — local queries replace them.
- Deleting a workout works for local workouts; imported Boostcamp sessions stay read-only.

## Phase 4 – Optional server

- Root layout: no sign-in guard. First launch shows a short local onboarding (units, plate step, optional name).
- **Settings → Server:** connect (address + password, reuses `login()`), disconnect, last sync, pending changes, status (offline / sign-in needed / conflict), "Sync now".
- Disconnecting or a revoked token keeps all local data.
- Sync state is bound to the server's identity (an id returned by the server); switching servers never pushes pending operations meant for another server without asking.

## Phase 5 – Two-way sync

Backend (`backend/app/sync.py`, new endpoints, behind auth):

- `GET /api/mobile-sync/bootstrap` – consistent, paginated snapshot (sessions with sets, exercises, programs, enrollments, training maxes, bodyweight, non-secret profile) + a cursor.
- `POST /api/mobile-sync/push` – list of operations `{op_id, entity, uuid, base_revision, payload}`. Applied transactionally; `op_id`s are recorded so retries are no-ops; returns per-op result and new revisions.
- `GET /api/mobile-sync/pull?cursor=` – changes since the cursor, including deletions.
- Schema: `uuid` and `revision` columns on synced tables, a `change_log` (monotonic sequence) written by every write path — existing API routes, mobile uploads **and** Boostcamp `normalize.rebuild()` — and `sync_ops` for applied op ids.

Rules:

- **Workout + progression is one logical op.** The phone sends the workout with the enrollment/TM effects it applied locally. The server applies the workout and its effects once (keyed by the op id); the phone then reconciles with the server state from pull and replays only its still-pending ops. AMRAP TM increments are never applied twice.
- Independent edits merge automatically (last-writer-wins per record using revisions).
- Concurrent edits of the same program or setting: keep both (the phone's copy is saved as "<name> (phone copy)") and show a notice.
- Two active enrollments (one per side): the most recently started wins; the other is ended, its logged days kept.
- Workouts are never lost: if the server rejects the program link, the workout is kept without it.
- Retries on launch, foreground, connectivity restored and pull-to-refresh, with backoff. Pending ops survive app kills.
- Keep `PUT /api/workouts/{id}` working for older app builds.

## Phase 6 – Migration and backup

- On first launch of the new version: import the AsyncStorage draft and upload queue into the database (keeping workout ids so retries stay duplicate-free); queued workouts appear in local history. Remove the legacy keys only after the import commits.
- If a server session exists in SecureStore, keep it as the configured server and run the bootstrap import.
- Settings → **Export / import all data** (JSON file) for backups and moving to a new phone.

## Testing

- Unit tests for `lib/domain` (parity fixtures with the backend), repositories and migrations.
- Sync: retry after the server committed but the response was lost; offline create/edit/delete then sync; concurrent program edits; competing enrollments; server switch; AMRAP effects applied exactly once.
- Backend: pytest for the sync endpoints and change log; `ruff`.
- Mobile: `npm run typecheck`, `npm run lint`, CI Android bundle export; on-device test with a new preview build.

**Acceptance:** install the APK, never connect a server, create a program, log several workouts in airplane mode, restart, check history and statistics. Then connect a server: both sides converge with no duplicates and no repeated progression changes.

## Order of work

Status:
- Done (phases 1-3, 4 and 6 partly): local schema and serialized writes; domain logic and repositories (`lib/repo/*`: profile, exercises and training maxes, programs and enrollment, workouts, statistics) with backend parity tests (`npm test`; fixtures from `test/gen_parity.py` and `test/gen_scenario.py`); every screen reads and writes the local database through `lib/local.ts` (`useQuery`, `mutate`, `useProfile`); local onboarding (`welcome`), `settings`, optional `server` screen; `lib/serverImport.ts` copies a server's data to the phone through the existing API; the legacy upload queue is imported once into local history (`lib/migrateLegacy.ts`).
- Interim: with a server connected, finished workouts are still uploaded with `PUT /api/workouts/{id}`, without their program link. Local deletes, programs, training maxes and bodyweight are only recorded in the outbox.
- Next: phase 5 (sync endpoints and push/pull of the outbox), data export/import, on-device testing with a new build.

1. Phase 1 + 2 (no visible change yet, tests).
2. Phase 3 + 4 + 6 migration (app works standalone; sync limited to today's workout upload).
3. Phase 5 (full sync), then backup export/import.
