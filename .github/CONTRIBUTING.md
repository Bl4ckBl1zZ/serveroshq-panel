# Contributing to the ServerOS panel

Thanks for wanting to help. This page explains how changes get into the panel, so your time isn't wasted.

## Before you write code

- **Small fixes** (typos, docs, an obvious bug with a clear fix): just open a pull request.
- **Anything bigger** (a new feature, a change in behaviour, a refactor, a new dependency): open an [issue](https://github.com/serveroshq/panel/issues/new/choose) or a [discussion](https://github.com/serveroshq/panel/discussions) first and wait for a maintainer to agree on the approach. Pull requests for big changes nobody agreed to are likely to be closed.
- **Security problems**: never in public. Follow [SECURITY.md](SECURITY.md).

Some features belong in our paid editions, which aren't in this repo (see [LICENSING.md](LICENSING.md)). If we think that's where an idea fits, we'll say so in the issue.

## The CLA

The first time you open a pull request, a bot asks you to sign our [Contributor License Agreement](CLA.md) by posting a comment. You only do this once. You keep the copyright in your work; the CLA lets us ship it in the open source panel and in our paid editions. We can't merge a pull request until everyone who made commits in it has signed.

## Pull requests

- One change per pull request. Keep it focused and small, ideally under 500 changed lines.
- No more than 3 open pull requests at a time, please.
- Fill in the template: what changed, why, and how you tested it.
- Add or update tests for what you change.
- Don't mix in unrelated formatting or renames.
- Keep CI green. A maintainer has to start CI on your pull request, so it can take a little while to run. Once a maintainer has given you a role on the repository, it starts by itself.
- Write plain, short user-facing copy. No em dashes in the UI.

## How review works

- Only maintainers merge. New pushes reset an approval.
- **Trusted contributors** are people whose work we know well, listed in [TRUSTED](TRUSTED). A pull request from one of them, or approved by one of them, is labelled `ready to merge` once CI and the CLA pass, and a maintainer merges it without reading it line by line. Nobody approves their own pull request.
- **Some paths always wait for a maintainer**, whoever wrote or approved the change: anything that runs on machines, decides who may do what, or changes the repository itself. They're listed in [MAINTAINER_PATHS](MAINTAINER_PATHS), and those pull requests are labelled `needs a maintainer`.
- Everyone else's pull request needs an approval from a maintainer or a trusted contributor.
- Conversations have to be resolved before merge.
- We squash-merge, so your pull request becomes one commit on `main`. The pull request title becomes the commit title, so make it say what the change does.
- We may ask for changes, push small fixes to your branch, or close a pull request that doesn't fit. We'll always say why.

## Using AI tools

You can, but you're responsible for every line you submit. Read [AI_POLICY.md](AI_POLICY.md) before you do.

## Setting up the panel locally

The panel is a Next.js app in TypeScript: React pages in `src/ui`, the server (routes, models, jobs, the console) in `src/server`, the queue and the scheduler in `worker/`. You need Node 22 or later and npm.

```sh
git clone https://github.com/serveroshq/panel.git && cd panel
npm ci
cp .env.example .env
npm run artisan -- key:generate
```

Point the panel at `serveros.localhost` (browsers send every `*.localhost` name to your computer). In `.env`:

```dotenv
APP_URL=http://serveros.localhost:3000
APP_DOMAIN=serveros.localhost
SESSION_DOMAIN=.serveros.localhost
```

The database is SQLite by default (`database/database.sqlite`). For PostgreSQL, set `DB_CONNECTION=pgsql` and `DB_HOST`, `DB_PORT`, `DB_DATABASE`, `DB_USERNAME` and `DB_PASSWORD`. Then:

```sh
npm run artisan -- migrate
npm run artisan -- storage:link
npm run dev
```

`npm run dev` runs the panel on port 3000 and the worker (the queue and the scheduler) together, and restarts both when the server code changes. Open http://serveros.localhost:3000: a fresh checkout starts the web installer, which asks for the code `npm run artisan -- install:code` prints, then makes your account and first workspace. After that, sign-up is by invitation (Settings › Members). Mail goes to `storage/logs/laravel.log`, so look there for invitation and verification links.

`npm run setup` does the install, `.env`, key, migrations and a build in one go, if you'd rather. A fresh checkout is the self-hosted edition (`SERVEROS_EDITION=self-hosted`): every workspace is active, with no plan or trial. It's also the community edition, with no paid code, so Settings › License says how to switch to the official image instead of asking for a key.

`npm run artisan -- list` shows the console commands (the same names the panel's commands always had).

On Linux, `docker/dev/README.md` runs all of this in Docker instead.

## Tests and checks

CI runs all of these on every pull request. Run the ones your change touches before you push.

```sh
npm test                       # Vitest, on SQLite in memory
npm run typecheck              # tsc
npm run lint                   # ESLint (npm run check:fix fixes what it can)
npm run lang:check             # the translation files are in order
npm run build                  # the server code and the Next.js build
npm run e2e                    # Playwright, against a production build (npx playwright install chromium first)
```

Migrations have to run on SQLite, PostgreSQL and MySQL; CI checks the schema they build on all three (`node port/scripts/schema-diff.mjs`). Tests never touch your own database: they run on SQLite in memory.

## Translations

The panel speaks English, Spanish, German, Hindi, Korean and Simplified Chinese. Every other language lives in `lang/{code}.json`, keyed by the English text, and [lang/README.md](../lang/README.md) says how to add a string. Run `npm run lang:sort` after adding one, and `npm run lang:merge` if those files conflict when you merge `main`. Fixes to the translations are welcome as small pull requests.

## The daemon

The daemon that runs on each server is [serveroshq/daemon](https://github.com/serveroshq/daemon), in Rust. The same rules apply there: small fixes as pull requests, an issue first for anything bigger.

## Code of Conduct

Everyone taking part agrees to our [Code of Conduct](CODE_OF_CONDUCT.md).
