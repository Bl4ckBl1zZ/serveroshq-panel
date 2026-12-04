# ServerOS panel: facts for the Next.js port

Paths are relative to the repo root. `vendor/` lines refer to the versions in `composer.lock`.

Scope: this covers the community repo only. `vendor/serveroshq/{panel-ee,serveros.com}` are not installed here. They add routes, pages, MCP tools, tests (`tests/Pest.php:17-19`) and the React marketing site through the extensions seam (§9). The port has to keep that seam or replace it.

Counts are in `port/manifest/summary.md`. To regenerate: `port/scripts/generate.sh --schema`.

## 1. Auth

### Fortify

Features enabled in `config/fortify.php:40-51`:
- registration
- resetPasswords
- emailVerification
- twoFactorAuthentication, with `confirm`, `confirmPassword` and `secret-length` 32
- passkeys, with `confirmPassword`

Fortify settings (`config/fortify.php`):
- `username` is `email` and `lowercase_usernames` is true (:11-15).
- `home` is `/dashboard` (:17).
- `views` is true: the pages are Inertia views from `FortifyServiceProvider.php:110-149`.

Pipeline (`FortifyServiceProvider.php:100-107`):
- The login pipeline adds extension `PASSWORD_SIGN_IN` middleware.
- Passkey and 2FA set-up routes get `verified` added at boot (`:73-93`).
- Bindings for responses and controllers: `:48-58`.

### Rate limits

| Limiter | Limit | Key | Where |
|---|---|---|---|
| login | 5/min and 10 per 5 min | lower(email)\|ip | `FortifyServiceProvider.php:157-172` |
| two-factor | 5/min | session `login.id` | |
| passkeys | 10/min | | |
| gateway-hello / ingest / closed | 30 / 600 / 60 per min | machine | `AppServiceProvider.php:128-137` |

- A login lockout records an `AccountEvent`.
- `throttle` is aliased to `ThrottlePerRoute`, which adds the route name to the key (`bootstrap/app.php:65`).

### Passwords

- Hashed with bcrypt: there is no `config/hashing.php`, so the framework default applies (`vendor/laravel/framework/config/hashing.php:18,31-35`).
- Rounds come from `BCRYPT_ROUNDS` (12 in `.env.example:31`, 4 in tests). The format is `$2y$`, and `HASH_VERIFY` is true.
- `User.password` has the cast `hashed` (`models.json`).
- Password reset tokens: `password_reset_tokens.token = bcrypt(token)`, where the plain token is `hash_hmac('sha256', Str::random(40), APP_KEY)` (`vendor/laravel/framework/src/Illuminate/Auth/Passwords/DatabaseTokenRepository.php:72,166`). Expiry is 60 min and throttle is 60 s (`config/auth.php:29-31`).

### Two-factor (TOTP)

- TOTP uses Google2FA (`vendor/laravel/fortify/src/TwoFactorAuthenticationProvider.php`).
- Parameters: HMAC-SHA1, 6 digits, 30 s period, window 1 (`vendor/pragmarx/google2fa/src/Google2FA.php:21,28,35,49`). The secret is base32 with length 32.
- Replay guard: the last used timestamp is cached under `fortify.2fa_codes.<md5(code)>` for window×60 s and checked with `verifyKeyNewer` (`TwoFactorAuthenticationProvider.php:69-89`).
- `users.two_factor_secret` = `Crypt::encrypt($secret)`, **with PHP serialization**. The `encrypt()` default is `serialize=true`, so the plaintext is `s:32:"BASE32...";` (`vendor/laravel/fortify/src/Actions/EnableTwoFactorAuthentication.php:44`, `Encrypter.php:104-109`).
- `two_factor_recovery_codes` = `Crypt::encrypt(json_encode([8 codes]))`, also serialized (:45).
- `two_factor_confirmed_at` marks 2FA as on.
- The app decrypts with the `decrypt()` helper (unserialize) in `app/Actions/Fortify/DisableTwoFactorAuthentication.php:60` and `app/Support/ConsoleLock.php:54`.

### Passkeys / WebAuthn

- Package: `laravel/passkeys`, through Fortify. It uses web-auth/webauthn-lib.
- Table: `passkeys(user_id, name, credential_id unique, credential json, last_used_at)` (`schema.sql`).
- `credential_id` = base64url without padding of the raw credential id (`vendor/laravel/passkeys/src/Actions/StorePasskey.php:103`).
- `credential` = `json_decode(WebAuthn::toJson(CredentialRecord))`, the webauthn-lib CredentialRecord JSON with public key, counter, transports, aaguid and userHandle. It is rewritten on every use (`VerifyPasskey.php:134`). A JS port (e.g. simplewebauthn) has to read this shape.
- User handle: `hash_hmac('sha256', 'users|'.$id, PASSKEYS_USER_HANDLE_SECRET ?: APP_KEY, binary)` (`vendor/laravel/passkeys/src/PasskeyAuthenticatable.php:42-48`, `config/fortify.php:33-38`). Changing APP_KEY breaks every passkey unless the secret is pinned.
- RP ID = host of APP_URL, and the origin is APP_URL.
- Workspace passkeys: `AllowWorkspacePasskeys`. Passkey sign-in on custom domains: `app/Support/Auth/PasskeySignIn.php` (`sha256` of the recaller).

### Social sign-in

- Socialite providers: `google` and `github` (`app/Models/SocialAccount.php:19`). A provider is enabled when its `services.<p>.client_id` and `client_secret` are set.
- Google Identity button (`:30-40`). Controller: `app/Http/Controllers/Auth/SocialLoginController.php`.
- One Tap / button ID tokens are verified with `firebase/php-jwt`: RS256 against `https://www.googleapis.com/oauth2/v3/certs` (JWKS cached 1 h), checking `aud` = `services.google.client_id` and `iss` ∈ {accounts.google.com, https://accounts.google.com} (`app/Support/Auth/GoogleIdToken.php:13-104`). This is the only JWT use.
- The `require_google_sign_in` workspace flag exists, and so does `GoogleTeamAccess`.

### SAML

- `onelogin/php-saml` is in `composer.json` but **no code in `app/` uses it**. SSO and SCIM are Business features supplied by panel-ee (`app/Enums/Plan.php`).
- `phpseclib/phpseclib` is also required but unused in `app/`. So are `laravel/chisel` (a code-stripping toolkit, nothing references it) and `barryvdh/laravel-dompdf` (grep for dompdf/Pdf in app, config and resources finds nothing).

### Sessions

- Driver `database` (table `sessions`), lifetime 120 min, `SESSION_ENCRYPT=false`, `same_site` lax (`config/session.php`).
- **`'serialization' => 'json'`** (`config/session.php:42`). The payload is base64 JSON, which `app/Http/Controllers/Settings/SessionController.php:105-114` reads directly.
- Cookie: `serveros-session`, encrypted by `EncryptCookies` with value prefix `hash_hmac('sha1', name.'v2', APP_KEY).'|'` (`vendor/.../Cookie/CookieValuePrefix.php:16`).
- Unencrypted cookies: `appearance`, `sidebar_state`, `cookie_consent`, `locale`, `ask_chat`, and the workspace-path cookie (`bootstrap/app.php:61`).
- Remember-me: Fortify's `remember` checkbox (`resources/js/pages/auth/Login.vue:184`), stored in `users.remember_token`. Passkey login also passes `remember: 1` (:113).
- Session ids are shown hashed as `substr(hash_hmac('sha256', id, APP_KEY), 0, 32)` (`SessionController.php:112`).
- `SignOutOtherSessions` runs on 2FA confirm (`events.json`).
- Password confirmation timeout is 10800 s (`config/auth.php:35`). `password.confirm` is aliased to `RequirePasswordIfSet`.

### Email verification

- A temporary signed route lasting 60 min, with `hash = sha1(email)` (`app/Providers/AppServiceProvider.php:144-150`).
- Mail goes through BrandMail.

### Other auth surfaces

- Impersonation / "view as" (`ImpersonationSession`, `TrackViewAs`, `Impersonation`).
- Staff admin (`users.is_admin`, `SERVEROS_ADMIN_EMAILS`, `StaffTwoFactor`).
- Account suspension (`AccountGuard`).
- Turnstile captcha on register (`app/Support/Auth/Turnstile.php`).
- Workspace-level `require_two_factor`.
- Domain join (`domain_join*` on workspaces).

## 2. Encryption, signatures and tokens (existing data must keep working)

Cipher: **AES-256-CBC** (`config/app.php:31`). Key: `APP_KEY` (`base64:` 32 bytes). Rotation: `APP_PREVIOUS_KEYS` is a comma list, tried on decrypt (`config/app.php:35-39`, `Encrypter.php:379`).

Payload format (`vendor/laravel/framework/src/Illuminate/Encryption/Encrypter.php:104-131,230`):
```
base64( json{ iv: b64(16 bytes), value: b64(openssl_encrypt(...)), mac: hex(hmac_sha256(iv_b64 . value_b64, key)), tag: "" } )
```
- The MAC is computed over the base64 strings concatenated.
- The value is the base64 output of `openssl_encrypt` with options 0.
- The `encrypt()` helper and `Crypt::encrypt` default to **`serialize()`** of the plaintext.
- `encryptString` and the Eloquent `encrypted*` casts do **not** serialize: `castAttributeAsEncryptedString` passes `encrypt($v, false)` (`HasAttributes.php:1471-1474`). `encrypted:array` stores encrypt(json_encode(array), false).

| Where | What | Serialized? |
|---|---|---|
| `encrypted` / `encrypted:array` casts | 14 models, list below | no (JSON for `:array`) |
| `users.two_factor_secret`, `two_factor_recovery_codes` | Fortify | **yes** (PHP serialize) |
| `app/Casts/WorkflowGraph.php:12-56` | workflow graph JSON: for `kind=http` nodes, `rules.url` and `rules.body` become `'encrypted:'.Crypt::encryptString(v)` | no |
| `GitHubAppSetupController:49`, `GitHubConnectionController:29`, `IntegrationOAuthController:41`, `DiscordConnectionController:48` | OAuth `state` = encryptString(json) | no |
| `ServerOperations.php:107-108,632` | cloud-init script and command stored in operation input | no |
| `FileJobs.php:38,62` | file contents sealed in job results | no |
| `DatabaseConsole.php:277,308` | DB query output lines in `daemon_jobs.log` (`SEALED` prefix) | no |
| `Install/SetupCode.php:39,63` | installer setup code (cache) | no |
| `TailscaleClient.php:196`, `DockerHubClient.php:189` | cached access tokens | no |
| `DokployBundle.php:64` | **not** Laravel crypto: aes-256-gcm decrypting Dokploy exports, AAD `FORMAT:1` | – |

Encrypted casts (from `models.json`):
- BackupDestination: `settings` (array), `private_key`
- ContainerRegistry: `password`
- DaemonJob: `command` (array)
- DockerHubApp: `hook_token`
- GitHubAppSetting: `client_secret`, `private_key`, `webhook_secret`
- GitLabProjectHook: `secret`
- Import: `credentials` (array), `snapshot` (array)
- Integration: `credentials` (array)
- TelegramBot: `secret`
- Workflow: `webhook_token`
- Workspace: `alert_webhook_url`, `alert_telegram_token`
- WorkspaceAiKey: `key`
- WorkspaceLogStore: `password`

Extensions may add casts too (`Extensions::addModelCasts`).

### Signed URLs

- Signature: `hash_hmac('sha256', <absolute url with params ksorted, without signature>, APP_KEY)` in the `signature` query parameter. `expires` is a unix timestamp (`vendor/.../Routing/UrlGenerator.php:374-385,463-480`).
- Used by:
  - email verification
  - `unsubscribe` (`app/Support/Mail/Unsubscribes.php:17`, `routes/web.php:180-185`, with CSRF off)

### Token schemes

All lookups are `sha256(plain)` hex unless stated otherwise.

| Token | Format and generation | Stored | Verify |
|---|---|---|---|
| API key / MCP key | `sos_` + Str::random(40) (`app/Models/McpToken.php:37,93-99`) | `mcp_tokens.token_hash = sha256`, `token_prefix` = first 12 chars, `audience` `workspace` or `api` | `AuthenticateApiKey.php:20-23` (Bearer, audience=api); MCP: `McpController::token` |
| MCP OAuth access / refresh | `soa_`+48 / `sor_`+48; access 60 min, refresh 30 days (`McpToken.php:39-41`) | `token_hash`, `refresh_hash` (sha256) | `findActive` (`:123-131`) |
| MCP OAuth code | random | `code_hash` sha256 (`OAuthAuthorizeController.php:123`) | PKCE S256: `b64url(sha256(verifier))` compared with hash_equals (`OAuthTokenController.php:65-67,183`); dynamic client registration `oauth/register`, public clients |
| Daemon enrolment | `bin2hex(random_bytes(32))` = 64 hex (`app/Actions/Machines/CreateJoinCommand.php:84`) | `daemon_enrolments.token_hash` sha256, `expires_at`, single use `used_at` | `DaemonEnrolController.php:70-79` |
| Gateway → panel | shared secret `DAEMON_GATEWAY_SECRET` | env | `X-Gateway-Secret` hash_equals (`DaemonGatewayController.php:60-65`) |
| Daemon release upload | `SERVEROS_DEPLOY_TOKEN` | env | Bearer hash_equals (`DaemonReleaseController.php:91`) |
| Workspace invitation | Str::random(40) | `token` = sha256 (`WorkspaceInvitation.php:84-96`) | lookup by hash |
| Deploy hook | `dh_`+random(40) (`DeployHooks.php:21,38`) | `token_hash` sha256 + `hint` (last 4) | lookup by hash (`:54`) |
| Workflow webhook | `wh_`+random(40) (`Workflow.php:99-101`) | `webhook_hash` sha256 **and** `webhook_token` encrypted | hash lookup, then hash_equals on the decrypted token (`WorkflowController.php:289-290`) |
| Docker Hub hook | random(40) (`DockerHubApp.php:68`) | `hook_token` encrypted, sha256 lookup (`:57`) | |
| GitLab / Telegram webhooks | per-hook secret | encrypted column | header hash_equals (`GitLabWebhookController.php:21`, `TelegramWebhookController.php:21`); Telegram also `hash_hmac(token, APP_KEY)` (`TelegramWebhooks.php:58`) |
| GitHub App webhook | | | `sha256=`+hmac(body, secret) (`app/Support/GitHub/GitHubApp.php:382`) |
| Slack | | | `v0=`+hmac("v0:ts:body") (`SlackSignature.php:28-33`) |
| Discord | | | Ed25519 `sodium_crypto_sign_verify_detached` (`DiscordSignature.php:25`) |
| n8n callback | `hash_hmac('sha256', "n8n-callback:{run}:{node}:{startedAt}", APP_KEY)` (`N8nStep.php:129`) | not stored | route regex `[a-f0-9]{64}` |
| Installer setup code | bcrypt (`Hash::make`) and encryptString in cache (`SetupCode.php:39-86`) | | |
| Integration fingerprint | `hash_hmac(provider."\n".json(ksorted creds), APP_KEY)` (`Integration.php:58`) | dedupe | |
| Audit "gone" e-mail | `gone-`+hmac(lower(email), APP_KEY)[0:12] (`AuditContext.php:70`) | | |

### Which form of APP_KEY each use takes

`APP_KEY` is `base64:<44 chars>`.

**Decoded 32 bytes** (`EncryptionServiceProvider::parseKey`, `vendor/laravel/framework/src/Illuminate/Encryption/EncryptionServiceProvider.php:62-64`):
- Encrypter: casts, Crypt, Fortify 2FA.
- Cookie value prefix (`EncryptCookies.php:189` passes `$this->encrypter->getKey()`).
- Password-reset token HMAC key (`PasswordBrokerManager.php:87-90` strips `base64:` and decodes).

**The literal string `base64:...`** (`config('app.key')`):
- Signed URLs (`RoutingServiceProvider.php:78-81`; also tries `app.previous_keys` raw).
- Every app-level `hash_hmac(..., config('app.key'))`: n8n callback, integration fingerprint, session-id display, Telegram hook hash, audit "gone" e-mail, Tailscale and Docker Hub cache keys.
- Passkey user handle (via `config/fortify.php:36` → `passkeys.user_handle_secret`, unless `PASSKEYS_USER_HANDLE_SECRET` is set).

Things that depend on APP_KEY beyond encryption:
- passkey user handles
- signed URLs
- the n8n callback
- the integration fingerprint
- session-id display
- the Telegram hook hash
- Tailscale and Docker Hub cache keys

The Next.js app must reuse the same APP_KEY and algorithms.

## 3. Daemon gateway protocol

### Topology

- The daemon on each machine holds an mTLS connection to **serveros-gateway**, a Rust binary from `serveroshq/daemon` (`docker/self-hosted/Dockerfile:33-42`), on :8443.
- The gateway calls the panel over HTTP with a shared secret, and the panel calls the gateway's internal HTTP API.
- The panel never talks to daemons directly. There are no websockets in the panel.

### Certificate authority

`app/Console/Commands/DaemonCa.php` and `app/Support/DaemonCertificateAuthority.php` use PHP **openssl**, not phpseclib.

- **CA:** EC **secp384r1** key, CN "ServerOS daemon CA", 3650 days, `basicConstraints=critical,CA:TRUE`, `keyUsage=keyCertSign,cRLSign`, sha256 (`DaemonCa.php:41-50`).
- **Gateway server cert:** `daemon:ca issue-server --host=`. P-384 key, 365 days, `serverAuth`, `subjectAltName=DNS:<host>` (`:83-91`).
- **Daemon client cert:** the daemon sends a CSR (its own key). It is signed for 365 days with `CA:FALSE`, `keyUsage=digitalSignature` and `extendedKeyUsage=clientAuth`. The serial is 16 random bytes in hex, stored lowercase without leading zeros in `machines.certificate_serial` (`DaemonCertificateAuthority.php:22-54`).
- Files: `DAEMON_CA_CERT` / `DAEMON_CA_KEY`, default `storage/app/private/daemon-ca.{crt,key}` (`config/daemon.php:5-6`).

### Daemon → panel (direct HTTPS, `routes/api.php`, prefix `/api`)

**`POST /api/daemon/enrol`** (throttle 20/min) — `DaemonEnrolController.php:25-162`.
- Request JSON: `{token: 64 hex, csr: PEM ≤8192, daemon_version, protocol_majors: [int] (must contain 1), facts: {hostname, os?, os_version?, kernel?, arch?, libc?, cpu_model?, cpu_cores?, memory_bytes?, timezone?, boot_ts?, init_system?, docker_version?, disks?: [{mount, device, fs_type, total_bytes}], interfaces?: [{name, addresses[], mac?}], hosting?: {provider, region, zone, instance_type, source}}}`.
- Errors return `{error, code}`:

| Status | code |
|---|---|
| 422 | `protocol_unsupported` |
| 404 | `token_invalid` |
| 409 | `token_used` |
| 410 | `token_expired` |
| 403 | `machine_limit` |
| 503 | `certificate_unavailable` |

- 201 response: `{machine_id: uuid, certificate: PEM, ca: PEM, panel_host: DAEMON_GATEWAY_HOST, label, settings: MachinePolicies::enrolSettings}` with `Cache-Control: no-store`.
- Side effects: creates or reuses the Machine and sets `uid`, `certificate_serial`, `facts` and tags; marks the enrolment used; records Activity.

Other daemon-facing endpoints:
- `GET /api/daemon/releases/latest` (60/min).
- `POST /api/daemon/releases` and `PUT /api/daemon/releases/{version}/{file}`: release publishing, Bearer `SERVEROS_DEPLOY_TOKEN`.
- `GET /install.sh` (`routes/web.php:157`, `DaemonInstallScriptController`): `resources/daemon/install.sh`, with `__SERVEROS_INSTALL_URL__`, `__SERVEROS_PANEL_URL__`, `__SERVEROS_RELEASES_URL__` and `__SERVEROS_RELEASE_PUBKEY__` substituted. The pubkey is 64 hex characters and is an Ed25519 key: install.sh wraps it in the Ed25519 SPKI DER prefix `302a300506032b6570032100` and verifies with `openssl pkeyutl -verify -rawin`, or a python fallback, against the base64 `signature` from `/api/daemon/releases/latest` (`resources/daemon/install.sh:93-140`).
- Join command: `curl -fsSL <install_url> | sudo bash -s -- --token=… --panel=… --releases=…` (`CreateJoinCommand.php:107`).
- `GET|POST /api/deploy-sources/{token48}.git/(info/refs|git-upload-pack)`: the daemon clones uploaded sources over git smart-HTTP. It is proxied to `git http-backend` via `proc_open` and streamed (`Api/GitSourceController.php:37,58`).

### Gateway → panel

All of these need the header `X-Gateway-Secret: $DAEMON_GATEWAY_SECRET`.

**`POST /api/gateway/hello`** (`DaemonGatewayController.php:67-134`)
- Request: `{serial: hex ≤40, hello: {machine_id: uuid, daemon_version, supported_majors: [int], facts, log_ip_masking?: off|partial|hash, log_skip?, security_watch?, error_reports?, discovery?, logs?, updates_automatic?, pinned_version?, proxy?: caddy|nginx|apache|traefik|none}}`.
- The machine is looked up by `(certificate_serial, uid)`; if none matches, 403 `certificate_unknown`.
- Response: `{machine_id, ack: {major: 1, panel_version: APP_NAME, last_seen_seq: null, mode: managed|read_only}}`. The mode is `DAEMON_COMMANDS_ENABLED`.
- Also dispatches `ApplyMachinePolicy` with a 5 s delay.

**`POST /api/gateway/machines/{uid}/ingest`** (`:155-405`)
- Request: `{envelopes: [{v: 1, kind, payload}] ≤200}`.
- Kinds: `heartbeat`, `logs`, `facts`, `telemetry` (machine and service samples), `inventory`, `job_update`.
- `job_update` payload: `{job_id, state: accepted→queued|running|succeeded|failed|cancelled|timed_out|refused, phase?, progress?, log: [string], result?, error?}`. The log keeps the last 500 lines. Results of `database_query` are sealed (§2).
- Responses: `{ok: true}`; otherwise 401 `gateway_unauthorised`, 404 `machine_unknown` / `job_unknown`, 422 `inventory_invalid` / `job_update_invalid`.

**`POST /api/gateway/machines/{uid}/closed`** (`:570-581`) marks the machine disconnected.

### Panel → gateway (`app/Support/DaemonGatewayClient.php`)

- Base URL: `DAEMON_GATEWAY_INTERNAL_URL`. Header `X-Gateway-Secret`, timeout 5 s, JSON.
- `POST {base}/machines/{uid}/control` with `{control: {...}}`, e.g. `{type: 'reconfigure', mode: 'managed'}`. 404 means the daemon is offline.
- `POST {base}/machines/{uid}/commands` with `{id: <daemon_jobs.id uuid>, command}`, which must answer **202**. Before each command the panel sends `reconfigure managed` (`:44-57`). Requires `DAEMON_COMMANDS_ENABLED=true`.
- `command` = `{actor, confirmed: true, timeout_secs, job: {type: <kind>, ...}}` (`app/Support/DaemonJobQueue.php:184-231`).
- Added only at send time and never stored: secret env (`job.env`), the repo token and registry logins (`:726-748`).
- Job `type` values. This list is grep-derived (`'type' => '…'` literals in app/), so it is incomplete and contains some non-job literals; derive the real list from `DaemonJobQueue::queue(` call sites or the daemon repo: deploy, rollback, service_exec, service_action, service_logs, service_inspect, service_remove, service_repair, service_clone, discover, package_updates, package_install(_versions), package_hold, package_add, backup_to, backup_receiver, restore, snapshot, firewall_rule, reboot, self_update, docker_install, docker_prune, docker_resources, disk_usage, image_update, image_packages, resolve_ref, repo_inspect, database_query, deploy_key, traffic_source, traffic_logging, tunnel, upstreams, scale, cancel_job, upload/blob.
- Daemon feature gates are version strings in `config/daemon.php:11-62` (`*_since`).

### Wire contract lives in the daemon repo

The authoritative schema is the gateway source (`serveroshq/daemon` at `DAEMON_REF=v0.1.1-pre.36`, `docker/self-hosted/Dockerfile:36-37`). Tests mock the gateway with `Http::fake`; see the `tests/Feature/Daemon*`, `Gateway*` and `Machine*` tests.

## 4. Queue and DaemonJob

Queue:
- `QUEUE_CONNECTION` defaults to `database` (`config/queue.php:5`, `.env.example:56`). Self-hosted Docker uses `redis` (`docker/self-hosted/compose.yaml:47`). Tests run `sync`.
- Tables: `jobs`, `job_batches`, `failed_jobs` (database-uuids).
- Worker: `queue:work --sleep=1 --tries=3 --max-time=3600` on the default queue only (`docker/self-hosted/entrypoint.sh:115`). `DiagnoseFix` and `WriteMachineReadme` use `services.groq.agent_queue` and are stranded if that is set to a non-default queue.
- Jobs: 18 in `app/Jobs`, 17 `ShouldQueue`. `HandleSlackRequest` is `dispatchAfterResponse`. `WriteMachineReadme` is `ShouldBeUnique` (300 s). There are no batches, chains or `WithoutOverlapping` middleware.
- Self-re-dispatching state machines:
  - `AdvanceIntegrationOperation` (IntegrationOperation create/resize steps)
  - `AdvanceTailnetChange` (TailscaleChange)
- Queued mail and notifications: `StatusSubscribeConfirm`, `StatusPageUpdate`, `VulnerabilityMail`. Details are in `jobs.json` and `mail.json`.

**DaemonJob** (`app/Models/DaemonJob.php`, table `daemon_jobs`, uuid primary key) is not a Laravel job. It is a command row for one machine's daemon:
- `kind`
- `command` (encrypted:array, hidden)
- `state`: `queued`/`running`, then `succeeded`/`failed`/`cancelled`/`timed_out`/`refused`
- `phase`, `progress`, `log`, `result`, `error`
- `then` (a follow-up job, queued only after success)
- `held` (deploys waiting their turn, released by `deploys:release-waiting`)
- `trigger`, `mcp_call_id`, `workflow_run_id`, `agent_fix_id`

How it runs:
- It is created by `DaemonJobQueue::queue` and pushed at once to the gateway. If the push fails, the row becomes `refused`. `afterCommit` defers the send until the transaction commits.
- The daemon reports progress through `ingest job_update` envelopes.
- A job is stale after 10 min of silence; deploy and rollback get their timeout + 120 s instead (`DaemonJob.php:52-96`).
- The UI polls (`router.reload({only: ['jobs']})` every 1.2 s in `components/machines/MachineConsole.vue:164-206`).

## 5. Scheduler

All entries are in `routes/console.php`; `bootstrap/app.php` has no `withSchedule`. `schedule.json` has cron expressions; there are 32 entries on cloud and 36 self-hosted. Every command uses `withoutOverlapping`. `onOneServer` is set for integrations:metrics, agents:dispatch, apps:run-schedules and apps:autoscale.

**Every 30 seconds**

| Entry | What it does |
|---|---|
| monitors:run (bg) | run due uptime monitors |
| workflows:tick | start scheduled workflows and advance running ones |

**Every minute**

| Entry | What it does |
|---|---|
| scheduler-heartbeat (closure) | `Cache::forever(SchedulerHeartbeat::KEY, now)` |
| projects:tick | start waiting data copies and refresh environments |
| logs:flush-buffers | write cache-buffered lines to external log stores |
| machines:watch | offline and disk-full alerts |
| integrations:incidents | PagerDuty/Linear open, update and close |
| integrations:metrics | Grafana OTLP push |
| maintenance:tick | planned maintenance windows |
| updates:tick | OS update rollouts batch by batch |
| domains:check | DNS and certificate checks |
| agents:dispatch | start queued AI agent tasks |
| deploys:release-waiting | release held deploys |
| apps:run-schedules | app cron commands in containers |
| apps:autoscale | CPU-based scaling |
| ssh-access:end | remove expired temporary SSH keys |

**Every 5, 10 or 15 minutes**

| Entry | What it does |
|---|---|
| view-as:close-stale (5 min) | end idle impersonation |
| imports:tidy (5 min) | fail stalled imports and delete old ones |
| traffic:roll-up (10 min) | roll traffic minutes into hours |
| images:check (15 min, bg) | newer images and image CVEs |
| security:cves (15 min, bg) | OSV/KEV/NVD/EPSS watcher, mail and Discord |

**Hourly**

| Entry | What it does |
|---|---|
| backups:run-due | due daily and weekly backups |
| logs:prune | retention pruning |
| plans:expire-manual | end plans set by hand once past their end date |
| plans:end-grace | end unpaid plans after the grace period |
| deploy-sources:prune | delete expired or stalled uploads |
| updates:check-due (at :23) | ask machines for waiting updates, once a day each |

**Daily and weekly**

| Entry | What it does |
|---|---|
| monitors:run --prune (03:17) | delete monitor checks older than a week |
| workflows:tick --prune (03:23) | delete workflow runs older than 30 days |
| model:prune ChatPost (03:29) | prune old chat posts |
| email-domains:recheck (04:19) | unverify domains that lost their TXT record |
| summaries:send (Mon 07:41) | weekly summary emails |

**Self-hosted only, hourly** (`routes/console.php:51-55`)

| Entry | What it does |
|---|---|
| daemon:sync-releases (:29) | copy daemon releases |
| panel:check-updates (:41) | check for panel updates |
| panel:check-health (:47) | certificate and tunnel health |

`install:ping` runs daily when `InstallPing::enabled()`: anonymous install telemetry.

## 6. Inertia, i18n, SSR, Wayfinder

### Shared props

From `app/Http/Middleware/HandleInertiaRequests.php:59-161`.

Eager:
- `name`, `appUrl`, `dashboardUrl`, `siteOrigin`, `openSource`, `statusUrl`
- `brand`, `docsUrl`, `feedbackUrl`
- `auth.user`
- `locale`, `locales`
- `githubApp`, `agentsPreview`, `sidebarOpen`

Lazy (closures):
- `celebrate`, `workspaces`
- `extensions` {nav, settings}, `upgrade`
- `workspaceBase`, `workspaceAccess` {role, permissions}
- `viewingAs`, `workspaceTheme`
- `setupGuide`, `setupStepsLeft`
- `githubAppSetup`, `panelVersion`
- `staff`, `adminNav`

Packages can add props: `Extensions::sharedPropsFor` and `pagePropsFor` (per component).

### Inertia features in use

| Feature | Usage |
|---|---|
| `Inertia::defer` | 14 |
| `Inertia::optional` | 9 |
| `Inertia::flash` | 104 |
| `Inertia::location` | 27 |
| `router.reload` | 105 (`only:` partial reloads 136) |
| `prefetch` links | 7 |
| `useHttp` | 1 |

- `router.flushAll()` runs on every non-GET (`resources/js/app.ts:111-113`).
- Not used: merge, scroll, `<Deferred>`, `usePoll`, `useRemember`.
- Layouts are chosen by page-name prefix (`resources/js/app.ts:35-63`).

### Root view

`resources/views/app.blade.php`:
- dark class from the appearance cookie or the workspace theme
- `@fonts` (7 self-hosted families)
- the per-page Vite entry
- inline workspace theme CSS
- locale JSON modulepreload
- OG meta for status pages

### SSR

Enabled in config (`config/inertia.php:5-12`), but it runs only for the extension's marketing site in English (`HandleInertiaRequests.php:27-30`, `AppServiceProvider.php:116-117`, `app/Support/CachedSsrGateway.php`, 1 h cache). **No panel page is SSR'd.**

### i18n

- `laravel-vue-i18n`, with lazy JSON from `lang/*.json` (`resources/js/lib/i18n.ts`).
- 5 locales: en, es, de, hi, zh-CN (`config/app.php:21-27`). English is the key itself; each other locale has about 7,625 keys.
- PHP `lang/{de,es,hi,zh-CN}/*.php` come from laravel-lang (validation and others).
- Locale order: `user.locale`, then the `locale` cookie, then Accept-Language, then the fallback (`app/Http/Middleware/SetLocale.php:39-55`). Changed with `POST /locale`.
- `scripts/lang.php` sorts, checks and merges the files.

### Wayfinder

- Generated TS route helpers: `@/routes/*` imported in 193 files, `@/actions/*` in 6, with `formVariants: true` (`vite.config.ts:527-529`).
- Every frontend URL comes from named Laravel routes, so a Next.js port needs a replacement route map (`routes.json` has 518 named routes).

## 7. Other infrastructure

**Mail**
- Default mailer `log` (`config/mail.php:5`). Configured: smtp, brevo, ses, postmark, resend (Laravel transport), failover (`resend,brevo`), roundrobin.
- 3 Mailables and 9 Notifications, all on the `mail` channel (`mail.json`).
- Brand mail (`app/Support/Mail/BrandMail.php`) uses Blade components in `resources/views/components/mail/*` and the markdown theme `serveros`. Fortify's VerifyEmail and ResetPassword are re-skinned (`AppServiceProvider.php:142-163`).
- Chat alerts (Telegram, Discord, Slack, Teams) do not use Laravel notifications (`app/Support/Integrations/Chat/ChatTargets.php`). The `services.resend.webhook_secret` setting is never read.

**Pulse**
- `admin/pulse` on APP_DOMAIN, database storage, stock recorders and cards (`config/pulse.php`). Gate `viewPulse` = `viewAdmin`. Has its own tables.

**Sentry**
- Backend: `bootstrap/app.php:87`, `config/sentry.php`, with `app/Support/Sentry/Scrub.php` for beforeSend and the traces sampler.
- Frontend: `@sentry/vue`, lazy-loaded when `VITE_SENTRY_DSN` is set.
- Vite plugin for sourcemaps.

**PostHog**
- Frontend only (`resources/js/lib/analytics.ts`), consent-gated and masked. `tests/Unit/AnalyticsPrivacyTest` covers the scrubbing.

**dompdf**
- Required but **unused**. No PDFs are generated.

**Storage**
- `local` = `storage/app/private`; `public` = `storage/app/public` served at `/storage`.
- Uploads go to the `public` disk:

| Path | Code |
|---|---|
| `avatars/` | `Settings/AvatarController.php:27`, `ProviderAvatar.php:37` |
| `workspace-logos/` | |
| `machine-icons/` | |
| `service-icons/{machine}` | |
| `status-pages/` | |
| `workspace-themes/{ws}` | |
| agent screenshots | |

- Chunked zip deploy uploads go to `storage/app/private/deploy-sources/<token>` (`DeploySourceController.php:41-60`, `useZipUpload.ts`). They are served back to daemons via git smart-HTTP.
- Assistant images are base64 in cache, not on disk.

**Cache**
- `database` store (`cache`, `cache_locks`); redis when self-hosted.
- Uses: assistant chat state and locks, LogBuffer, provider catalogues, scheduler heartbeat, CVE cooldowns, SSR output.

**Broadcasting**
- None: no `config/broadcasting.php` and no Reverb or Echo. Everything updates by polling (33 files use `setInterval`; `usePanelUpdates` polls `/panel-version` every 60 s).

**Logs**
- Service logs from machines go to `log_entries` on the panel DB, or to a per-workspace external Postgres or SQLite DB registered at runtime as connection `logs_ws_{id}` (`app/Support/Logs/LogStore.php:32-37,88-107`).
- `LogBuffer` caches up to 100k lines for 7 days when that store is down.

**Rate limiting**
- See §1, plus inline `throttle:N,1` on many routes (in `routes.json` middleware).
- The public API limit is per plan (`AuthenticateApiKey.php:51`).

**Telescope / Nightwatch**
- Not installed.

## 8. Heavy or unusual subsystems (special care)

**Streaming: NDJSON, not SSE**
- The AI assistant (`AssistantController.php:97-120`, `application/x-ndjson` with keepalives, 840 s budget, `AgentChat`). Providers: Groq (default `openai/gpt-oss-120b`), Anthropic Messages, OpenAI Responses, OpenAI-compatible (OpenRouter, Ollama, custom).
- Tool calls reuse the MCP ToolRegistry, with approval prompts via `assistant/decide`. The client is `resources/js/composables/useAssistant.ts:302-352`.
- The installer's `database/migrate` also streams NDJSON (`InstallController.php:175-209`).

**MCP server**
- Stateless JSON-RPC over POST on `{workspace}/mcp`. GET and DELETE return 405. Protocol versions 2025-11-25 to 2024-11-05 (`app/Mcp/McpServer.php:21`).
- 157 tools (`mcp_tools.json`).
- OAuth 2.1 authorization server with dynamic client registration, PKCE, discovery documents and `.well-known/oauth-protected-resource` (`routes/mcp.php`).
- The public REST API `/api/v1/*` is generated from the same tools (`app/Api/ApiRoutes.php`, `OpenApi.php`).

**Git smart-HTTP proxy**
- `proc_open git http-backend` (`Api/GitSourceController.php`). The host needs the `git` binary.

**Shell-outs**
- `ssh-keygen -t ed25519` for backup receiver keys (`app/Support/Backups/ReceiverKey.php:21`). The oracle image needs openssh-client and a passwd entry.
- `git`.
- `docker` (dev commands only).

**Audit coverage invariant**
- Every write route must record an Activity, or the test suite throws (`tests/TestCase.php:52-59`, `app/Support/Audit/AuditCoverage.php`).
- Controllers are marked `#[Audited]` / `#[NotAudited('why')]`.

**Multi-host routing**
- Workspace routes are `Route::domain(Dashboard::host())->prefix('{workspace:slug}')`. The host is `cloud.<APP_DOMAIN>` on cloud, otherwise APP_DOMAIN or `DASHBOARD_DOMAIN`.
- Legacy `<slug>.<APP_DOMAIN>` hosts are redirected.
- Per-workspace **custom domains**, including status pages: `ResolveCustomDomain`, `BindCustomDomainSession`, and a domain handoff token (`WorkspaceDomainController.php:164-179`). Caddy on-demand TLS asks `/api/internal/tls-check`.

**Installer (self-hosted)**
- `routes/installer.php` uses its own middleware stack and `SendToInstaller`. It writes `.env` (a symlink into storage in Docker) and tests DB and mail connections.

**Per-workspace DB connections**
- External log stores are added at runtime.

**Imports**
- Dokploy bundles are decrypted with AES-GCM.

**Status pages**
- Public pages plus badge.svg, og.png, status.json, feed.atom, embed, and subscriptions with confirmation mail.

**Workflow engine**
- `app/Support/Workflows/WorkflowEngine.php`: graph cast with per-value encryption, AI agent steps, n8n steps, a 30 s tick.

**Edition switch**
- `SERVEROS_EDITION` (cloud or self-hosted, default self-hosted) switches:
  - routes (installer, license)
  - schedule entries
  - entitlements: `PlanEntitlements` vs `SelfHostedEntitlements` (`AppServiceProvider.php:71-73`)
  - the dashboard host
  - billing UI

## 9. Extensions seam

Source: `docs/extensions.md` and `app/Support/Extensions/Extensions.php`.

Packages (`vendor/serveroshq/*`) call the `Extensions` singleton from their provider's `boot()`.

**Route slots:** `WEB, WORKSPACE, API, ADMIN, SIGN_IN, MCP, SUBDOMAINS` (`Extensions.php:22-40`). Middleware slots: `WORKSPACE_SIGN_IN, WORKSPACE, WEB, WEB_END, PASSWORD_SIGN_IN`.

**Registration methods** (`Extensions.php` line numbers):
- Routes and middleware: `routes(slot, Closure)` :132, `addMiddleware` :149, `keepOnMainDomain` :190, `addAccountRoutes` :202.
- Navigation and settings: `addAdminNavItem` :213, `addNavItem` :311, `addSettingsItem` :316, `setUpgradeLink` :344.
- Auth: `addOAuthAudience` :164, `addSignInHooks` :271 (signInRoutes, refuseSocialSignIn, signedIn, challenged, signingOut, meetsTwoFactor, handoff, receiveHandoff), `addSignUpHooks` :282.
- Props: `addSharedProps` :255, `addPageProps(component, Closure)` :391, `addMemberProps` :408.
- Site and rendering: `setMarketingSite` :354 (React marketing root view and SSR), `addExceptionRenderer` :430, `addHeadTag` :538, `setPoweredByLink` :480.
- Audit and events: `addAuditTarget` :239, `addAccountEvent` :492.
- Other: `offLimitsWhileViewingAs` :376, `addInstallStat` :447, `addModelCasts` :506, `addToolGuard` :521.

**Container-bound interfaces** (defaults in `AppServiceProvider.php:71-81`):
- `Entitlements`: Plan or SelfHosted; panel-ee wraps it with LicenseEntitlements.
- `Billing`: NoBilling.
- `Prices`, `TrialCards`, `DocsSource`, `AgentHosting`.

**Other registries:**
- `IntegrationProviders::register`
- `ChatTargets::register`
- MCP tools through `config('mcp.groups')`
- events `DeployQueued`, `WorkspaceCreated`, `EmailUnsubscribed`
- Vue pages are found by the glob in `resources/js/lib/pages.ts` (including `vendor/serveroshq/*`); slots via `ExtensionSlot`

**Entitlements.** Always ask the workspace, never the plan: `$workspace->hasFeature()` / `limitOf()` (`app/Models/Workspace.php:411-424`).
- Plans (`app/Enums/Plan.php`): Essential, Pro, Business.
- Self-hosted community: StaffRoles, StatusPages and Automations, with limits from `config/serveros.php:65-76`.

## 10. Docker, CI and self-hosting

**`docker/self-hosted`**
- Dockerfile:
  - builds `serveros-gateway` (Rust) from the daemon repo
  - runs FrankenPHP php8.4 with bcmath, exif, gd, intl, opcache, pcntl, pdo_pgsql, redis, sockets and zip, plus git and openssh-client
  - npm build
  - strips `serveroshq/serveros.com`
- `entrypoint.sh` roles:
  - `web`: migrate, CA and gateway cert, storage:link, optimize, then frankenphp
  - `queue`, `scheduler` (`schedule:work`)
  - `gateway` on 8443
  - `gateway-certificate`
- `compose.yaml` services: web, queue, scheduler, gateway, cloudflared (tunnel profile), db (postgres:16), redis.
- Caddyfile: on-demand TLS asking `/api/internal/tls-check`.

**Other docker folders**
- `docker/dev`: Linux dev stack.
- `docker/daemon-local`: build the daemon and run a local gateway (macOS/Herd).
- `docker/test-node`: systemd Ubuntu fake VPS.

**`.github/workflows`**
- **ci.yml:** actionlint, zizmor and dependency-review, then tests on PHP 8.4 and 8.6 against postgres 16. The tests job runs npm build, Pint, PHPStan, vue-tsc, `vp check`, route cache, migrate on pgsql, and `php artisan test --parallel`.
- **release.yml:** daily auto-tag `v*` if CI on main passed.
- **self-hosted-image.yml:** on tags; adds panel-ee via COMPOSER_AUTH and builds `ghcr.io/serveroshq/panel` for amd64 and arm64.
- Also: cla, pr-ready, downloads-badge, scorecard.

**`docs/self-hosting.md`**
- Needs 2 CPU / 4 GB, an A record, and ports 80, 443 and 8443. Installs with a one-line curl into `/opt/serveros`.
- Required env: `SERVEROS_DOMAIN`, `ACME_EMAIL`, `APP_KEY`, `DB_PASSWORD`, `DAEMON_GATEWAY_SECRET`.
- Optional Cloudflare Tunnel.
- Upgrades with `serveros-panel upgrade` or the in-panel button.
- Nightly backups at 03:17, keeping 14 (`database.dump`, `storage.tar.gz`, `env`).

## 11. Frontend inventory

**Pages: 66 Vue files** in `resources/js/pages`.

| Folder | Count |
|---|---|
| workspace | 26 |
| workspace/settings | 15 |
| workspace/code | 3 |
| auth | 11 |
| settings | 3 |
| status | 2 |
| Dashboard, errors, install, themes, welcome, workspaces | 1 each |

- `pages.json` maps every page to its renderer and routes. Fortify view callbacks are mapped to Fortify's route names, and `Route::inertia` (action `Inertia\Controller`) by URI.
- Left unmapped:
  - `Dashboard` has no PHP reference (probably dead or package-only).
  - `errors/Error` comes from the exception handler (`app/Support/ErrorPage.php`).
  - `auth/GoogleSignInRequired` is rendered by the `RequireWorkspaceGoogleSignIn` middleware (`app/Http/Middleware/RequireWorkspaceGoogleSignIn.php:46`).
- The REST `/api/v1` routes (Closures in route:list) are mapped to their MCP tools in `api_v1.json` (162).

**Components:** about 500 `.vue` files under `resources/js/components` (about 580 including `.ts`).
- `components/ui` is shadcn-vue on **reka-ui** with cva. 22 primitives: alert, avatar, badge, breadcrumb, button, card, checkbox, collapsible, dialog, dropdown-menu, input, input-otp, label, navigation-menu, select, separator, sheet, sidebar, skeleton, sonner, spinner, tooltip.
- There are 22 composables (`resources/js/composables`).

**How forms post**

| Method | Usage |
|---|---|
| Inertia `useForm` | 70 uses in 30 files |
| `<Form>` | 26 files, 16 with the Wayfinder `.form()` variant |
| `router.post/put/patch/delete` | 77 / 20 / 5 / 44 |
| raw `fetch` | 94, for JSON endpoints, with CSRF from the meta tag |

There is no axios.

**Libraries**
- echarts (charts), marked + DOMPurify (markdown), highlight.js (SQL only), lucide icons, simple-icons, Solar icons via iconify, vue-sonner, `@vueuse/core`.
- No xterm, CodeMirror or Monaco.

**React**
- `package.json` has react, react-dom, `@inertiajs/react`, lucide-react, laravel-react-i18n, `@number-flow/react` and `@radix-ui/react-navigation-menu`, and `vite.config.ts` loads `@vitejs/plugin-react`.
- **Nothing in this repo imports them.** They exist for the private marketing package (`vendor/serveroshq/*/resources/js/marketing/*.tsx`; `vite.config.ts:329-335,504`).

**Node tests**
- `tests/js/*.test.mjs` (4) cover `lib/errors`, `file-browser-save`, `lib/formatting` and `lib/updatePicks`. They are not in CI.

## 12. Oracle notes

**Result:** `port/oracle/run.sh php artisan test --compact` gives **2789 passed, 0 failed, 0 skipped (31810 assertions)**. That covers 266 files and 2326 declared tests, with datasets expanded. It took about 192 s wall time, single process, on 2026-12-03. Per-case results are in `port/manifest/test_results.json`.

**Image:** `port/oracle/Dockerfile` builds php:8.4-cli-bookworm with:
- PHP extensions: bcmath, exif, gd, gmp, intl, pcntl, pdo_mysql, pdo_pgsql, pdo_sqlite, sockets, sodium, zip, redis
- composer
- node 22
- git, openssh-client, sqlite3, postgresql-client

**Entrypoint:** adds a passwd entry for the host uid. Without it, ssh-keygen refuses to run and 5 BackupsTest tests fail.

**Feature tests need `public/build`:** Inertia responses render the Vite manifest, so run `npm ci && npm run build` in the container first. The Wayfinder Vite plugin calls `php artisan`, which is why node is in the PHP image. Without the build, most Inertia tests fail with "Not a valid Inertia response".
