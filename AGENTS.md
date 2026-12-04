# AGENTS.md

Read [CONTRIBUTING.md](.github/CONTRIBUTING.md) and [AI_POLICY.md](.github/AI_POLICY.md)
first. A person opens and owns every pull request; keep changes small and
say in the description if AI wrote a large part of it.

## The stack

- Next.js 16 (App Router, Turbopack) and React 19 on Node 22 or later,
  TypeScript throughout. Tailwind 4.
- The server code is in `src/server` (HTTP controllers, models, jobs, the
  console). `scripts/build-server.mjs` bundles it into `.server/`, and the
  Next.js entries load it through `src/serverRuntime.ts`.
- The pages are React (`src/ui/pages`, `src/ui/components`), rendered by
  the catch-all route in `src/app`. The client speaks the Inertia protocol
  (`@inertiajs/react`).
- The worker (`worker/index.ts`) runs the queue and the scheduler.
- Kysely migrations in `src/server/db/migrations`. Vitest for tests,
  Playwright for the browser tests (`e2e/`), ESLint.
- Machines run the ServerOS daemon ([serveroshq/daemon](https://github.com/serveroshq/daemon));
  the panel talks to it through the gateway (`src/server/support/DaemonGatewayClient.ts`).
- The panel ran on Laravel until it was ported. `port/` is the history of
  that port; see [port/README.md](port/README.md). Comments that name a PHP
  file say where the code came from.

## Commands

```sh
npm run setup              # first time: install, .env, key, migrate, build
npm run dev                # the panel and the worker together
npm test                   # Vitest
npm run e2e                # Playwright, on a production build
npm run lint               # ESLint (npm run check:fix to fix what it can)
npm run typecheck          # tsc
npm run artisan -- <cmd>   # the panel's console (migrate, queue:work, ...)
```

CI runs all of them, and the schema check on PostgreSQL and MySQL; run the
ones your change touches before you push.

## Conventions

- **Copy is plain and short.** Apps, sites, databases; no hype. No em dashes
  in anything a user reads.
- **Collections are tables**, with a toolbar and filter pills (see
  `src/ui/pages/workspace/Machines.tsx`), not card grids. Detail pages
  follow the machine page.
- **Ask the workspace, not the plan**: `workspace.hasFeature(...)`,
  `workspace.limitOf(...)`. Paid features live outside this repo and plug
  in through `src/server/packages.ts` and `src/ui/packages.ts` (see
  `docs/extensions.md`); don't add code that names a package or a plan.
- **React hooks** run at the top of a component, before any early
  `return`, in the same order every render. Declare a value before the
  `useMemo`, `useEffect` or callback that reads it.
- **Register every page.** A page missing from `src/ui/pages/index.ts` (or
  its `registry/` file) builds and type-checks, then renders a "not ported"
  placeholder. Check the page in a browser.
- **Server code from the UI**: `src/app` and `src/ui` load server code with
  `await server()` from `@/serverRuntime`, never a value import of
  `@/server/...` (ESLint enforces it; type imports are fine).
- **Tests**: a test for every behaviour you change, in `tests/Feature` or
  `tests/Unit`. Tests use SQLite in memory; migrations must also run on
  PostgreSQL and MySQL (`node port/scripts/schema-diff.mjs --pg ... --mysql ...`).
- **Destructive commands** (`migrate:fresh`, `db:wipe`) only against a
  throwaway database.
- **Translations**: after adding a string to `lang/*.json`, run
  `npm run lang:sort`. If those files conflict in a merge, run
  `npm run lang:merge`; don't resolve them by hand.
- **Generated files**: `npm run gen` writes the route tables
  (`*.generated.ts`) and `npm run gen:ui-routes` writes `src/ui/routes`.
  Don't edit them by hand; run the script and commit what it writes.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
