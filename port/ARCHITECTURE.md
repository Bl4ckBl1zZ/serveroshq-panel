# Port architecture: Laravel/Inertia/Vue -> Next.js

Source of truth for every port agent. Facts about the original live in `port/FACTS.md`;
the parity manifest lives in `port/manifest/`. Parity is computed by `port/scripts/parity.mjs`, never self-reported.

## Layout

- The Next.js app lived in `next/` during the port and is now the repo root: read `next/...` below as the root.
- `next/src/app/` App Router pages (GET page routes only), plus one catch-all route handler.
- `next/src/server/` everything server side, mirroring `app/`:
  - `db/` Kysely instance, `schema.ts` (table types), `migrations/`.
  - `models/` one module per Laravel model: typed row, query helpers, relations, casts (encrypted columns decrypt on read / encrypt on write through `server/laravel/encrypter`).
  - `laravel/` compatibility layer: encrypter (AES-256-CBC + HMAC, Laravel JSON payload, APP_PREVIOUS_KEYS), php serialize/unserialize subset, bcrypt (`$2y$` compatible), signed URLs, `hash_hmac` helpers, `Str` helpers, validation, translator, cache + locks, rate limiter.
  - `http/` router (`routes.ts` registry mirroring `routes/*.php`, same method, URI, name, middleware), middleware, controllers (one module per Laravel controller, same method names).
  - `support/` mirrors `app/Support/*` one directory per domain.
  - `jobs/`, `mail/`, `notifications/`, `mcp/`, `console/` (commands), `schedule.ts`, `events.ts`.
  - `extensions/` the TypeScript plugin seam replacing `App\Support\Extensions`.
- `next/src/ui/` React port of `resources/js`: `components/ui/*` (Radix primitives replacing reka-ui), `components/*`, `pages/*` (one React page per Inertia page, same relative path and name), `lib/` (`inertia` = `@inertiajs/react` + Head, `i18n` = trans/transChoice, `route()`, `wayfinder`), `routes/**` (generated Wayfinder facade).
- `next/worker/` long-running process: queue worker + scheduler (`npm run worker`).
- `next/tests/` Vitest. `tests/Feature/Foo/BarTest.php` -> `next/tests/Feature/Foo/Bar.test.ts`; every Pest test keeps its exact name (`it('...')`/`test('...')` text and describe path).

## Stack

Next.js 16 App Router, React 19, `@inertiajs/react` 3 (the client), TypeScript strict, Tailwind 4 (`resources/css` ported to `next/src/ui/styles`), Radix UI, lucide-react, echarts. Kysely with better-sqlite3 (tests, SQLite installs), pg, mysql2. Vitest. zod only where it helps; validation follows Laravel rules and messages.

## Database

- Same table and column names and types as the Laravel migrations (`port/manifest/schema.sql`, `schema.pgsql.sql`). Kysely schema-builder migrations, dialect-agnostic, run on SQLite, PostgreSQL, MySQL.
- Existing installs: the first Kysely migration is a baseline that is skipped when Laravel's `migrations` table shows the schema already exists. Laravel's `migrations` table is left alone.
- `port/scripts/schema-diff` compares the Kysely-built SQLite schema with `schema.sql`.

## Request model

- One server module graph per process. `next build` would bundle `src/server` into each entry (the
  proxy, the page render, the `/dispatch` route handler), so classes, enum cases and module state
  would exist once per entry. Instead `scripts/build-server.mjs` (esbuild) compiles
  `src/server/runtime.ts` and all it reaches into `next/.server/`, and every Next entry loads it with
  `await server()` (`src/serverRuntime.ts`, cached on `globalThis`). Next code may import only *types*
  from `@/server/*` (ESLint `no-restricted-imports`); `src/server/context.ts` throws if a second copy
  loads (`tests/Unit/Framework/ServerRuntime.test.ts`, `e2e/specs/single-server-copy.spec.ts`).
  `npm run build` builds `.server/` first; `npm run dev` rebuilds it on change and restarts `next dev`.

- Browser page loads: `proxy.ts` runs the full kernel for the navigation (`server/http/pageRender.ts`:
  global middleware, the route's stack, the controller), so the browser gets the kernel's cookies
  (session, `XSRF-TOKEN`, controller cookies), headers and status. A redirect or a non-page answer goes
  back from the proxy as is; an Inertia page (or `errors/Error` with its status, also for URLs no route
  matches) is parked in-process and the App Router catch-all (`app/[[...path]]/page.tsx`) renders it
  via `requirePage()` with **the same props the Inertia page received** and shared props
  (`HandleInertiaRequests`). The proxy and the render must run in one process (`next start`).
- After the first page, the client is the Inertia 3 client (`@inertiajs/react`, same protocol and
  version as the Vue app): links, visits, form posts, partial reloads, deferred props and polling go to
  the same URLs with `X-Inertia`; `proxy.ts` rewrites them to the catch-all route handler
  (`app/dispatch/[[...path]]/route.ts`), which answers JSON page objects, 409 locations, redirects
  (followed by the client), or 422 for JSON requests. History (back/forward) is Inertia's.
- Everything else (POST/PUT/PATCH/DELETE, JSON/API routes, daemon, installer, MCP, OAuth, file
  downloads, streams) also goes through the route handler and the router registry. Same URLs, methods
  and route names as Laravel.
- Forms: Inertia's `useForm` / `<Form>`; validation errors come back through the session as the
  `errors` shared prop (Inertia requests) or as 422 JSON (`Accept: application/json`), like Laravel.
  Validation messages come from `lang/*.json` / Laravel's validation strings.
- `route(name, params)` (`ui/lib/route`) and the generated Wayfinder-shaped `ui/routes/**` replace Wayfinder.
- Sessions: cookie + `sessions` table, or Redis (`SESSION_DRIVER=redis`, Laravel's cache-based handler),
  or files. The payload is Laravel's `json` serialization, so sessions survive the switch.
  CSRF: same-origin check plus the `XSRF-TOKEN` cookie / `X-XSRF-TOKEN` header (or `X-CSRF-TOKEN`
  from the `csrf-token` meta tag).
- UI conventions: `port/PORTING_GUIDE.md` §11.

## Background work

- Queue on the `jobs`/`failed_jobs` tables or Redis (Laravel's key layout and Lua scripts, `laravel/redis.ts` on ioredis) with our own JSON payloads; `dispatch()` in tests goes to a fake that tests can assert on (`Queue.fake()` equivalent). Cache, locks and sessions can live in Redis too, with Laravel's key prefixes, so PHP and Node read each other's keys (`port/oracle/probes/redis_interop.sh`).
- Scheduler in the worker with the same entries/frequencies (`port/manifest/schedule.json`) and overlap locks in `cache_locks`.
- `daemon_jobs` state machine ported as-is.

## Compatibility that must hold (see FACTS.md)

App-key encrypted columns stay readable (incl. PHP-serialized 2FA secrets), bcrypt hashes verify, signed URLs, passkey user handle HMAC and credential JSON, API/MCP token SHA-256 hashes and prefixes, OAuth 2.1 flows, daemon gateway wire contract, multi-host routing, cloud vs self-hosted edition switch.

## Tests

- Vitest, in-memory SQLite per test file, migrations run once per worker and truncated/transactioned per test.
- Helpers mirror Pest/Laravel: factories, `actingAs`, `get/post/...` against the router (and page loaders) returning a response with `assertInertia`-style prop assertions, `assertRedirect`, `assertSessionHasErrors`, `Http.fake` (fetch mock), `Queue.fake`, `Mail.fake`, `Notification.fake`, `Event.fake`, time travel.
- A ported test must assert what the original asserts. No `skip`, `todo` or weakened assertions.

## Conventions (from AGENTS.md, still apply)

Copy plain and short, no em dashes in user-facing text. Collections are tables with toolbar and filter pills. Ask the workspace, not the plan. Import every component. No code naming a paid package or plan.
