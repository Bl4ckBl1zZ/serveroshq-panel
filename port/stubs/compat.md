# Compat layer: what differs

## Config

Ported: every `config/*.php` plus what Laravel merges in at boot (framework base
files, package configs, provider-time `config([...])` writes), checked against
`config()->all()` from the oracle in two envs (`next/tests/Unit/Laravel/Config.test.ts`,
fixtures `next/tests/fixtures/laravel/config.{default,custom}.json`, made by
`port/scripts/fixtures/config_dump.php`; the fixture's `env` block is the exact
`docker --env-file` input, no `.env` read).

Provider-time writes folded into the files (Laravel does them after loading config):
- `mail.support.address` falls back to `mail.from.address` (AppServiceProvider::register).
- `passkeys.*` from `fortify.*` (FortifyServiceProvider), `fortify-options` from
  Features::twoFactorAuthentication()/passkeys().
- `logging.channels.sentry` / `sentry_logs` (sentry-laravel ServiceProvider).
  These read other files through config() while loading, so index.ts orders
  `fortify`, `fortify-options` before `passkeys` and `sentry` before `logging`.
  A later `setConfig('fortify...')` does not flow into `passkeys` (same as PHP).

Not ported (in config()->all() but nothing in app/ reads them): `localization`,
`localization-private` (laravel-lang), `livewire`, `dompdf`, `tinker`.

Differs / informational only:
- `app.providers` and `app.aliases` are copied as class-name strings; nothing in the
  port loads them.
- `sentry.before_send`, `before_send_transaction`, `traces_sampler` stay
  `[class, method]` string pairs (PHP callables), for the Sentry wiring to map.
- `pulse.recorders` keys are PHP class names; the Pulse port (`support/Pulse/recorders.ts`) reads them so.
- `database.connections.{mysql,mariadb}.options` is `{1009: MYSQL_ATTR_SSL_CA}`
  (Pdo\Mysql::ATTR_SSL_CA), as PHP with pdo_mysql loaded.
- `pulse.recorders.*Servers.server_name` defaults to `os.hostname()` (PHP gethostname()).
- `view.compiled` is `realpath(storage/framework/views)` or `false`, like PHP.
- Paths come from `laravel/paths.ts` (`APP_BASE_PATH`, else the repo root during the port).

## Encrypter (`laravel/encrypter.ts`)

Done and proven both ways against the oracle (`tests/fixtures/laravel/crypto.php-made.json`,
`crypto.ts-made.json`): Fortify 2FA secret (serialized), recovery codes, `encrypted` /
`encrypted:array` casts, APP_PREVIOUS_KEYS. Only AES-256-CBC (the app's cipher); the GCM
ciphers are not ported.

## php.ts serialize / unserialize

- JS has no `1.0`: an integral number serializes as `i:`. Wrap in `new PhpFloat(n)` when PHP
  must see a float. unserialize() returns plain numbers.
- PHP arrays become JS arrays (keys 0..n-1 in order) or plain objects. A plain object lists
  integer-like keys first, so `[5 => 'a', 'b' => 1, 3 => 'c']` comes back in another order
  (serialize writes the JS order). `{}` and `[]` both serialize as `a:0:{}`.
- Integers beyond 2^53 lose precision (PHP ints are 64-bit).
- Strings are UTF-8 text; binary strings that aren't valid UTF-8 don't round-trip.
- Objects (`O:`, `C:`), references (`r:`, `R:`) and enums (`E:`) throw UnserializeError.
  The cache treats such a row as a miss (Laravel would return `__PHP_Incomplete_Class`).

## Hash (`laravel/hash.ts`)

- bcrypt only. Argon hashes are recognised (`isHashed`, `info`) but can't be verified:
  with HASH_VERIFY on they throw like Laravel, with it off `check()` returns false.
- `$2a$`/`$2b$` hashes throw under HASH_VERIFY (PHP's password_get_info calls them
  unknown, so Laravel does too); with HASH_VERIFY off they verify.

## Str (`laravel/str.ts`)

- `ascii`/`slug` use voku's 'en' map (generated, `data/strData.ts`); other languages throw.
- `transliterate` embeds only voku's banks for Latin, Latin Extended, IPA, Greek, Cyrillic,
  Armenian, Hebrew, Latin Extended Additional, general punctuation, letterlike/number forms, arrows,
  math operators, enclosed alphanumerics, box drawing, alphabetic presentation forms and
  fullwidth forms. Characters from other banks (CJK, Arabic, Hebrew, Indic...) become the
  `unknown` character instead of voku's romanisation. `strict` (intl) is ignored.
- `plural`/`singular` port the common doctrine/inflector English rules and irregulars;
  rare words may differ (fixture covers the words the app uses).
- `title` follows mb_convert_case(MB_CASE_TITLE) with Unicode case-ignorable characters
  approximated by a fixed list.
- `limit` widths use a built-in East Asian Wide/Fullwidth table (mb_strwidth).
- uuid7/ulid are monotonic within a millisecond on the real clock (ramsey/symfony do the
  same); `orm/Model.ts` still has its own non-monotonic uuid7/ulid.
- Not ported: markdown, inlineMarkdown, excerpt, swap, take, numbers, toBase64 etc.
  (nothing in app/ uses them).

## Carbon (`laravel/carbon.ts`)

- Millisecond precision (Date): `format('u')`/toJSON print ms * 1000; endOfDay/endOfMonth/
  endOfWeek are `.999`, not `.999999`.
- UTC only (config('app.timezone') is UTC): `utc()`, `setTimezone` are no-ops/copies;
  `isoFormat`, `translatedFormat` and locales other than English are not ported.
- Carbon's `setTime(h, i, s)` is `setTimeOfDay()` (Date.setTime(ms) keeps its meaning).
- `diffForHumans` with `parts > 1` joins with spaces and isn't fixture-checked.
- `diffInMonths`/`diffInYears` (calendar diffs) are not ported.

## Cache (`laravel/cache.ts`)

- Stores: `database`, `redis` (ioredis, Laravel's keys: see `laravel/redis.ts`), `file`,
  `storage` (the file layout on a local disk), `failover`, `array`, `null`. `memcached`,
  `dynamodb` and `octane` need an extension or package the app doesn't install; they throw.
- Redis values: numbers raw, everything else PHP-serialized (Laravel stores strings raw only
  when they're numeric; PHP reads the port's values as the same strings). A value PHP
  stored that php.ts can't unserialize (an object) is a miss.
- The database store uses the default connection; `cache.stores.database.connection`
  and `lock_connection` are ignored.
- Values must be what php.ts serializes (scalars, arrays, plain objects); Dates/Carbons,
  Maps and class instances throw on every store, the array store included (it serializes
  like the database store so tests see what production does). Store a timestamp or string.
- The PostgreSQL/MySQL branches (upsert, insert ignore / on conflict do nothing,
  `FOR UPDATE` in increment) run in tests on SQLite only; put, get, add, increment,
  forget, flush and locks were run by hand against PostgreSQL 16, MySQL 8.4 and MariaDB 11.4.
- `flexible()` and `funnel()` are not ported. `Cache.memo()` memoizes per request scope
  (context.ts), like Laravel's scoped MemoizedStore.
- Lock `block()` measures its wait on the real clock (Laravel uses Carbon::now() and
  Sleep, which tests fake); lock expiry follows the app clock.

## RateLimiter (`laravel/rateLimiter.ts`)

- Done (async), on whichever cache store is the default (Redis included).
- `http/rateLimiters.ts` (HTTP agent) has its own `Limit` and `defineLimiter`; the counters
  go through this RateLimiter. They can be merged onto `RateLimiter.for/limiter` and this
  `Limit` later.

## Signed URLs (`laravel/url.ts`)

- Done, byte-identical to Laravel for the verification and unsubscribe routes
  (`tests/fixtures/laravel/signed_urls.json`). Built on `http/router.ts` `route()` and
  re-encoded the Laravel way.
- `http/router.ts` `route()` (and the client `src/ui/lib/route.ts`) encode like Laravel 13:
  path parameters with rawurlencode and `/ @ : ; , = + ! * | &` put back, query values with
  RFC 3986 (`tests/fixtures/laravel/route_encoding.json`).
- `forceRootUrl` is the optional last argument of `signedRoute`/`temporarySignedRoute`
  (`rootUrl`), for the verification link built on config('app.url'); it replaces the
  origin of routes without a domain only.
