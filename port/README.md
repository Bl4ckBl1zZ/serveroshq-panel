# port/

The panel ran on Laravel, Inertia and Vue until it was ported to Next.js and React. This folder
is the record of that port: how it was planned, what was checked against the PHP app, and the
tools that did the checking. Nothing here runs in production.

During the port the Next.js app lived in `next/`, beside the Laravel app. It is now the repo
root and the Laravel app is gone from the working tree, so in these notes read `next/...` as
the root, and `app/...`, `resources/js/...` or `tests/...Test.php` as files of the last Laravel
commit.

## What's here

| Path | What it is |
|---|---|
| `ARCHITECTURE.md` | How the port is laid out and why. |
| `PORTING_GUIDE.md` | How one piece moved, PHP on the left, TypeScript on the right. |
| `FACTS.md` | Facts about the Laravel app the port relied on. |
| `FIDELITY.md` | Whether the ported tests test what their Pest originals did. |
| `STUBS.md`, `stubs/` | What isn't ported and why. |
| `SWEEP.md` | The page by page sweep against the PHP app. |
| `UPGRADE.md` | Moving a running PHP install to the Node.js panel. The operator's version is in `docs/self-hosting.md`. |
| `VERIFY.md` | The end to end check of the repo after the port: a fresh clone, the self-hosted image, CI and the browser tests. |
| `manifest/` | What the Laravel app had: routes, models, schema dumps (SQLite, PostgreSQL, MySQL), Pest cases. |
| `parity.json`, `registry-status.json`, `domains.json` | Counts and plans from the port. |
| `oracle/` | The PHP app in Docker, to compare against (below). |
| `scripts/` | The checks and generators. |

## The PHP oracle

The oracle runs the last Laravel version of the panel in Docker, so a behaviour can still be
checked against PHP. That version is the commit in `oracle/LARAVEL_COMMIT`. `oracle/tree.sh`
materializes it with `git archive` into `oracle/.cache/laravel/<sha>` (ignored by git) the first
time it's needed; it needs a clone with that commit in its history.

```sh
port/oracle/setup.sh                                  # build the image and the tree once
port/oracle/run.sh php artisan route:list --json     # any command, in the Laravel tree
port/oracle/run.sh php artisan test --compact        # the Pest suite
```

In the container `/app` is that tree, this repo is mounted at `/app/next` (where the port lived,
so the scripts' `next/...` paths still land here) and `port/` at `/app/port`, so what the dump
scripts write ends up in this repo. The first run installs `vendor/`, writes a `.env` with an
`APP_KEY` and builds `public/build` inside the tree. `ORACLE_NETWORK` joins a Docker network (for
a throwaway database), `ORACLE_ENV` passes more `docker run` arguments and `LARAVEL_COMMIT`
picks another commit.

## The checks

Run from the repo root.

```sh
node port/scripts/parity.mjs                          # every Pest case has a Vitest case by the same name
node port/scripts/schema-diff.mjs                     # migrations build Laravel's schema, on SQLite
node port/scripts/schema-diff.mjs --pg <url> --migrate      # on PostgreSQL 17
node port/scripts/schema-diff.mjs --mysql <url> --migrate   # on MySQL 8.4
port/scripts/upgrade-sim.sh                           # a PHP install upgraded end to end (UPGRADE.md)
```

`parity.mjs` and `schema-diff.mjs` need no PHP. `parity.mjs` runs the Vitest suite and `scripts/registry-status.ts`, matches
the results against `manifest/` and writes `parity.json` (`--no-run` reuses the last run).
`schema-diff.mjs` builds the schema with the migrations and compares it with the dumps in
`manifest/`; CI runs it on all three databases. The tests that read PHP sources (enums, activity actions, service templates, migrations) read the
frozen copies in `tests/fixtures/laravel-source`, written from the tree by
`node port/scripts/freeze-laravel-fixtures.mjs`. `scripts/generate.sh`, `manifest.py` and
`domains.mjs` rebuild the manifest and plans from the tree; `domains.mjs` reports the port's
old planning checks, which no longer hold now that the port is done.
