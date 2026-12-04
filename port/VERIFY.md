# Verifying the promoted Next.js repo

An end to end check of the repo after the Next.js app became its root, done the way a new
contributor and a self-hosting operator would, without trusting earlier reports. Everything ran
on one Linux machine (Node 24.21.0, npm 11.19.0, Docker 29.1.3, Compose 2.40.3) on 2026-12-04.
Containers, volumes and networks were all named `pfin-*` and bound to 127.0.0.1 only.

Exit codes below are the real ones, taken without pipes. "Before the fix" means the first run.

## What was wrong, and the fixes

| # | Found by | Problem | Fix | Test |
|---|---|---|---|---|
| 1 | self-hosted install | **Every Docker install stopped at the installer's server check**: "The panel can't write to bootstrap/cache". The check still asked for Laravel's `bootstrap/cache`, which the port deleted from the tree; in the image `/app` belongs to root, so the folder can't be made. | `src/server/support/Install/ServerChecks.ts` checks only `storage/...` (`ServerChecks.FOLDERS`); the support bundle no longer lists `bootstrap/cache`. | `tests/Unit/Support/InstallServerChecks.test.ts` |
| 2 | self-hosted CLI | `serveros-panel upgrade` failed on a community edition built on the server (`compose pull` can't pull it), and always wrote itself to `/usr/local/bin`, which an install made with `--local` can't write. | `docker/self-hosted/serveros-panel`: when the pull fails it uses the image already there, like `install.sh` does, except for the official `ghcr.io/serveroshq/*` image, which still stops; it updates itself where it runs from (resolved before the script changes folder). | `tests/Unit/SelfHostedCli.test.ts` (runs the script by a relative path against a fake `docker`; both cases fail on the old script). Note the change: any image outside `ghcr.io/serveroshq/*`, a private registry's too, now goes on with the local copy, with a notice, when the pull fails. |
| 3 | CI mirror (zizmor) | The zizmor job would fail: `self-hosted-image.yml` had a high finding (setup-node caching in a publishing workflow) and a low one (panel-ee added outside the lock). The last Laravel commit passed. | `package-manager-cache: false`; an explained `zizmor: ignore[adhoc-packages]` on the step whose job is to add panel-ee to the lock; the token file is written with `umask 077`. | zizmor 1.32.0 0 findings; actionlint 1.7.12 0 |
| 4 | fresh clone | `npm run setup` (which runs `npm install`) changed `package-lock.json`: npm adds `hasInstallScript` to better-sqlite3. | The lock has the line, so setup leaves the tree clean. | A brand-new copy after all fixes: `npm run setup` 0, every file the same as the repo |
| 5 | fresh clone | `npm run dev`: when `next dev` stopped on its own, `scripts/dev.mjs` exited and left the worker and the server build running. | `quit()` stops them first. | Killed `next dev` in a fresh copy: the worker, builder and dev.mjs all exit |
| 6 | reading `e2e/serve.mjs` | Without a build, the e2e server ran `next build` only, so `next start` had no `.server/` and failed. | It builds the server code first when `.server/runtime.mjs` is missing. | A copy with no `.server` or `.next`: `node e2e/serve.mjs` builds both, `/login` 200 |
| 7 | fresh clone | CONTRIBUTING, README and docker/dev said to open `/register` first; a fresh checkout redirects every page to the web installer (as the PHP app did), and after it sign-up is by invitation. | The docs say to open the panel and enter the code from `npm run artisan -- install:code`, then invite people. | Checked in a browser; "mail goes to `storage/logs/laravel.log`" checked with a password reset |
| 8 | self-hosted installer | The database step's hint said "PHP can't talk to this one yet". | "The panel can't talk to this one yet", in all five languages (`npm run lang:sort`). | `npm run lang:check` 0 |
| 9 | repo e2e | `npm run e2e` rewrote 42 screenshots under `port/screenshots/`, so every run dirtied the port's record. | `shotsDir()` in `e2e/support.ts`: the specs write to `e2e/.results/screenshots/` (which CI keeps on failure), and to `port/screenshots/` only with `ORACLE_URL`, as the sweep already did. The 42 files were put back. | Full e2e run after the change |

## 1. A fresh clone

The copy was what a clone holds: `git ls-files -co --exclude-standard`, files that exist, 4170 of
them, with no `node_modules`, build output, `.env` or SQLite files. Steps from README and
CONTRIBUTING, in that copy:

| Step | Exit |
|---|---|
| `npm run setup` (install, .env, key, migrate, build; 56 s) | 0 |
| `.env` set to `serveros.localhost`, `npm run artisan -- storage:link` | 0 |
| `npm run artisan -- list` (77 lines) | 0 |
| `npm run dev -- -p 3510`, then the web installer in a browser (code from `install:code`, check, address, email skipped, owner, finish), sign out and in | lands on `/acme/welcome` (the browser driver exits 2 only for the two 409s of Inertia's sign-in redirect, which the e2e suite ignores too) |
| `npm run typecheck` | 0 |
| `npm run lint` | 0 |
| `npm run lang:check` | 0 |
| `npm test` (413 files, 18741 tests) | 0 |
| `npm run check:fix`, then every file compared with the clean copy | 0, nothing changed but the lock (fix 4) |
| `npm run gen && npm run gen:ui-routes && npm run gen:solar-icons`, compared | 0, no change |

`next dev` didn't rewrite AGENTS.md. Port 3000 is outside what this run could bind, so the panel
ran on 3510; nothing else differs. `docker/dev` wasn't run: it needs host networking on port 3000.

## 2. Self-hosted

### The image and a first install

`docker build -f docker/self-hosted/Dockerfile` from a clean copy: 0 (1.75 GB). Built twice,
before and after the fixes (`pfin-panel:9.9.9`, `pfin-panel:9.9.10`).

`install.sh --local --dir=<scratch> --image=pfin-panel --version=...` with
`COMPOSE_PROJECT_NAME=pfin-sh`, `HTTP_PORT=127.0.0.1:3580`, `HTTPS_PORT=127.0.0.1:3543` and a
`compose.override.yaml` that bound the gateway to 127.0.0.1:3584, turned telemetry and the update
feed off and pointed `DAEMON_GATEWAY_INTERNAL_URL` at `e2e/upgrade/fake-provider.ts` (a `fakegw`
service that answers commands with 202). `docker compose config` was checked first: every port on
127.0.0.1, every name `pfin-sh*`. A non-local install (root, `/opt`, cron) wasn't run.

With the fixed image (`pfin-sh2`), each exit code 0 unless it says otherwise:

- `install.sh`: 0, prints the setup code; web runs migrations, makes the daemon CA and the
  gateway's certificate, then Next.js behind Caddy; queue, scheduler and gateway start.
- The web installer in Chromium at `https://serveros.localhost:3543`: code, server check (all
  green; before fix 1 it failed on `bootstrap/cache`), database (set by the install, skipped),
  address, email skipped, owner, finish. Lands on `/acme/welcome`. Signing in again works. (The
  driver's exit is 2 for the same two 409s as above, nothing else.)
- Machines › Connect machine shows the join command; the copied command has the full token.
- The daemon's side, per FACTS.md §3: `GET /install.sh` 200 with no placeholders left;
  `POST /api/daemon/enrol` with a P-384 CSR 201, the certificate verifies against the returned
  CA; `POST /api/gateway/hello` with that serial 200 (`mode: managed`); `ingest` with heartbeat
  and an inventory (nginx, postgres) 200. The real gateway answers TLS on 3584 with the panel
  CA's certificate (`openssl s_client` with the daemon's certificate: verify 0).
- The machine shows in Machines. On the first stack its page and readme listed nginx and
  postgres from the inventory; on `pfin-sh2` the services page listed nginx (running) and the
  deployed app.
- Deploy service › Uptime Kuma › Set up: the queue sends `reconfigure` and the `deploy` command to
  the fake gateway (202); `job_update` running then succeeded marks it succeeded and queues the
  follow-up `discover`. The app shows on the machine as "Starting", since no daemon reports it
  running.
- Queue and scheduler logs: workers started, one `queue:restart` after the installer saved, no
  errors; `failed_jobs` 0; `artisan schedule:list` shows the schedule and Redis holds its locks.
  The only warning is `panel:check-updates` failing to reach the dead feed URL set on purpose.
- `serveros-panel` (the copy install.sh wrote into the install folder): `status` 0,
  `setup-code` 0 ("set up already"), `artisan list` 0, `backup` 0, `gateway-certificate` 0,
  `upgrade` 0 (before fix 2: 1, pull denied), `restart` 0, `stop` 0, `start` 0,
  `restore <backup>` 0, `nightly` 0, `updater` 0. `schedule` writes nothing here, since
  `/etc/cron.d` isn't writable. `php artisan list` in the web container runs the Node console;
  `php -v` says the image has no PHP (127).
- After restart, `docker compose down` and up, and the restore: signing in, the machine, the
  deployed service and the gateway hello all still work. (Killing Next.js inside the web
  container by accident also showed the container restarting itself and coming back healthy.)

### From the PHP image

`install.sh --local --version=3.5.0` (the published PHP image, pulled), the PHP installer, an
enrolled machine, `serveros-panel backup` with the PHP-era script: all 0 (the installer driver 2,
for the same two 409s). Then `install.sh` again with `--image=pfin-panel --version=9.9.10`: 0. The
web container migrates (the baseline is marked as run; Laravel's `migrations` table has its 160
rows, all batch 1, afterwards; upgrade-sim below checks it is unchanged), the PHP-era session still opens
Machines, the password signs in, the machine's hello with its PHP-issued certificate is 200 and
the gateway's TLS verifies. `failed_jobs` 0.

### On a plain server

The steps of docs/self-hosting.md, "On a plain server", in a fresh copy: `npm ci && npm run build`
0, `.env` from the example with production settings, `install:code` 0 (it made the `APP_KEY`),
`next start` and the worker as the units run them, then the installer: server check green,
database (SQLite) "Set up the tables" migrates and goes on, address saved, owner, finish, sign in.
Saving settings stops the worker (`queue:restart`), so it needs the unit's `Restart=always`, as
the doc says.

### The upgrade simulation

`port/scripts/upgrade-sim.sh` with a cold oracle: the earlier `port/oracle/.cache/laravel/<sha>`
and composer cache were moved aside (to `port/oracle/.cache/warm-*`), then
`port/oracle/setup.sh` 0 (`git archive` of `LARAVEL_COMMIT`, `composer install` of 199
packages from the network, `npm ci`, Vite build, Laravel 13.43.0). Then
`FAKE_PORT=3522 port/scripts/upgrade-sim.sh` 0: **97/97 checks passed**. No change to the script
was needed; `FAKE_PORT` only moved the fake off a port the self-hosted run held.

## 3. CI, locally

The jobs of `.github/workflows/ci.yml`, step by step, in a clean copy after `npm ci` 0:

| Job | Step | Exit |
|---|---|---|
| actionlint | actionlint 1.7.12 (`go run`, as CI) | 0 |
| zizmor | zizmor 1.32.0 `--offline` | 14 before fix 3, then 0 |
| checks | `cp .env.example .env`, `artisan key:generate` | 0 |
| checks | `npm run typecheck` | 0 |
| checks | `npm run lint` | 0 |
| checks | `npm run lang:check` | 0 |
| checks | `npm test` (415 files, 18745 tests) | 0 |
| checks | `NEXT_SKIP_TYPECHECK=1 npm run build` | 0 |
| e2e | `CI=1 E2E_PORT=3530 npm run e2e` (production build) | 0: 172 passed, 1 skipped |
| databases | no `.env`: `schema-diff.mjs` on SQLite | 0, 0 differences |
| databases | `--pg` on `postgres:17` (`pfin-ci-pg`) `--migrate` | 0, 0 differences |
| databases | `--mysql` on `mysql:8.4` (`pfin-ci-mysql`) `--migrate` | 0, 0 differences |
| databases | `npm run test:redis` on `redis:7 --requirepass` (`pfin-ci-redis`) | 0, 22 tests |

zizmor ran with `--offline`, so its online audits didn't run. actionlint with shellcheck
(`rhysd/actionlint:1.7.7`, as GitHub's runner has shellcheck) exits 1 on one note, SC2153 (info)
for `$TAGS` in `self-hosted-image.yml`; the last Laravel commit has the same note, unchanged by
the port. dependency-review needs GitHub's API and wasn't run. The image workflow and release.yml
weren't run (they push to GHCR). `npx playwright install` wasn't run: Chromium was there.

## 4. Browser tests

The full suite on a production build (`CI=1 npm run e2e`) includes the sweep (`sweep.spec.ts`,
every page of `port/manifest/pages.json`, light and dark, and the write flows): 172 passed. The
one skip is the installer visit, which needs an empty install; it ran on its own against the
plain-server copy on an empty migrated database
(`SWEEP_ONLY='^install$' SWEEP_FRESH_URL=http://localhost:3540`): 0, passed.

## The repo after the fixes

In the worktree itself, after every fix:

| Gate | Exit |
|---|---|
| `npm run typecheck` | 0 |
| `npm run lint` | 0 |
| `npm run lang:check` | 0 |
| `npm test` (415 files, 18745 tests: 4 new) | 0 |
| `npm run build` | 0 |
| `npm run gen`, `gen:ui-routes`, `gen:solar-icons` | 0, no file changed |
| `npm run check:fix` | 0, no file changed |
| `npm run lang:merge` | 0, "No translation file is in conflict", no file changed |
| `node port/scripts/parity.mjs` (2789/2789 Pest cases, 266 files) | 0 |
| `schema-diff.mjs` on SQLite, PostgreSQL 17, MySQL 8.4 | 0, 0 differences each |
| `npm run test:redis` (22 tests, Redis with a password) | 0 |
| `CI=1 E2E_PORT=3530 npm run e2e`, twice (before and after fix 9) | 0: 172 passed, 1 skipped (the installer visit, run on its own above) |

Every file was hashed before the gates and after: once the screenshots the first e2e run
rewrote were put back (fix 9), what changed is only what this check edited, plus
`port/parity.json`, which `parity.mjs` writes. The second e2e run left `port/` alone.

## Not covered

- A real `serverosd`: the daemon's side was simulated over HTTP as FACTS.md describes, and the
  gateway was only checked for its TLS certificate, not a daemon session through it.
- `install.sh` without `--local` (root, `/opt/serveros`, `/etc/cron.d`), and `docker/dev`.
- The PHP-era `serveros-panel upgrade` itself: it pulls, and the new image only existed here, so
  that upgrade went through running `install.sh` again (also a documented way).
- The last change to `serveros-panel` (its own path resolved before it changes folder) was
  checked by its test, not in a rebuilt image.
- GitHub-only jobs: dependency-review, the image build and push, release.yml; zizmor's online
  audits.

## Left behind

All `pfin-*` containers, volumes and networks are removed (the CI databases with `docker rm -fv`),
and so are the pulled `ghcr.io/serveroshq/panel:3.5.0` and the `pfin-panel` images built here.
Docker's build cache from those builds was left, since it can't be told apart from other
builds'. The oracle's earlier caches are in `port/oracle/.cache/warm-laravel-b6a7e2b` and
`warm-composer` (ignored by git, about 1.2 GB); the cold-built tree in `port/oracle/.cache/laravel/`
replaces them, so they can go.
