# What is not ported

The single list of gaps in the Next.js app (`next/` during the port, the repo root now). **Open runtime gaps: none.** Everything the Laravel app
uses at runtime (its code in `app/`, its `config/`, `routes/`, and the self-hosted Docker
image with PostgreSQL 16 and Redis) is ported. What is left out below is either not reachable
from this app (with the grep that shows it) or a known difference that doesn't change what a
user or an operator sees.

Detail files: `port/stubs/{background,compat,daemon,db,http,models,validation}.md`, the
module-state audit `port/stubs/singletons.md`, and the domain owners' notes
`port/stubs/domains.md` (history, checks against PHP, tests). Live counts:
`node port/scripts/parity.mjs`.

## Counts (port/parity.json)

| | ported | not ported | how a gap shows |
|---|---|---|---|
| Routes (701: the manifest's 710 less Livewire's 9, see stubs/domains.md, Platform) | 701 | 0 | |
| Inertia pages (66) | 66 React pages | 0 | |
| Models (94) | 94 | 0 | |
| Middleware (53 used) | 53 | 0 | |
| Jobs (18) | 18 | 0 | |
| Commands (47 app) | 47 | 0 | |
| Schedule (32 cloud / 36 self-hosted) | 32 / 36 | 0 / 0 | |
| MCP tools (157) | 157 | 0 | |
| App listener classes (3) | 3 (RecordAccountEvents, SignOutOtherSessions, PointDomainsAtCloudflare) | 0 | |
| Mailables (3) / notifications (9) | all | 0 | |
| Pest cases (2789) | 2789 (266 files complete) | 0 | missing or `test.todo` |

## Closed in the last pass (code and tests)

- **One server module graph**: `src/server` is built once into `next/.server/` and loaded by
  every Next entry (`src/serverRuntime.ts`); a second copy throws. Audit: `stubs/singletons.md`.
- **Redis** (ioredis, `laravel/redis.ts`): cache store and locks, queue (Laravel's keys and Lua
  scripts: `queues:<name>`, `:delayed`, `:reserved`, `:notify`), `SESSION_DRIVER=redis`.
  Honours `REDIS_URL`, `REDIS_HOST/PORT/USERNAME/PASSWORD/DB`, `REDIS_CACHE_DB`,
  `REDIS_PREFIX`, `REDIS_CLIENT` (phpredis or predis), `REDIS_MAX_RETRIES` and the backoff
  settings, `CACHE_STORE`, `QUEUE_CONNECTION`, `SESSION_DRIVER`, `SESSION_CONNECTION`.
  Keys are Laravel's (`REDIS_PREFIX` + cache prefix + key, cache on db 1, locks and queues on
  db 0), so PHP and Node read each other's cache values, locks and queued jobs
  (`port/oracle/probes/redis_interop.sh`, output in `port/oracle/probes/out/`). Tests: one
  contract run on a fake (`tests/Unit/Laravel/RedisFake.test.ts`) and on a real server
  (`npm run test:redis` with `REDIS_TEST_URL`).
- **Queue**: `queue:restart` (the worker stops after its job and the supervisor starts it
  again), the `deferred`, `background`, `null` and `failover` connections, and a job past
  its timeout stops the worker with exit code 1, as PHP's worker kills itself.
- **Cache**: `file`, `storage` (on a local disk) and `failover` stores. **Sessions**: `file`.
- **Database**: `MYSQL_ATTR_SSL_CA` reaches the mysql2 pools (checked against MySQL 8.4 with
  `require_secure_transport` and a private CA); `migrate:status`, `migrate:fresh`,
  `migrate:reset`. MariaDB 11.4 now migrates (a generated column got `null`, which MariaDB
  refuses; Laravel's grammar adds nothing there). The database cache store and its locks were
  run against PostgreSQL 16, MySQL 8.4 and MariaDB 11.4.
- **Http client**: `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` / `NO_PROXY` as Guzzle reads
  them (an HTTPS request tunnels with CONNECT and keeps the pinned address).
- **Sleep facade** (`laravel/sleep.ts`), used by the Http client's retry and Proxmox.
- **Browser navigation to a non-page route** (a download, a JSON URL) gets the route's own
  answer; files behind `storage:link` are served by the proxy (`http/publicLinks.ts`).
- **A package's root view** renders in the root layout (`packageRootView`).
- **`route()` encoding** matches Laravel 13 for path parameters and query strings (server
  and client; fixture from `port/oracle/probes/route_encoding.php`).
- **Notification mail**: `notifications::email` renders with the app's markdown layout and
  `serveros` theme, styles inlined; the text part matches Laravel byte for byte
  (`tests/Unit/Notifications/MarkdownMail.test.ts`).
- **Mail**: the `sendmail` transport (`-bs` and `-t`).
- **Log channels**: `daily` and `monthly` keep `max_files`; `slack`, `papertrail`
  (syslog over UDP), `syslog`, `sentry` and `sentry_logs` write where Laravel's do; a
  stacked channel keeps its own level.
- **Extensions**: a package's `addModelCasts` applies to any model, and Laravel's package tools
  have seam calls: migrations (`addMigrations`, run by `migrate` and `npm run migrate`, rolled
  back by `migrate:rollback`), config (`mergeConfig`, `fillConfig`), commands (`addCommands`),
  scheduled entries (`addSchedule`) and JSON strings (`addJsonTranslations`, and `translations`
  in `registerPackage` for the browser); `tests/Unit/Extensions/PackageTools.test.ts`.

## Not needed: nothing in this app reaches them

Grep run over `app/`, `config/`, `routes/`, `bootstrap/` and `docker/` unless noted.

- **Job batches and chains**: no `Bus::batch`, `Bus::chain`, `->chain(` or `Batchable`.
- **`Http::async`, Http events, global middleware**: no `Http::async`, `->async(`,
  `RequestSending`, `ResponseReceived`, `ConnectionFailed`. `Http::pool` is used and ported.
  Digest/NTLM auth and a cookie jar: no `withDigestAuth`, `withNtlmAuth`, `withCookies`. Curl
  options other than `CURLOPT_RESOLVE`: only named in a comment.
- **`ServiceTemplateCatalog` with a template directory**: always resolved from the container
  with no directory (`app(ServiceTemplateCatalog::class)`); the code still throws if one is
  passed.
- **The `cache` password-token driver**: `config/auth.php` `passwords.users` sets no
  `driver`, so it is the database repository (ported). The code throws if `cache` is set.
- **Session `cookie` driver and session blocking**: `config/session.php` defaults to
  `database`, `.env.example` and the Docker compose file set `database`; no route calls
  `->block()`.
- **Mail `ses`, `postmark`, `mailgun`; queue `sqs`, `beanstalkd`; cache `memcached`,
  `dynamodb`, `octane`; disk `s3`**: they need packages or extensions the Laravel app doesn't
  install (`composer.lock` has no `aws/aws-sdk-php`, `symfony/postmark-mailer`,
  `symfony/mailgun-mailer`, `pda/pheanstalk`, `league/flysystem-aws-s3-v3`, Octane), so
  they fail in PHP too. The port throws a clear error naming the missing package.
- **Pulse's `redis` ingest**: `PULSE_INGEST_DRIVER` defaults to `storage`; nothing sets it.
- **Database notification channel**: no notification's `via()` returns `database`, and there
  is no `notifications` table.
- **Validation `email:dns`, `email:spoof`, `timezone:per_country`, and `date_format` with
  `z W t L o B G I N`**: no rule in `app/` uses them (`ActivityController` uses
  `date_format:Y-m-d`). They throw if used.
- **Argon hashes**: there is no `config/hashing.php`, so the driver is bcrypt.
- **Str `markdown`/`excerpt`/`swap`/`take`/`toBase64`, `Number::`, Carbon `isoFormat`/
  `translatedFormat`/`diffInMonths`/`diffInYears`, Cache `flexible`/`funnel`**: not used.
- **`artisan package:discover` and `artisan about`**: the Dockerfile runs `package:discover`
  at image build time to write Composer's package manifest (the port has no Composer
  packages; extensions register through `support/Extensions`), and `about` appears only as an
  example in a comment in `docker/self-hosted/entrypoint.sh`. Every other artisan command the
  Dockerfile, `entrypoint.sh`, `install.sh` and `serveros-panel` run is ported.
- **Maintenance mode** (`artisan down`): nothing in `app/` or `docker/` runs it or checks it.
- **Framework middleware** `HandlePrecognitiveRequests`, `auth.session`, `auth.basic`,
  `cache.headers`, `EncryptHistoryMiddleware`: no route uses them.
- **Next's own router navigation and prefetch**: `src/ui` never imports `next/link` or
  `next/navigation`; every visit is Inertia's.

## Known differences (work, but not byte for byte)

- **Queue payloads** are JSON (`data.properties` holds the job), not PHP `serialize()`. A job
  the PHP app queued fails into `failed_jobs` instead of running: drain the queue when
  switching. Cache values, locks and sessions in Redis are shared both ways.
- **Strings in the cache** are always PHP-serialized (Laravel stores numbers raw, and so does
  the port); PHP reads them as the same strings.
- **The `background` queue** runs the job in this process after the response (PHP starts a
  separate process).
- **Sessions** carry over: the payload is Laravel's `json` serialization (base64 JSON, the same
  `login_web_*` and `password_hash_web` keys) behind a Laravel-encrypted cookie, in the same
  table, Redis key or file (`tests/Unit/Http/Session.test.ts` reads a session Laravel wrote).
- **A job past its timeout** keeps running until the process exits (Node can't kill a
  promise); the worker exits right after the job is released or failed.
- **MariaDB** gets `char(36)` for uuid columns where Laravel's MariaDB grammar uses the native
  `uuid` type; the values the app stores and reads are the same.
- Smaller ones per area are in the detail files (`compat.md`: php.ts serialize, Carbon
  precision, Str transliteration; `validation.md`; `daemon.md`; `background.md`).

## Deploying

- The proxy and the page render must run in one Node process (`next start`, no edge
  runtime): the proxy parks the page the render takes.
- `npm run build` builds `.server/` and then `.next/`; ship both. Runtime also reads
  `lang/*.json`, `resources/data/...` and the repo `.env` from the Laravel tree.
- The client address is the right-most `X-Forwarded-For`: run behind a proxy that sets it.

## Test-only gaps (no runtime effect)

- `inertia.testing.ensure_pages_exist`: `assertInertia` doesn't check that the component is
  registered in `src/ui/pages/registry/*`.
