# Stubs and gaps: Http client, daemon gateway client, daemon CA, test fakes

Owned paths: `next/src/server/httpClient/**`, `next/src/server/support/DaemonGatewayClient.ts`,
`next/src/server/support/DaemonCertificateAuthority.ts`, `next/src/server/support/daemon/**`,
`next/src/server/console/commands/DaemonCa.ts`, `next/tests/Support/**`, `next/tests/Unit/HttpClient/**`,
`next/tests/Unit/Daemon/**`, `next/tests/fixtures/daemon/**`.

## Notes for other owners

- **Sleep facade** (`laravel/sleep.ts`, bound as `sleep`): Http `retry()` backoff and Proxmox's
  wait sleep through `Sleep.usleep()`, so `Sleep.fake()` / `Sleep.assertSleptTimes(n)` count them as
  Laravel's do.
- **Harness**: `app.forgetInstances()` between tests already drops the Http fakes. Code that only wants to
  reset Http can call `resetHttpFakes()` from `@/server/httpClient`.

## Http client: what differs from Laravel + Guzzle

Implemented on node:http/https, not fetch, so `withOptions()` is honoured: `allow_redirects`, `timeout`,
`connect_timeout`, `verify` (false or a CA bundle path), `curl: { [CURLOPT_RESOLVE]: ['host:port:ip'] }`
(the SSRF pin of PinnedAddress, monitors, registries...), `stream_context.ssl.peer_fingerprint.sha256`
(Proxmox), `progress`, `stream`, `sink`, `decode_content`, and the proxy environment
(`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY` as Guzzle reads them; HTTPS tunnels with
CONNECT and keeps the pinned address). Not done (no app code uses these):

- `curl` options other than `CURLOPT_RESOLVE` are ignored.
- `withDigestAuth()` / NTLM are stored but not applied (only basic auth is). No app code uses them.
- Guzzle's per-request cookie jar (cookies set by a redirect hop sent on the next hop) is not kept;
  `withCookies($cookies, $domain)` sends a `Cookie` header to that domain.
- No `Expect: 100-Continue`, no HTTP/2.
- Laravel's Http events (`RequestSending`, `ResponseReceived`, `ConnectionFailed`) are not dispatched; no app
  code listens to them.
- `Http::async()` / promise chaining is not ported; `Http.pool()` is (results keyed like Laravel, but a JS
  object lists numeric keys before named ones).
- `handlerStats()` only has `total_time`. `Response::resource()`, `fluent()`, `dump()/dd()` are not ported;
  `toPsrResponse()->getBody()` streaming is `response.stream()` (with `withOptions({ stream: true })`).
- Connection errors carry curl's wording and codes (6 resolve, 7 refused/unreachable, 28 timeouts,
  35 TLS handshake, 52 empty reply, 55/56 send/recv, 60 certificate), mapped from Node's error codes; the
  text after the code is close to curl's, not identical in every case.
- Request/Response middleware get the client `Request` (PSR-style `withHeader()`...) and `Response` objects,
  not PSR-7 messages.
- PHP's `$request['key']` is `request.data().key` (or `request.get('a.b')`), `$response['key']` is
  `response.json('key')`; `Http::recorded()` returns an array of `[request, response | null]`, not a Collection.
- JSON request bodies are PHP `json_encode` output (`\/`, `é`). An empty JS object `{}` encodes as `{}`
  where PHP's empty array encodes as `[]`; `post(url)` with no data sends `[]` like Laravel.

## DaemonGatewayClient

Complete port. Takes anything with a `uid` (a Machine model). Methods are async.

## Daemon CA

Complete port (`DaemonCertificateAuthority`, `daemon:ca init|issue-server`). Interop with PHP proven by
`next/tests/fixtures/daemon/verify-php.sh` (output committed as `oracle-verification.txt`). Kept as PHP has it:

- Names: `openssl_csr_new` adds openssl.cnf's `[req_distinguished_name]` defaults after the CN, so the CA is
  `CN=ServerOS daemon CA, C=AU, ST=Some-State, O=Internet Widgits Pty Ltd` (production image is Debian
  bookworm, same defaults); the port writes exactly that.
- No subject/authority key identifiers (PHP's configs list none), so `openssl verify -x509_strict` rejects
  PHP's certificates and the port's alike; plain verification, rustls-style mTLS and PHP all accept them.
- `issue-server` with a missing CA certificate (but a present key) is an uncaught error, as PHP's
  `file_get_contents` without `@` is an ErrorException rather than a RuntimeException.

## Test fakes (next/tests/Support)

All 24 `tests/Support/*.php` are ported with the same class names, public API and canned payloads, each with
a smoke test beside it, plus `FakeGateway.ts` (the inline gateway fakes of the PHP tests) and `Daemon.ts`
(`daemonCsr()`, `x509Parse()`, `runDaemonCa()`).

- Local copies until the app classes are ported (then import those instead):
  `support/AwsSigner.ts` (app/Support/Integrations/Aws/AwsSigner.php, FakeAws checks SigV4 with it) and
  `support/OVHcloudClient.ts` (`OVHcloudClient::signature()` only).
- `FakeProxmox.guests` is a Map keyed by vmid (`$fake->guests[101]` is `fake.guests.get(101)`), because a JS
  object would reorder integer keys.
- `BareWorkspacePaths` runs on the TS route registry (`allRoutes()`, `isWorkspaceRoute()`); the frontend it
  scans is `next/src/ui` instead of `resources/js`.
