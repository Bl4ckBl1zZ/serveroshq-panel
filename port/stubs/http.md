# HTTP layer: what differs

Owner: the HTTP layer (`next/src/server/http`, `next/src/server/auth`, `next/src/server/policies`, `next/src/app`, `next/src/proxy.ts`).

## App middleware

All 27 app middleware are ported (`AuthenticateApiKey` by mcp-api; `EnsureInstalling` and
`SendToInstaller` by security-selfhosted). `stubs.ts` only keeps the `stub()` helper.

Ported in the slice: `ResolveCustomDomain`, `SendToCustomDomain`, `RecordWorkspaceVisit`,
`RequireWorkspaceTwoFactor`, `RequireWorkspaceGoogleSignIn` (`middleware/app/workspaceSignIn.ts`),
`TrackViewAs` (`middleware/app/TrackViewAs.ts`).

## Partly ported

- `AccountGuard`: real; `Extensions::offLimitsMessage` is `extensions().offLimitsMessage()` (empty until a package registers one).
- `RunPackageWebMiddleware`: real; package middleware comes from `extensions()` through `extensionMiddleware(slot)` (`http/extensionHooks.ts`).
- `HandleInertiaRequests` shared props (`next/src/server/http/shared.ts`) are all real (DashboardTheme, SetupGuide, GitHubAppSetupController::canManage, the Extensions nav/settings/upgrade/admin registries, custom-domain hosts). `staff.sales`: `can('viewSales')` is false unless a package defines it.
- Inertia version: `http/assetVersion.ts` (ASSET_URL, else INERTIA_ASSET_VERSION / NEXT_DEPLOYMENT_ID, else the build id).
- Page GETs: the proxy runs the kernel (`pageRender.ts` `runPage`), copies its cookies, headers and status onto `NextResponse.next()`, and parks the page for the render (`takePage`); `requirePage()` uses the parked page when the proxy's signed headers are present. So `XSRF-TOKEN`, the `workspace` cookie, controller cookies and a regenerated session id now reach the browser, and error statuses render `errors/Error`. Still lost: anything set when the render runs the kernel itself (prefetches, or no parked page because the proxy and the render ran in different processes).
- Method spoofing: `Request` applies `_method` (body, then query) and `X-HTTP-Method-Override` to a POST like Symfony's `getMethod()`; `realMethod` keeps what was sent. An override that isn't all letters keeps POST (Symfony throws, Laravel answers 404).
- `classify()` (proxy) matches a GET against the URL `ResolveCustomDomain` rewrites it to (`routedUrl`), and every browser navigation takes the page path (`runPage`), so a custom-domain page or a non-page route (a download, JSON) gets the kernel's own answer.

## Policies

- `next/src/server/policies/workspaceAccess.ts` goes through the Workspace model's `hasMember/roleOf/allows/permissionsOf`, custom roles included.

## Framework pieces not ported

- `Laravel\Sentinel\Http\Middleware\SentinelMiddleware:pulse` is ported (`middleware/framework/Sentinel.ts`); "came through a trusted proxy" is read as TrustProxies having changed the client address. Livewire's route middleware went with Livewire's routes (port/STUBS.md, Platform).
- `HandlePrecognitiveRequests`, `AuthenticateSession` (`auth.session`), `AuthenticateWithBasicAuth`, `SetCacheHeaders`, `EncryptHistoryMiddleware`: no route uses them; they resolve to `notPorted` pass-throughs.
- Session drivers: `database`, `file`, `redis` and the other cache-based ones (`SESSION_STORE`), `array`. `cookie` and session blocking (`->block()`) are not ported: nothing in config, `.env.example` or the Docker files selects `cookie`, and no route calls `->block()`.
- `TrustProxies` trusts nobody unless `TrustProxies.at([...])` is called (Laravel's default). The client address comes from the right-most `X-Forwarded-For` entry; Next.js only sets that header when it is missing, so run the app behind a reverse proxy that sets/appends it, or a client can choose its own address.
- Auth events: `bootHttp()` imports `@/server/events`, so the route handler and pages dispatch the guard's events to the app's listeners. `Authenticated` from `setUser()` is dispatched without being awaited.
- `$request->validate()` is `req.validate(rules, messages?, attributes?)` (and `validateWithBag`) on `Request`.
