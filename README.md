# Weightroom

[![CI](https://github.com/epsln/weightroom/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/epsln/weightroom/actions/workflows/ci.yml)

Self-hosted dashboard for gym progress, built from your [Boostcamp](https://www.boostcamp.app) history.

- PRs for squat, bench and deadlift: heaviest set, best e1RM (Brzycki), best set volume, best session volume, and 1/3/5/8/10RM. "Actual max" means the heaviest weight lifted for any number of reps.
- e1RM trend chart, weekly volume split by lift, and session history with a per-session detail view.
- Syncs with Boostcamp at startup and every `SYNC_INTERVAL_HOURS`, or on demand with **Sync now**.

See [`docs/PLAN.md`](docs/PLAN.md) for the data rules (unit conversion, excluded sets, lift mapping).

## 1. First run (onboarding)

On first launch the app walks you through a short setup:

1. **About you:** name (optional), sex (man / woman / other), birth year and height (optional). With **other** you choose which DOTS formula (male or female) to be scored with.
2. **Body:** display units (kg or lb), current bodyweight, and when you started training.
3. **Boostcamp:** paste your refresh token and API key (see below), and pick the sync interval. This step can be skipped.
4. **Lifts:** choose which Boostcamp exercise names count as squat, bench and deadlift.

Everything can be changed later under **Settings**.

### How the pasted token is protected

- Weightroom checks the credentials with Google before saving them. It never sends them back to the browser; the UI only shows the last 4 characters.
- They are stored **encrypted** (Fernet) in SQLite. The key comes from `WEIGHTROOM_SECRET`. When that's unset, a random key is generated in `secret.key` next to the database (mode `0600`). A copy of `weightroom.db` alone does not reveal the token. If the key changes, re-enter the credentials in Settings.
- If Google rotates the refresh token, the new one is saved, again encrypted.
- Credentials in `.env` take priority over stored ones and can't be edited from the UI.
- The onboarding page warns when it's served over plain HTTP from a host other than localhost.

## 2. Get your Boostcamp credentials

Weightroom uses Boostcamp's unofficial web API, which authenticates with Firebase. You need two values:

1. Log in to <https://www.boostcamp.app> (Google sign-in).
2. Open DevTools and go to **Application → IndexedDB → `firebaseLocalStorageDb` → `firebaseLocalStorage`**.
3. Expand the single entry:
   - `value.stsTokenManager.refreshToken` → `BOOSTCAMP_REFRESH_TOKEN`
   - `value.apiKey` → `FIREBASE_API_KEY`
4. Paste both values into the onboarding step or **Settings → Boostcamp**. Alternatively, copy `.env.example` to `.env` and put them there.

```sh
cp .env.example .env
```

`.env` is gitignored. Never commit it. The refresh token is long-lived but can be revoked, for example by "log out everywhere". If a sync fails with `TOKEN_EXPIRED` or `INVALID_REFRESH_TOKEN`, paste a fresh token in Settings (or update `.env` and restart).

| Variable | Default | |
|---|---|---|
| `BOOSTCAMP_REFRESH_TOKEN` | – | optional; overrides credentials entered in the app |
| `FIREBASE_API_KEY` | – | optional; overrides credentials entered in the app |
| `WEIGHTROOM_SECRET` | – | encryption key for stored credentials; auto-generated `secret.key` when unset |
| `TIMEZONE_OFFSET` | `1` | hours, sent to Boostcamp and used to compute "this week" |
| `SYNC_INTERVAL_HOURS` | `6` | default; the interval chosen in Settings wins |
| `DATABASE_PATH` | `/data/weightroom.db` | `./data/weightroom.db` when unset in dev |
| `SYNC_ON_STARTUP` | `1` | set to `0` to skip the startup sync |
| `WEIGHTROOM_PASSWORD` | – | enables API authentication (see below) |
| `WEIGHTROOM_DOMAIN` / `WEIGHTROOM_TLS` / `WEIGHTROOM_BIND` | – | HTTPS profile (see below) |

## 3. Run with Docker

```sh
docker compose up -d --build
```

Open <http://localhost:8000>. The SQLite database lives in the `weightroom-data` volume.

Without `WEIGHTROOM_PASSWORD` the dashboard has **no authentication**: keep it on your LAN.

### Authentication

Set `WEIGHTROOM_PASSWORD` to require a login for every `/api` route (except `/api/health`, `/api/auth/status` and `/api/auth/login`).

- Logging in issues a random token; only its SHA-256 is stored (`api_tokens`).
- The dashboard receives it as an `HttpOnly`, `SameSite=Strict` cookie (`Secure` over HTTPS).
- The mobile app sends `{"password", "device_name", "cookie": false}` to `POST /api/auth/login`, gets `{"token"}` back and uses `Authorization: Bearer <token>`.
- **Settings → Devices** lists tokens and revokes them. Failed logins are throttled (10 per 15 min per client IP).

### HTTPS

The `https` compose profile adds a [Caddy](https://caddyserver.com) reverse proxy (`Caddyfile`):

```sh
# .env
WEIGHTROOM_PASSWORD=<long random value>
WEIGHTROOM_DOMAIN=weightroom.example.com   # or the ZeroTier hostname/IP
WEIGHTROOM_TLS=internal                    # private CA; use an email for Let's Encrypt
WEIGHTROOM_BIND=127.0.0.1                  # keep plain HTTP off the network

docker compose --profile https up -d --build
```

- **Public domain**: point DNS at the server, open ports 80/443, set `WEIGHTROOM_TLS` to your email.
- **ZeroTier only**: keep `WEIGHTROOM_TLS=internal` and install Caddy's root certificate on your phone (`docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt .`).

The mobile app defaults to HTTPS for addresses without a scheme and accepts an explicit `http://` address for a self-hosted server on a trusted network, with a plaintext warning in the app. For remote access or untrusted networks, use the `https` profile above. For a self-hosted server without a public domain, the `internal` CA profile is the documented HTTPS setup; install the copied root certificate on Android as a CA certificate or on iOS as a profile (and enable it under certificate trust settings).

Set `WEIGHTROOM_BIND=127.0.0.1` whenever Caddy is in front: the container trusts `X-Forwarded-*` headers, so port 8000 must not be reachable directly.

Prebuilt images are published to GHCR:

```sh
docker pull ghcr.io/epsln/weightroom:latest   # latest release (also :X.Y.Z, :X.Y)
docker pull ghcr.io/epsln/weightroom:develop  # tip of develop
```

## 4. Mobile app

`mobile/` is an Expo (React Native) app for logging workouts at the gym. It works without a server: history, programs, training maxes, bodyweight and statistics are stored on the phone (SQLite) and computed there.

- **Server (optional)**: under **Settings → Server**, connect with the server's address and `WEIGHTROOM_PASSWORD`. The app stores its token in the device keychain (`expo-secure-store`) and appears under **Settings → Devices** on the dashboard. Connecting copies the server's history, programs, training maxes and bodyweight to the phone; new workouts are then uploaded with `PUT /api/workouts/{id}` and show up in the dashboard like Boostcamp sessions (`source = 'companion'`). Boostcamp syncs never overwrite them. Programs and other changes made on the phone are not sent to the server yet. Server setup can be skipped during onboarding (which enters the app) and dismissed from Settings, including after any connection or import error.
- **Server transport**: addresses without a scheme default to `https://` (so `host` uses port 443, and `host:8000` requires HTTPS on port 8000). Explicit `http://` addresses are accepted for a self-hosted server on a trusted network, such as the default compose deployment at `http://host:8000`; the app shows a plaintext warning because passwords and workout data are not encrypted. For remote access, use the `https` compose profile (Caddy, see [HTTPS](#https)) and, with `WEIGHTROOM_TLS=internal`, install Caddy's root certificate on the phone. Android and iOS builds allow cleartext HTTP for explicit `http://` servers. If an `https://` address reaches a plain HTTP port, the app explains the likely protocol/port mismatch.
- **Workout runner**: add exercises (from your history, or new names), check off sets with weight, reps and RPE or RIR, and mark AMRAP / drop sets (tap the set number; long-press to delete). The last session's sets are shown and used as placeholders. Warm-ups aren't logged.
- **Rest timer** starts when a set is checked off, per-exercise duration, with a local notification when the app is in the background.
- **Programs**: build programs on the phone (weeks → days → exercises with RPE, RIR, % of training max, linear or double progression; or set by set for ramps, pyramids, 5/3/1 waves and drop sets, with one-tap presets), import/share them as JSON, and start one. The home screen then shows **Today** with target weights and reps, which pre-fill the workout. Logging it moves the program to the next day.
- **Offline**: everything works offline, including program progression and AMRAP training-max updates. With a server connected, finished workouts also go to an upload queue that retries on launch and when the app returns to the foreground. Each workout has an id generated on the phone, so retries never create duplicates.

```sh
cd mobile
npm install
npx expo start            # dev server
npx expo run:android      # or run:ios: development build on a device/emulator
npm run typecheck && npm run lint && npm test
```

`npm test` replays cases generated from the backend (`test/gen_parity.py`, `test/gen_scenario.py`) against the phone's port of the progression, program and statistics logic. Regenerate them after changing a backend rule:

```sh
cd backend
PYTHONPATH=. uv run python ../mobile/test/gen_parity.py
PYTHONPATH=. uv run python ../mobile/test/gen_scenario.py
```

Without a local Android SDK, build in the cloud with Expo Build (free Expo account; profiles in `eas.json`):

```sh
npx eas-cli@latest login
npx eas-cli@latest build -p android --profile development   # dev client APK, then: npx expo start --dev-client
npx eas-cli@latest build -p android --profile preview       # standalone APK, no dev server needed
```

Open the build link on the phone to install the APK. Rebuild only when native config changes (`app.json` plugins, new native packages); JS changes reload from `npx expo start`.

### Signed Android release APKs

The **Android APK** Actions workflow can be run manually with a version such as `0.2.0` for device testing. A merged `release/X.Y.Z` or `hotfix/X.Y.Z` PR invokes the same build before publishing the release; its `weightroom-X.Y.Z.apk` is attached to the GitHub release. Android versionCode uses `major × 1000000 + minor × 1000 + patch` (minor and patch must each be below 1000). Do not reuse a version for a different build that users need to install over an existing one.

Create a persistent signing key **once** on a trusted machine, then back up the `.jks`, alias and passwords offline. Losing them prevents in-place updates of APKs signed with this key:

```sh
keytool -genkeypair -v -keystore weightroom-release.jks -alias weightroom -keyalg RSA -keysize 4096 -validity 10000
base64 -w 0 weightroom-release.jks # copy output into GitHub Actions secret; do not commit it
```

Configure the repository Actions secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_STORE_PASSWORD`, `ANDROID_KEY_ALIAS`, and `ANDROID_KEY_PASSWORD`. The build fails if any is missing. Release builds generated locally can use `WEIGHTROOM_KEYSTORE` (absolute file path), `WEIGHTROOM_STORE_PASSWORD`, `WEIGHTROOM_KEY_ALIAS`, and `WEIGHTROOM_KEY_PASSWORD`. A development/preview build signed by Expo or a debug key **cannot** update a release-key-signed APK in place; install the first release-key-signed APK, then test updating with a higher versionCode signed by that same key (`adb install -r weightroom-X.Y.Z.apk`). Check the installed version under **Settings → About**.

Use a development or preview build rather than Expo Go: Expo Go doesn't apply the app's config plugins, so it won't trust Caddy's internal CA on Android. With `WEIGHTROOM_TLS=internal`, install Caddy's root certificate on the phone first, otherwise HTTPS requests fail. Android: install it as a CA certificate (the app's `plugins/withUserCertificates.js` makes it trust user CAs; release builds refuse plain HTTP). iOS: install the profile, then enable it under Settings → General → About → Certificate Trust Settings.

## Branching and releases

The project uses gitflow. CI (`.github/workflows/ci.yml`) runs ruff and pytest on the backend, oxlint and the build on the frontend, and typecheck, lint and an Android bundle export on the mobile app, for every PR into `develop`/`main` and every push to `main`, `develop`, `release/*` and `hotfix/*`.

| Branch | Image tags published |
|---|---|
| `develop` | `develop`, `sha-<short>` |
| `release/X.Y.Z`, `hotfix/X.Y.Z` | `X.Y.Z-rc`, `sha-<short>` |
| PR from `release/X.Y.Z` or `hotfix/X.Y.Z` merged into `main` | tag `vX.Y.Z` is created automatically, and `X.Y.Z`, `X.Y`, `latest` are published with a GitHub release |

To release: branch `release/X.Y.Z` from `develop`, open a PR into `main` and merge it, then merge `main` back into `develop`. Don't tag by hand; release and hotfix branches must be named exactly `X.Y.Z`.

## Development

Requirements: Python 3.12 with [uv](https://docs.astral.sh/uv/), and Node 20+.

```sh
# backend (http://localhost:8000)
cd backend
uv sync
set -a; source ../.env; set +a; export DATABASE_PATH=../data/weightroom.db
uv run uvicorn --factory app.api:create_app --reload

# frontend (http://localhost:5173, proxies /api to :8000)
cd frontend
npm install
npm run dev
```

Useful commands:

```sh
cd backend
uv run pytest                                   # tests
uv run python -m app.cli sync                   # one-off sync using .env
uv run python -m app.cli import history.json    # load a saved /programs/history response
```

## How it works

Each sync calls `POST /api/www/programs/history`, upserts every session's raw JSON into `raw_sessions`, and then rebuilds the Boostcamp rows (`source = 'boostcamp'`) of the `sessions` and `sets` tables from it. Sessions logged with the companion app (`source = 'companion'`) are never touched by a sync. Syncs are idempotent, and changing a normalization rule (for example the lift mapping, editable in Settings; defaults live in `backend/app/config.py`) only needs a re-sync or `normalize.rebuild()`, not a re-fetch.

Schema changes are applied on startup (`db.migrate`): new tables are created and missing columns added, so existing databases upgrade in place.

| Endpoint | |
|---|---|
| `GET /api/prs` | PRs per lift |
| `GET /api/sessions?limit&offset` | session list |
| `GET /api/sessions/{id}` | session detail, sets grouped by exercise |
| `GET /api/volume/weekly?weeks=N` | kg per ISO week, split squat/bench/deadlift/other |
| `GET /api/lifts/{lift}/history` | per-session best e1RM, top set, volume |
| `POST /api/sync` | sync now; returns the `sync_log` row |
| `GET /api/sync/status` | last sync result |
| `GET /api/profile` | profile, preferences, lift mapping and Boostcamp status (never secrets) |
| `PUT /api/profile` | partial update; optional `bodyweight` entry and `complete: true` to finish onboarding |
| `GET /api/exercises` | distinct exercise names in history, for the lift mapping |
| `PUT /api/boostcamp/credentials` | verify and store `{refresh_token, api_key}` encrypted |
| `DELETE /api/boostcamp/credentials` | forget stored credentials |
| `GET /api/health` | liveness probe (public) |
| `GET /api/auth/status` | `{required, authenticated}` (public) |
| `POST /api/auth/login` | `{password, device_name?, cookie?}` → token (cookie or body) |
| `POST /api/auth/logout` | revoke the current token |
| `GET /api/auth/tokens` | signed-in devices |
| `DELETE /api/auth/tokens[/{id}]` | revoke one or all tokens |
| `PUT /api/workouts/{wr-id}` | create or replace a workout logged in the mobile app (idempotent) |
| `DELETE /api/workouts/{wr-id}` | delete a mobile-app workout (Boostcamp sessions can't be deleted) |
| `GET /api/workouts/previous?exercise&exclude` | sets from the latest session containing an exercise |
| `GET /api/workouts/next?day_id=` | current program day (or any day of the active program) with resolved targets, or `null` |
| `GET /api/streak?weeks=12` | consecutive weeks with at least one workout, best streak, recent weeks |
| `GET/POST /api/exercises/library`, `PUT/DELETE /api/exercises/library/{id}` | exercise library |
| `GET /api/training-maxes`, `PUT/DELETE /api/training-maxes/{exercise_id}` | training maxes (`{weight_kg}` or `{from_estimate, pct}`) |
| `GET/POST /api/programs`, `GET/PUT/DELETE /api/programs/{id}` | programs: weeks → days → prescriptions |
| `GET /api/programs/{id}/export`, `POST /api/programs/import` | portable program JSON |
| `POST /api/programs/{id}/enroll`, `GET/PUT/DELETE /api/enrollments/active` | start / inspect / move the next day of / stop the (single) active program; includes `completed_day_ids` |
