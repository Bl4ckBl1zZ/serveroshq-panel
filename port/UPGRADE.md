# Upgrading a PHP panel install to the Next.js panel

This is for operators who run the Laravel panel today and move to the Next.js panel on the same
database, Redis and storage. The upgrade is in place: no export, no import.

Every step below is tested end to end by `port/scripts/upgrade-sim.sh`. It runs a Laravel install
shaped like the self-hosted Docker one (PostgreSQL, sessions in the database, cache and queue on
Redis), fills it through the app, rotates `APP_KEY`, leaves work in the queues, then upgrades it and
checks what carried over. See "How this was tested" at the end.

## Before you start

1. **Run the last PHP release first.** Upgrade the PHP panel and run `php artisan migrate`. The
   Next.js migrations refuse a database whose Laravel migrations are behind, and tell you so.
2. **Back up** the database, the whole `storage/` directory and `.env`. `storage/app/private` holds
   the daemon CA key (`daemon-ca.key`). Without it, machines can't reconnect.
3. **Let running work finish.** Check that no server create, resize or power cycle and no Tailscale
   change is in progress on the integration pages. If one is cut off by the upgrade, the panel marks
   it failed on its own after a while ("ServerOS lost track of this change"). Check the server in the
   provider's console then.

## What carries over

Nothing below needs any action, as long as you keep the settings listed under step 3.

| What | Notes |
|---|---|
| Database | Used as is. Laravel's `migrations` table is left alone; the new migrations add `kysely_migration` and `kysely_migration_lock`. |
| Passwords | bcrypt hashes verify as before. |
| Two-factor | TOTP secrets and recovery codes (encrypted, PHP-serialized) work, including ones encrypted under an older key in `APP_PREVIOUS_KEYS`. |
| Passkeys | Work if `APP_URL` keeps its host (the passkey's site) and `APP_KEY` stays the same, or `PASSKEYS_USER_HANDLE_SECRET` is set. |
| Sessions and "remember me" | Users stay signed in: the session rows and cookies the PHP panel wrote are read as they are. |
| Encrypted data | Integration tokens, backup destination credentials, workflow HTTP steps and every other encrypted column decrypt, under `APP_KEY` or a key in `APP_PREVIOUS_KEYS`. |
| API keys, MCP keys, OAuth | API and MCP keys keep working. MCP apps connected over OAuth keep their access and refresh tokens. |
| Links in sent mail | Signed links (unsubscribe, email verification), invitation links and status page subscription links still open. |
| Workspaces | Members, roles, custom roles and custom domains. |
| Machines | Enrolled machines reconnect through the gateway with the certificates they have. Join commands made before the upgrade still work, and new certificates come from the same CA. |
| Cache | Values the PHP panel left in Redis or the `cache` table are read. A value the PHP panel stored as a PHP object counts as missing and is computed again. |
| Scheduler | Same entries and times. The overlap locks have the same names, so clear the ones a stopped PHP scheduler left (step 5). |

## What does not carry over

**Jobs left in the queue.** A job the PHP panel queued is stored as a PHP object, and the Next.js
worker can't run it. Drain the queue before you switch (step 1 below). A PHP job that is still there
afterwards is not retried: the worker moves it to `failed_jobs` once, with the reason
"... was queued by the PHP panel before the upgrade and can't run on this version", and goes on.
List them with `npm run artisan -- queue:failed`. What that means for each kind of job:

- Machine policy updates are sent again the next time the machine's daemon says hello.
- Notifications and queued mail (status page confirmations, alerts) are not sent. A status page
  visitor can subscribe again.
- Integration steps (server changes, Tailscale changes) are marked failed after a while, as above.
- A delayed job fails when it falls due, the same way.

The worker reads the `QUEUE_CONNECTION` queue only. Jobs on another connection stay where they are:
if you moved `QUEUE_CONNECTION` (from `database` to `redis` or back) at some point, drain both, or
clear the other one once after the upgrade with
`npm run artisan -- queue:work database --stop-when-empty` (or `redis`).

## Steps

1. **Drain the queue and stop the PHP panel.**
   ```sh
   php artisan queue:work --stop-when-empty            # the QUEUE_CONNECTION queue
   php artisan queue:work database --stop-when-empty   # the other one, if you ever used it
   ```
   `--stop-when-empty` doesn't wait for delayed jobs. `php artisan queue:monitor redis:default`
   (or `database:default`) shows what is left; wait for delayed jobs, or accept that they will be
   reported as described above. Then stop the web server, the queue worker and the scheduler
   (`schedule:work`). Leave the database, Redis and the gateway running.

2. **Back up** (see above), if you haven't since stopping.

3. **Keep the settings.** The Next.js panel reads the same `.env` keys. Keep these exactly as they were:
   - `APP_KEY` and `APP_PREVIOUS_KEYS`
   - `APP_URL`, `APP_DOMAIN`, `DASHBOARD_DOMAIN` and `APP_NAME` (the cache prefix, Redis prefix and
     session cookie name come from `APP_NAME`)
   - `DB_*`, `REDIS_*`, `REDIS_PREFIX`, `CACHE_PREFIX`, `CACHE_STORE`, `SESSION_*`, `QUEUE_CONNECTION`
   - `DAEMON_GATEWAY_SECRET`, `DAEMON_GATEWAY_INTERNAL_URL`, `DAEMON_GATEWAY_HOST`, `DAEMON_CA_*`
   - `PASSKEYS_USER_HANDLE_SECRET`, if you set it
   - `SERVEROS_EDITION` and the other `SERVEROS_*` settings, mail and integration settings
   - `LARAVEL_STORAGE_PATH`, if you moved storage; otherwise keep `storage/` where it is

4. **Build.**
   ```sh
   npm ci
   npm run build
   ```

5. **Migrate.**
   ```sh
   npm run migrate
   ```
   On a PHP install this prints "Found an existing Laravel schema: the baseline is marked as run
   without changing it." Run it again to check: it prints "Nothing to migrate."

   Then clear the scheduler's overlap locks:
   ```sh
   npm run artisan -- schedule:clear-cache
   ```
   A PHP scheduler stopped in the middle of a task leaves that task's lock behind, and the new
   scheduler skips the task until the lock expires: up to a day for daily and hourly tasks such as
   backups. This is the same command as `php artisan schedule:clear-cache`.

6. **Start the panel and the worker.**
   ```sh
   npm start                 # next start; -p to pick the port
   npm run worker            # the queue worker and the scheduler, in one process
   ```
   Run both under your process manager, with restarts. The worker replaces both
   `queue:work` and `schedule:work`; run one worker per install.

   Behind a web server on the same host, bind it to the loopback address: `next start -H 127.0.0.1`.

7. **Point the web server at it.** Proxy to the Next.js port instead of PHP. Keep the host names,
   HTTPS and the on-demand TLS check (`/api/internal/tls-check`) as they were.

8. **Check.**
   - `GET /up` answers 200, and you can sign in.
   - Machines show as online again within a minute or two.
   - `npm run artisan -- queue:failed` lists only what you expected from step 1.
   - The scheduler runs: monitors get checked again.

Users don't need to do anything. If you change `APP_KEY`, the session driver or the session cookie
name during the upgrade, everyone signs in again once; passwords, two-factor and passkeys still work
as long as the rules under "What carries over" hold.

## Going back

The new migrations only add their own two tables, so the PHP panel can run on the database again.
Drain the Next.js queue first: the PHP worker can't read jobs the Next.js panel queued. Going back is
not covered by the simulation.

## How this was tested

```sh
port/scripts/upgrade-sim.sh            # everything, then removes the containers
KEEP=1 port/scripts/upgrade-sim.sh     # keep them (and the state) to look around
port/scripts/upgrade-sim.sh down       # remove them
```

It needs Docker and the PHP oracle image (`port/oracle/setup.sh`). Containers are named `pfin-upg-*`
and bind to 127.0.0.1 only. State goes to `port/oracle/.cache/upgrade-sim`.

1. The PHP panel migrates a fresh PostgreSQL 17 and fills it through its own models and actions
   (`port/scripts/upgrade-sim/seed.php`): users with bcrypt passwords, one with two-factor set up
   under the old key, workspaces with members, roles, a custom role, a social account and a custom
   status domain, machines, an n8n integration and backup destinations with encrypted credentials,
   API and MCP keys, a status page with a subscriber, a monitor and a workflow with an encrypted HTTP
   step. Then `APP_KEY` changes and the old key moves to `APP_PREVIOUS_KEYS`.
2. The PHP panel serves the sim's origin and a client uses its routes (`e2e/upgrade/php-http.ts`):
   registers a passkey with a software authenticator, turns on two-factor, connects an MCP app over
   OAuth, enrols a machine with a CSR, signs in with "remember me", and records the Inertia props of
   66 pages. It runs the scheduler once, leaves jobs on the Redis queue (ready, delayed, reserved,
   a queued mail) and on the database queue, a failed job, and holds the monitors' overlap lock as
   a PHP scheduler cut off mid-run would.
3. The Next.js production build migrates the same database (the baseline must be skipped), starts on
   the same origin with the same Redis and storage, and the worker starts.
4. It runs `schedule:clear-cache`, then `e2e/upgrade/verify.ts` checks, in a browser and over
   HTTP: password, TOTP, recovery code and passkey sign-in; the PHP session and remember-me
   cookies; API, MCP and OAuth tokens including a refresh; every page against the PHP props;
   decrypted values reaching a fake provider; signed, email verification, invitation and
   subscription links; the custom domain; the daemon gateway with the shared secret, a command sent
   to the gateway and a new machine enrolled against the same CA; Redis cache values; the queued PHP
   jobs on both queues and `queue:failed`; a new job; the scheduler; and every page in a browser,
   without console errors. Next runs bound to 127.0.0.1.
