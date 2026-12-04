# Domain notes

What each domain owner wrote while porting: what was checked against Laravel, small
differences, and which tests cover it. Moved here from STUBS.md, which now lists only open
gaps. Nothing in this file is a runtime gap; where a note says "stub", the code is real now.

## Pest tests

Every one of the 2789 cases is ported and passes; all 266 files are complete. Per-file
status: `node port/scripts/parity.mjs --all`. Nothing is `test.todo`, and no helper turns a
case into one any more (`tests/Support/logs/ported.ts`, the last gate, is gone).

- Tags' migration case (the last `test.todo`) passes: `migrate` and `migrate:rollback` are
  artisan commands now (`console/framework.ts`) over Laravel's `migrations` table, and
  `2027_01_01_000000_create_tags` is ported with its down() (`db/laravelMigrations`). The
  schema helpers it uses (`db/migrations/alter.ts`: create, add and drop columns,
  `dropConstrainedForeignId`, `hasTable`, `hasColumn`) rebuild a SQLite table the way
  Laravel does. Checked on PostgreSQL 17 and MySQL 8.4 too: rollback, migrate, rollback,
  migrate leaves the baseline's schema (`tests/Unit/Console/Migrate.test.ts` checks SQLite).
  Only Laravel migrations ported with a down() roll back; `migrate:rollback` refuses the rest
  before changing anything. `npm run migrate` (db/cli.ts) still runs the port's own
  migrations alone.
- The 24 integration cases that waited on IntegrationAccountController (ProxmoxServers 11,
  OVHcloudServers 4, AwsServers 2, HetznerServers 1, Slack 3, Discord 3) and ComposeDeploy 1
  (`ServiceTemplates/TemplateGuide` is ported now) pass (integrations-todos). The gates that
  turned cases into `test.todo` until another domain landed (LogSkip, Monitors, Maintenance,
  TelegramAlerts, AppReleases) are plain `test` now, so a regression fails instead of hiding.
- The wave 4 integrator ported 92 cases whose blockers had landed (N8n, SiteSwitches, Logs,
  Groups, Activity, ViewAsAudit, AnySiteTraffic, ExistingSitesTraffic, MachineFiles,
  MachineReadings, SiteTraffic, AppLimits, AppPageDeploy, RepositoryInspect, DeployJobs,
  AppDomainChange, NoPlan, Api, HelpAndSettings, MailDiagnostics, AuditCoverage, McpSettings,
  Integrations, CustomDomains, SavedViews, Tags, WorkspaceAddress, DeployDialog, TelegramBot,
  IntegrationAccounts, Vultr, DigitalOcean, and the five whose bodies were already written).
- Still throwing in code the slice reaches: `ServiceTemplateCatalog` with a template directory,
  the password broker's cache token repository (`auth.passwords.*.driver = cache`).

## Frontend (`next/src/ui`, port/PORTING_GUIDE.md §11)

- **Pages**: every Inertia page is ported; `workspace/Backups` was the last (monitors-logs).
  `Dashboard` and `workspace/Fixes` are ported (slice-leftovers;
  Fixes compared with the Vue page in light and dark; no route renders `Dashboard`, the
  starter kit's placeholder). ui-machine-panels' two pages (`workspace/MachineSettings`,
  `workspace/SshAccessApproval`) and all 54 of its components are ported (see "UI: machine
  panels" below), as are ui-apps-services' (`workspace/Services`, `workspace/ServiceShow` and
  their components). A registered page whose imports don't resolve breaks every route
  in dev (Turbopack fails the whole graph): register a page only once its imports exist.
- **Client**: `@inertiajs/react` 3.8 runs the visits (history, partial reloads, deferred
  props, polling), not `router.refresh()` and per-route `page.tsx`. Its router is on
  `window.__inertiaRouter` for debugging. `src/ui/app/history.ts` wraps
  `pushState`/`replaceState` before Inertia and Next patch them: an entry with an Inertia page
  is marked `__NA` and carries no Next router tree, so Back and Forward (after a reload too)
  are Inertia's, with no RSC request. Every write goes through it, MachineShow's tab URL too.
- **Analytics and Sentry** are ported (`lib/analytics.ts`, `lib/consent.ts`,
  `lib/analyticsPrivacy.ts`, `lib/errorTracking.ts`, started in `app/boot.ts`). The `VITE_*`
  variables are read on the server at render time (`lib/clientEnv.ts`), not baked in at build.
  The panel never had a consent banner of its own (only the cookie, its events and
  `openCookieSettings()`); a package's site shows one. Not ported: `AuthCardLayout` /
  `AuthSimpleLayout` / `AuthSplitLayout` (unused).
- **Package UI**: a package's UI entry calls `registerPackage()` (`src/ui/packageRegistry.ts`)
  and is listed in `src/ui/packages.ts`; `packageModules(kind)` and the page lookup
  (`pages/resolve.tsx`, the panel's page wins) read it. No package is listed in this repo.
- **Server Sentry**: `support/Sentry/SentryReporter.ts` starts @sentry/node when
  SENTRY_LARAVEL_DSN / SENTRY_DSN is set (HTTP boot and the worker; not `npm run artisan`);
  report() and the kernel's 500s reach it, cleaned by Scrub. No tracing or Sentry logs.
- **Hydration**: page-header actions, the custom sidebar, clock-dependent text and
  values from `localStorage` appear after hydration (they can't be known on the server).
- **Assets**: fonts and images are copied into `next/public` (duplicates of `public/`).
- **Build**: `NEXT_SKIP_TYPECHECK=1` skips the type check in `next build` (for when
  another area's work in progress doesn't type-check); CI must not set it.
- **e2e**: `npm run e2e` (Playwright, `next/e2e`) builds if needed, serves a fresh SQLite
  file seeded by `npm run seed` plus `e2e/fixtures.ts`. Routes that answer 501 show up as
  "not ported" annotations, not failures. 44/44 pass after wave 4 (`E2E_PORT` picks the port).
  `/acme/assistant/models` answered 500 under `next dev` when the route handler's bundle had
  another copy of the `Workspace` class (`instanceof Workspace` failed in `Ai/AiProviders.ts`
  and `Ai/AiFeatures.ts`); they read the id without `instanceof` now (slice-leftovers). Other
  `instanceof <Model>` checks may hit the same in dev.
- **Shared components (ui-shared)**: all 78 files are ported. Still no page imports these
  directly, so they are only type-checked and linted: `admin/AdminTable`, `dash/LogoStack`,
  `machines/AppVariablesDialog`, `machines/settings/{FieldSelect,SettingsRow}`,
  `status/StatusPill`, `workspace/ThemePreview`. Mounted by wave 2 pages: `home/MachineConnector`
  (SetupGuide), `workspace/{CssEditor,ThemeSplitPreview}` (settings/Theme, themes/Show),
  `workspace/PlanLock` (settings/Security), `workspace/settings/SettingsItemRow` (Help),
  `monitors/AlertsDialog` (Integrations); and, on pages whose loaders are ported now but which
  haven't been compared in a browser, `integrations/AiModelChoices` (settings/Mcp),
  `machines/PolicySends` (MachinePolicies, Welcome), `status/EmbedOptions` (settings/StatusPage). The domain that adds the first page using one should
  check it against the Vue page. `e2e/specs/ui-shared.spec.ts` covers the services table
  and group dialog (`e2e/fixtures.ts` gives web-01 a discovery scan).

## UI: integrations and onboarding (owner: ui-integrations-onboarding)

- **Loaders ported now, pages not yet seen in a browser**: `workspace/IntegrationShow`
  (IntegrationAccountController@show, integrations-devnet) and `install/Install` (InstallController,
  security-selfhosted); Pest covers their props (IntegrationAccounts, Vultr, DigitalOcean, N8n).
  `workspaces/Index` has its loader now (WorkspaceIndexController, workspace-team) but
  hasn't been compared with the Vue page in a browser yet. Check each against the Vue page
  once its controller lands. The account-page components IntegrationShow mounts
  (`components/integrations/*`: CreateServerDialog, ImportServerDialog, CloudRegions,
  CloudflareZones, GitLabProjects, TailscaleDevices, DockerHubAccount, BackupBuckets,
  AiAccount, N8nAccount, ChatAccount, GrafanaAccount, IncidentRouting, OpenIncidents,
  SentryApps, IntegrationEventList) are in the same state.
- **Seen in a browser and matched against the Laravel oracle**
  (`e2e/specs/ui-integrations-onboarding.spec.ts`, `port/screenshots/ui-integrations-onboarding/`):
  `workspace/Help`, `workspace/SetupGuide` with McpDialog (terms, accept, setup step),
  `themes/Show` (signed in and out), `welcome/Welcome` (step 1 answered),
  `workspace/Integrations` with ConnectDialog (Cloudflare), `workspace/SlackLink` (expired
  link), `errors/Error` (404). The welcome's later steps aren't driven by the spec yet
  (WorkspaceWelcomeController is ported now, workspace-team). One known difference: React's
  `autoFocus` focuses ConnectDialog's first field when it opens; Vue's `autofocus` attribute
  doesn't, so the Laravel shot has no focus ring there.
- **Package slots**: Help's package slots come from `packageModules('slots/workspace/Help')`,
  which is empty until a package registers one.

## UI: workspace settings (owner: ui-settings)

- **All 15 `workspace/settings/*` pages and their 9 components are ported** and registered
  (`src/ui/pages/registry/workspaceSettings.ts`).
- **Loaders**: all are ported now, `General` and `Profile` included (security-selfhosted) and
  `GitHubApp` (projects-code); HelpAndSettings' "every settings page still opens" covers all 11.
  `General`, `Profile` and `GitHubApp` haven't been compared with the Vue pages in a browser. The loaders of `Domains` (WorkspaceDomainController, workspace-team), `LogStorage`
  (WorkspaceLogStoreController, monitors-logs), `MachinePolicies` (WorkspaceMachinePolicyController,
  machines) and `StatusPage` (WorkspaceStatusPageController, monitors-logs) are ported now; those
  pages haven't been compared with the Vue pages in a browser yet.

  `Mcp` loads now (`WorkspaceAiController::props` is real, workflows-ai). The components that only these pages mount are type-checked and linted only:
  `machines/PolicySwitches` and `workspace/{MailHealthTile,PanelBackupsTile,PanelHealthTile,PanelUpdateTile,ShellCommand,SupportBundleTile,VerifiedDomains}`.
  Check each against the Vue page once its controller lands.
- **Seen in a browser** (`e2e/specs/ui-settings.spec.ts`, compared with the Laravel app):
  `Tags`, `Api`, `Members`, `Theme`, `Security`, `Appearance`, `CommunityLicense`.
  The spec passes in the full `npm run e2e` run (`serve.mjs`, `next start`); it signs in once
  per file (storageState) because of the login throttle. The oracle's tags shots have one more row (a tag left by an earlier run);
  the rest of each pair matches apart from the dev indicator.
- **Members' package slot** comes from `packageModules('slots/workspace/settings/Members')`,
  which is empty until a package registers one.

## UI: machine panels (owner: ui-machine-panels)

- **All 54 files are ported**: the machine page's tabs and panels the slice's MachineShow mounts,
  the two pages `workspace/MachineSettings` and `workspace/SshAccessApproval` (registered in
  `src/ui/pages/registry/machineShow.ts`) and the settings trays they use
  (`machines/settings/{MachineHead,MachineDetails,SettingsRail,LogRulesCard,StatusPageSettings}`,
  `machines/{TrafficSettings,TunnelSettings,TailnetTray}`, `machines/server/CloudServerTray`,
  `integrations/TailnetCommands`).
- **Seen in the browser**: the loaders (`MachineSettingsController@show`,
  `MachineSshAccessController@show`) are the machines domain's and are ported, so
  `e2e/specs/ui-machine-panels.spec.ts` loads `/acme/machines/1/settings`, `/settings/status` and
  `/access/99` (a request the spec adds to the e2e database and removes) with server render and
  hydration; next to the Laravel app on the same data the screenshots match
  (`port/screenshots/ui-machine-panels/`; 14 differs only in the APP_URL port of the status page
  address). Data the e2e database lacks (log rules, a status page with services, a cloud server,
  a tailnet, a tunnel, another member's request) is shown by answering the Inertia visit with
  PHP's props (fixtures from `port/oracle/probes/MachinePanelsProbeTest.php` in
  `next/tests/fixtures/ui-machine-panels/`); the autosave PATCH/PUT, approve and the tailnet
  commands are caught there and checked, not sent. Run against `next dev` only, not `next start`.
  The laravel-* shots predate the switch to direct loads (oracle not re-run): next-15 has no
  "Setup guide" item because `/settings/{tab}` has no route name in Laravel either, so
  `setupStepsLeft` is null after a full load of `/settings/status` (same in both apps).
  Once in three runs the terminal tab logged "flushSync was called from inside a lifecycle
  method" (React, from `@inertiajs/react` or Radix, not from this domain's code; not seen in the
  next six runs).
  The writes these pages make (`MachineSettingsController` update/policy/logSkip/statusPage/icon,
  traffic, tunnel, tailnet, collected data, ssh approve/decline) are the machines and integrations
  domains' routes.
- **Mounted by `workspace/Updates`** (ported by ui-observability) **and `workspace/Backups`**
  (ported by monitors-logs): `machines/{MachinesTable,MachineRow,MachineGroupRow,EnvironmentBadge,InstallingBadge,
  SetupBadge,ProviderName}`.
  `MachinesTable` takes `v-model:selected` as `selected` + `onSelectedChange` and the `#empty`
  slot as `empty`.
- **Shared change**: `tags/TagPicker` takes `className` (Vue's class fallthrough; MachineDetails
  passes `justify-end`).

## UI: apps and services (owner: ui-apps-services)

- **Ported**: the pages `workspace/Services` and `workspace/ServiceShow` (registered in
  `src/ui/pages/registry/workspace.ts`), `components/apps/*` (deploy menu, status, history, job
  log, auto deploy, build settings, environment, scaling, schedules), `components/service/*`,
  `components/services/*`, `machines/{TimeSeriesChart,AppLimitsDialog,AppSiteDialog,
  CloneServiceDialog,DatabaseBrowser,SiteTraffic,ExistingSitesTraffic,TrafficFileDialog,
  TrafficTimingDialog}` and `workspace/ContainerConfig`.
- **Loaders ported now** (services-scaling): `ServiceController@index` (`workspace/Services`) and
  `MachineServiceController@show` (`workspace/ServiceShow`). The e2e spec still renders the pages
  from fixtures, and answers their own JSON calls 501 itself (the e2e seed has no machine with the
  fixtures' services; the real action answered 404 and failed the spec). The
  JSON and write routes the pages call (service action, log lines, rename, hide, logs mute, icon,
  database browser, apps/* deploy settings, traffic, domain check) are the machines and apps
  domains' routes. `e2e/specs/ui-apps-services.spec.ts` renders both pages by answering their
  Inertia visit with PHP's props (fixtures from `port/oracle/probes/AppsServicesProbeTest.php` in
  `next/tests/fixtures/ui-apps-services/`: the list, a container, a systemd service and an app
  whose first deploy failed, with its deferred props) and checks the tabs, the path they write,
  a deep link, the actions menu and the rename dialog (`port/screenshots/ui-apps-services/`).
  Still to do: seed those services and visit the pages directly.
- **Shared change**: client `route()` (`src/ui/lib/route.ts`) leaves `:` and `@` unencoded in path
  parameters, as Laravel's RouteUrlGenerator does. With `%3A`, the dispatcher answered 404 for
  `/machines/1/services/docker%3Aabc/actions` (it matches the path before decoding it, unlike
  Laravel), and the service page's tabs didn't match the address Laravel's links give.
- **SQL highlighting** in DatabaseBrowser uses `highlight.js` (core + sql), as the Vue page did;
  its colours are the `.sql-highlight` block in `src/ui/styles/components.css`.

## MCP and the API (owner: mcp-api)

- **Ported**: the MCP core (`mcp/{McpServer,Tool,Schema,ToolRegistry,ToolGroup,McpContext,Present,Scopes,ToolError}.ts`,
  `mcp/Support/RemoteImage.ts`), MCP OAuth 2.1 (`support/Mcp/*`, `controllers/Mcp/OAuth*`), the server card,
  the install MCP on the main domain (`mcp/Install/*`, `controllers/Mcp/InstallMcpController.ts`), `McpUsage`,
  `/api/v1` (`api/{ApiRoutes,ApiRunner,OpenApi}.ts`, `controllers/Api/V1/ApiController.ts`, `AuthenticateApiKey`),
  `WorkspaceMcpController` and `WorkspaceApiController`, and the Workspace and Theme tool groups (8 tools).
  All 42 of the domain's routes have handlers.
- **Tool groups of other domains**: a group counts once it is listed in `mcp/tools/index.ts`
  (`config('mcp.groups')` holds PHP class names; unlisted groups are skipped). An `api/v1`
  route whose tool isn't registered answers 501 (`apiV1Tool.ts` `toolPorted`, read by `handlers.ts`).
- **Stubs made for workflows-ai**: `WorkspaceAiController.props` and `support/Ai/AiFeatures.props`
  are real now; `settings/mcp` loads.
- **`RemoteImage::fetch`** returns the picture as an in-memory upload (PHP writes a temp file) and
  checks it by signature and size (PHP asks `getimagesizefromstring`).
- **`InstallChecks`' real lookups**: `gethostbynamel` is `dns.lookup` (IPv4, every answer) plus
  `resolve6`; the port check is a 3 second `net.connect` (refused = closed, else blocked).
- **DashboardTheme test**: the `<style id="workspace-theme">` and `data-theme-appearance` checks run on
  what `src/app/layout.tsx` renders from the page's `workspaceTheme` prop (the handler's HTML shell has neither).
- **Tests left as `test.todo`**: none. ApiTest 2 and AuditCoverageTest 1 run now that the
  StatusPage and Backup tool groups and Backup controllers are ported (monitors-logs). The other
  ApiTest 3, AuditCoverageTest 2 and McpSettingsTest 3 were ported by the wave 4 integrator.
  McpUsageTest and OAuthTest are complete. WorkspaceToolsTest is complete (`Activity::system` writes the entry before
  WorkflowEvents, real now).

## Platform (owner: platform)

- **Pulse is ported natively** (`next/src/server/support/Pulse`, owner: pulse): the recorders
  config/pulse.php turns on write the same `pulse_entries`/`pulse_aggregates`/`pulse_values` rows
  as PHP (checked against `port/oracle/probes/PulseProbeTest.php`), `admin/pulse` is the React
  page `admin/Pulse` with the same nine cards behind the same `pulse` group (Sentinel, auth,
  verified, StaffTwoFactor, Gate `viewPulse`), and `pulse:check` exists (nothing schedules it,
  as in PHP). What differs:
  - **Livewire's 9 routes are gone from the registry** (`livewire-05269610/*`: update, scripts,
    styles, file upload and preview; left out by `scripts/gen-routes.ts`). Livewire is a PHP
    component runtime with no JS counterpart, and Pulse's dashboard was its only user: the React
    page polls `admin/pulse` itself with Inertia partial reloads, so nothing calls them.
  - Exception and slow query locations name the TypeScript file and line, not a PHP file.
  - A slow request's time runs to the end of the kernel's work, not to `terminate`.
  - Only the `storage` and `null` ingest drivers (no `redis`); no `pulse:work`, `pulse:restart`,
    `pulse:clear`; no `IsolatedBeat` (no recorder listens to it).
- **Pages**: `workspace/Activity` is a React page now (ui-observability registry)
  (`workspace/settings/{Tags,Theme,CommunityLicense}`, `workspace/{SetupGuide,Help}` and
  `themes/Show` are React pages now: ui-settings, ui-integrations-onboarding).
- **Stubs this domain made for later waves** (each throws `NotPortedError` past what is noted):
  `support/Monitors/MonitorAlerts.ts` (integrations-core; now ported),
  `support/Mcp/{OAuthAudience,WorkspaceAudience}.ts` and `mcp/{McpContext,Tool}.ts` (mcp-api; now ported).
  None of these is a stub any more.
- **CSV export** (`ActivityController@export`) builds the whole file before answering instead
  of streaming 500 rows at a time; the content is the same.
- **`ThemeCss::problem`**: a JS string can't hold invalid UTF-8, so the "isn't valid UTF-8"
  answer only comes for lone surrogates.
- **`DashboardTheme::addImageData`** checks the image by its signature (PNG, JPEG, GIF, WebP,
  AVIF) where PHP asks `getimagesizefromstring`.
- **Checked against PHP**: `ActivityLine::describe`/`compact` (every action, nine meta variants,
  with and without a person and a subject) and `ThemeBuilder::build` (three palettes) match the
  oracle (`port/oracle/probes/PlatformActivityLineProbeTest.php`, fixture
  `next/tests/fixtures/platform/activity_lines.json`, test `tests/Unit/Platform/ActivityLine.test.ts`).
- **`App\Support\Brand`** is ported (`support/Brand.ts`); impersonation lives in
  `http/impersonation.ts`.
- **`CachedSsrGateway`** has no counterpart: Next renders the pages itself, there is no SSR gateway.
- **`Dev*` console commands** are registered by their owners (fleet-core, workflows-ai); this
  domain made no stubs for them.
- **Tests left as `test.todo`**: none. Extensions 1 runs now that BackupController@index is
  ported (monitors-logs). The others that waited on later waves (Activity 2, Groups 3, HelpAndSettings 9, WorkspaceAddress 1,
  SavedViews 1) were ported by the wave 4 integrator. AdminNav, AccountEvents, ActivityFilters, SelfHostedEdition and
  ReservedSlugs are complete.

## Fleet core: daemon, gateway, jobs, health (owner: fleet-core)

All 17 routes have handlers (enrol, gateway hello/closed/ingest, releases, console lock,
connect, install script, jobs show/retry/abandon, search). Commands `daemon:push-update`,
`daemon:release`, `daemon:sync-releases`, `dev:daemon`, `dev:node` are registered.

- **Tests**: NoPlan 1 and DaemonConnect 1 run now (wave 4 integrator); nothing is `test.todo`.
- **Stubs made by fleet-core at their owners' paths** (guard ported, the rest throws
  `NotPortedError`): `jobs/PointCloudflareDomains` (afterJob guard: no connected Cloudflare
  account), `jobs/SyncGitLabHooks`, `Backups/BackupRunner` (real now, monitors-logs), `Databases/DatabaseConsole`, `Deploys/AppScaling` (forJob guard) (these two real now, services-scaling), `Fixes/FixRunner`,
  `Images/ImageUpdates`, `GitLab/GitLabHooks`, `GitLab/GitLabRepositories` (find guard),
  `Sentry/SentryReleases` (guards), `Projects/ProjectData`, `Projects/ProjectLinks`,
  `Projects/ProjectNetwork` (these three real now, projects-code), `Workflows/WorkflowEngine`, `Workflows/WorkflowEvents` (dispatch
  guards). All are real now (`Fixes/FixRunner` and the workflow ones: workflows-ai). A finished job's follow-ups (`afterJob` chain in the gateway) reach these; with
  nothing connected they do what PHP does. Real now (no longer stubs): `Deploys/{AppDatabase,
  AppLimits,BuildSettings}`, `Logs/LogIngest`, `Machines/DaemonUpdateNotices`,
  `Traffic/TrafficSwitch`, `Slack/SlackChat`, `PackageUpdates::ingest`, `GitHubApp::tokenFor`,
  and (integrations-devnet) `jobs/PointCloudflareDomains`, `jobs/SyncGitLabHooks`,
  `GitLab/GitLabHooks`, `GitLab/GitLabRepositories`, `Sentry/SentryReleases`, and
  (security-selfhosted) `Images/ImageUpdates`.
- **Same-wave services**: `CloudServers::claim` (enrol) and `IntegrationProviders::find`
  (connect options) are called directly through the container now (`support/daemon/seam.ts` is
  gone). The health watchers reach MonitorAlerts and IncidentRouter through
  `support/Health/alerts.ts` (container lookup, so a test can bind a fake; both are ported).
- **`StatusReport`** is complete, and rendered by the status page routes (PublicStatusController,
  monitors-logs).

## Machines (owner: machines)

All the domain's routes have handlers. The Machine MCP group, the job ClearMachineData and the
commands `updates:tick` and `machines:watch` are ported and registered. (This section was lost
in a concurrent edit during wave 3 and rebuilt by the integrator from the domain's report.)

- **`UpdatesController`** is ported (security-selfhosted).
- **Tests left as `test.todo`**: none. HetznerServers' Check again case passes
  (integrations-todos); MachineFiles 1, MachineReadings 1 and SecurityScan 1 were ported by the
  wave 4 integrator.

## Integrations cloud: server providers (owner: integrations-cloud)

Hetzner, DigitalOcean, Vultr, AWS (`AwsClient`, `AwsSigner`, `AwsRegions`, `AwsPrices`),
OVHcloud and Proxmox clients and providers are full ports at their stubs' paths; PHP
built-ins they share are in `Integrations/cloud.ts`. No routes of their own.

- **Tests left as `test.todo`**: none. The connect and account page cases (Aws 2, OVHcloud 4,
  Proxmox 11) pass (integrations-todos); IntegrationAccounts 9, DigitalOcean 2 and Vultr 2 were
  ported by the wave 4 integrator. Proxmox's provider side also runs in
  `tests/Unit/Integrations/CloudProxmox.test.ts`.
- **Server actions on a machine** (Aws 7, DigitalOcean 7, Vultr 6, OVHcloud 10, Proxmox 5)
  pass now that MachineServerController is ported (machines).
- **Deviations**: OVHcloud reads its clock delta and Proxmox resolves its host in `send()`
  (async) where PHP does it in `request()`; same one lookup per call. Proxmox's pinned
  certificate goes through the transport's `stream_context.ssl.peer_fingerprint` (no
  StreamHandler swap). `Sleep::for(1)->second()` in Proxmox's task wait uses the `sleep`
  binding (`usleep`) like Http retries.
- **Wire note for integrations-core**: `ServerType.toArray()` gives an empty `prices` as `{}`;
  PHP's json_encode sends `[]`. (The same gap in `WorkspaceIntegrations.props()`'s `providers`
  for someone who may connect nothing is fixed: it sends `[]`.)

## Integrations core: chat, incidents, cloud servers (owner: integrations-core)

All 25 routes have handlers (Integrations page, Slack/Discord/Telegram webhooks and
interactions, Slack link page, chat channels and codes, OAuth connect, incident routing,
cloud server create/options/regions/operations). Jobs `AdvanceIntegrationOperation`,
`DeliverIntegrationEvent`, `HandleSlackRequest` and the command `integrations:incidents`
(every minute) are ported. Slack, Discord, Teams, PagerDuty and Linear providers are full.

- **Tests left as `test.todo`**: none. SlackTest 3 and DiscordTest 3 (account page, OAuth,
  revoked token, disconnect, Check again) pass (integrations-todos). IntegrationsTest 2 and
  TelegramBotTest 1 are ported (wave 4 integrator).
- **Provider stubs**: none. Backblaze and R2 are real (monitors-logs). The AI
  providers and `Ai/AiAccounts` are real (workflows-ai).
- **Stubs at their owners' paths**: real now: `Ai/AiAccounts` (workflows-ai), `StatusPages/StatusSubscriptions`
  (monitors-logs), `AppVersionController`, `Deploys/AppVersions`,
  `mcp/tools/Deploy/{Deploys,RefResolver}`, `Traffic/SiteTraffic` (apps-deploy),
  `MaintenanceController` (machines).
- **Ported for later domains, no route of ours reaches them**: `PinnedAddress` (n8n,
  OpenBao), `Incidents/AccountPage` (IntegrationAccountController), `Monitors/MonitorSettings`
  and `Monitors/MonitorReport` (MonitorController, MCP monitor tools).
- **`Integration::provider()`** is `integrationProvider()` (provider() would shadow the
  column). It resolves `App\Support\Integrations\IntegrationProviders` from the container,
  bound when that module loads: `http/boot.ts` imports it, and code that runs outside a
  request (jobs, commands, tests) imports it for its side effect.
- **ORM gap fixed** (integrator): `whereIn/whereNotIn/where(column, op, Model.query()...select('x'))`
  now keeps the subquery's columns (`Builder.toSubquery()`, test in `tests/Unit/Models/Queries.test.ts`).
  `WorkspaceIntegrations::storage` still reads the ids first; that works and can stay.

## Integrations: network and developer tools (owner: integrations-devnet)

All 35 routes have handlers (IntegrationAccountController, Cloudflare domains, Tailnet,
Docker Hub and its webhook, GitLab repositories and webhook, Grafana, n8n and its callback,
AppSentry). Cloudflare, Tailscale, OpenBao, GitLab, Docker Hub, Grafana, Sentry and n8n
providers are full; jobs AdvanceTailnetChange, PointCloudflareDomains, PushGrafanaMetrics,
RunN8nWorkflow, SyncGitLabHooks, the listener PointDomainsAtCloudflare and the command
`integrations:metrics` (every minute) are ported.

- **`WorkflowEngine::finishStep`** is real (workflows-ai); `N8nStep.finishStep()` calls it
  directly now, and all 21 N8nTest cases pass (the 8 that waited on it were ported by the
  wave 4 integrator).
- **Deviations**: GitLab, n8n, Grafana and OpenBao clients pin the address in `send()` (async
  HostResolver) where PHP does it in `request()`. Grafana has no Pest file of its own; its
  account page runs through IntegrationAccountController.
- **Unblocked for other owners**: IntegrationAccountController is real; the cases that waited
  on it (Aws 2, OVHcloud 4, Proxmox 11, Slack 3, Discord 3, HetznerServers 1) pass.

## Workspace and team (owner: workspace-team)

All the domain's routes have handlers: workspaces index, create, switch, pin, movable machines;
invitations (send, cancel, accept, decline); custom roles; container registries; the welcome
flow (about, control, plan, card, finish); custom domains (settings, check, disconnect, the
hand-off and Caddy's `api/internal/tls-check`); the Team and Tag MCP groups and their
`api/v1` routes. `domains:check` is ported. The platform `test.todo`s that waited on these
(SelfHostedEdition, WorkspaceAddress, ReservedSlugs, Extensions, ViewAsAudit invitations) run now.

- **Stubs made for later domains**: `mcp/tools/Project/Projects.ts` (projects-code: real now), `support/Backups/BackupReceivers.ts` `setUp()`
  (monitors-logs: real now), `ProjectNetwork.release()/sync()` (projects-code: real now). MoveMachines calls them
  and reports a `NotPortedError` as a failed move.
- **Head tags**: `Extensions.headTags()` now goes in the HTML shell (`http/inertia.ts`) and the
  root layout (`app/_components/HeadTags.tsx` turns the raw tags into elements: one per tag,
  script/style bodies kept, attributes renamed for React). The layout path hasn't been seen in a
  browser; the vitest case only covers the HTML shell.
- **`CustomDomains` map across scopes**: each request and command has its own memo; a
  `forget()` bumps a process-wide generation so other scopes (a test's, or a concurrent
  request's) read the map again. Caveat: `loadedDashboardHostFor()` falls back to the newest map
  this process loaded, so a scope that never awaited `map()` (the worker, say) can read a map
  another process has since changed.
- **Tests left as `test.todo`**: none. Tags' migration case runs now (see "Pest tests").
  SelfHostedFixes 1 runs now that get_fleet_status_page is ported
  (monitors-logs). CustomDomains 2, ContainerRegistries 1 and Tags 2 run now (wave 4
  integrator). CustomDomains' read count spies `Repository.get` for the RetrievingKey event,
  which the port's cache doesn't fire. `DeleteWorkspaceRequest` is
  ported for whoever ports workspace deletion.

## Monitors, logs and status pages (owner: monitors-logs)

- **Ported**: log stores (LogStore, LogCounts, LogBuffer, LogIngest, LogDeletion, LogQuota,
  LogVolume, DeleteLogLines), the logs page and log store settings, the `logs:*`,
  `monitors:run` and `summaries:send` commands, MetricsController, MonitorController, the Log
  and Monitor MCP groups, status pages (PublicStatusController, StatusSubscriptionController,
  StatusIncidentController, WorkspaceStatusPageController, FleetStatusReport, StatusIncidents,
  StatusSubscriptions, StatusDiscordEmbed, StatusOgImage) and `storeBrandingImage()` on both
  status page models; backups (Backup* controllers, `backups:run-due`, `support/Backups`, the R2
  and Backblaze providers, Storage/*, the StatusPage and Backup MCP groups, `workspace/Backups`).
- **StatusOgImage** draws the GD layout as SVG and turns it into PNG with sharp (an optional
  dependency of next, imported lazily). Text widths are estimated, not measured with Mona Sans,
  so a long title is cut a little differently.
- **The HTML shell** (`http/inertia.ts`) now writes app.blade.php's status page head: the link
  preview tags, the Discord embed and the page's favicon (`support/StatusPages/statusHead.ts`).
- **`logs:prune`** keeps PHP's `select(['id', 'plan'])` for the activity pass, so a workspace on
  trial keeps activity as long as no plan does (90 days), as in PHP (integrator fix, ActivityFilters).
- **Tests**: Logs 2 were ported by the wave 4 integrator; TelegramAlerts, Maintenance and
  AppReleases run as plain tests. Nothing of this domain's is `test.todo` now.

## Apps and deploys (owner: apps-deploy)

Ported: every apps-deploy route (40 controller routes and the 18 `api/v1` routes of its tools):
MachineDeploy, DeployKey, AppDeploy, AppVersion, DeploySource, DomainCheck, GitHubWebhook,
MachineTraffic, Api/DeployHook, Api/GitSource. The support classes under `support/Deploys`,
`support/Traffic`, `support/DeploySources`, `support/ServiceTemplates`, `support/Stats/AppInstalls`;
the commands `deploy-sources:prune`, `apps:run-schedules`, `deploys:release-waiting`,
`apps:backfill-installs`; the job RedeployImageApp; and all 17 DeployTools MCP tools
(`mcp/tools/Deploy`, definitions in `Deploy/definitions.ts`, byte-identical to the manifest).

`support/ServiceTemplates/TemplateGuide` is ported too (integrations-todos); every template's
page matches PHP's (`tests/Unit/Support/TemplateGuide.test.ts`, fixture from
`port/oracle/probes/apps_deploy_template_guide.php`).

Stubs this domain made for later owners (each throws `NotPortedError` past PHP's guards):
- Real now (integrations-devnet): `Cloudflare/CloudflareDns`, `GitLab/GitLabHooks`,
  `GitLab/GitLabRepositories`, `DockerHub/DockerHubApps`.
- `support/Projects/Previews.ts`, `support/Projects/Connections.ts` (projects-code): real now.
- `support/Workflows/WorkflowEngine.ts` (workflows-ai): real now.
- `support/Backups/BackupRunner.ts` `keptOnMachine`, `currentKey` (monitors-logs): real now.
- `support/Deploys/AppScaling.ts` `setting()` (services-scaling): defaults for an app never scaled (real now).

Pest cases left as `test.todo`: none.
- ComposeDeploy 1 passes now that `TemplateGuide` is ported.
- AppRollback 13 run now that BackupRunner is ported (monitors-logs).
- The other 23 that waited on services-scaling, projects-code and workflows-ai (AppPageDeploy,
  AppDomainChange, AppLimits, SiteTraffic, ExistingSitesTraffic, AnySiteTraffic, SiteSwitches,
  RepositoryInspect, DeployDialog, DeployJobs, MachineShowAndDeploy) were ported by the wave 4
  integrator and pass.

## UI: observability (owner: ui-observability)

- **Ported** (registered in `src/ui/pages/registry/observability.ts`): `workspace/Home`,
  `workspace/Monitors`, `workspace/MonitorShow`, `workspace/Logs`, `workspace/Activity`,
  `workspace/Updates`, `workspace/ImportShow`, `status/Show` and `status/Embed`, with
  `components/home/*`, `monitors/{MonitorDialog,MonitorTabs,ResponseChart,UptimeDays,monitors}`,
  `status/IncidentDialog`, `summary/*`, `updates/*`, `backups/{BackupsCards,DestinationsTable,
  HistoryTable,BackupMachinesTable,backups}`, `fixes/FixShockwave`,
  `imports/DokployReadAgainDialog` and `workspace/{LogHistogram,MorphHeight,SupportAsk,
  WorkspacePage}`. No per-route `page.tsx`: the catch-all renders every page.
- **`workspace/Backups`** with `components/workspace/BackupDestinationDialog` is ported
  (monitors-logs) and checked in a browser: the three tabs, the add dialog (both kinds) and the
  edit dialog. Not compared side by side with the Vue page (no PHP on this machine).
- **Tests**: `e2e/specs/ui-observability.spec.ts` (8 cases) writes monitors, checks, incidents, a
  status incident, a machine status page (`obs-worker`; the fleet page needs a paid feature), log
  lines, activity rows and an import that couldn't be read into the e2e database
  (`e2e/observabilityData.ts`) and takes them out after. Screenshots in
  `port/screenshots/ui-observability/`. No Laravel oracle shots: PHP isn't on this machine.
- **Other domains seen while testing**: `GET /{ws}/assistant/models` answered 500 on SQLite
  during wave 4; after the wave (AiProviders real) the spec run shows no annotation and the route
  answers 200. The spec's sign-in now waits out the login throttle's 429 (a full e2e run signs in
  more than five times a minute).
- **Clock and time zone**: times that read `Date.now()` or the time zone (greeting, "checked 5
  min ago", day groups, chart tooltips) render after mount (`useMounted`), so the server HTML
  and the first client render match.
- **Shared changes**: `src/ui/pages/index.ts` spreads `observabilityPages`;
  `components/dash/GaugeDial` takes `className`; `src/ui/styles/components.css` has the scoped
  styles of FixShockwave (`.fix-shockwave`), HomeStartCard (`.start-card`), status Show
  (`.status-page`) and status Embed (`.embed`); `glimm` was added to `package.json`.

## Projects and workspace as code (owner: projects-code)

- **Ported**: `ProjectController`, `WorkspaceCodeController`, `GitHubAppSetupController`,
  `GitHubConnectionController`, `GitHubRepositoryController`, `ImportController`,
  `MachineReadmeController` (all 48 owned routes); `support/Projects/*`, `support/Code/*`,
  `support/Imports/*` (Dokploy API, bundle, snapshot, preview, scrypt); `jobs/ReadImport`;
  `imports:tidy` and `projects:tick`; the Project and Import MCP groups; the `AppNodes`
  methods that were stubs. Pest: 175/175 owned cases pass, no `test.todo`.
- **Pages**: `workspace/Projects`, `workspace/ProjectShow` and `workspace/code/*` are React
  pages from the UI domains; this domain's loaders return the PHP props they read.
- **Shared fix**: `Queue.fake()` called again now releases the unique-job locks of the jobs the
  previous fake recorded, as Laravel's `releaseUniqueJobLocks` does (`queue/QueueManager.ts`; `UniqueLock.acquire` waits for that release).
- **Foundation tests that pointed at these as not ported** now check the ported behaviour:
  `tests/Unit/Queue/Jobs.test.ts` (ReadImport), `tests/Unit/Console/FrameworkCommands.test.ts`
  (the not-ported schedule entry is now `agents:dispatch`), `tests/Unit/Support/Deploys/AppNodes.test.ts`
  (deleting a machine with app copies works). The wave 4 integrator retargeted `schedule:run`
  again (to `backups:run-due` at :00) and Events' "skips unported listeners" to a listener class
  with no module, since every app listener is ported.

## Services and scaling (owner: services-scaling)

All 55 owned routes have handlers (`MachineServiceController`, `ServiceController`,
`ServiceDetectController`, `ServiceGroupController`, `AppScalingController`,
`AppSiteController`, `MachineDockerController`, and the `api/v1` routes of the Service MCP
group). The Service MCP group (28 tools, `mcp/tools/ServiceTools.ts`) is registered in
`mcp/tools/index.ts`; `apps:autoscale` is registered in `console/kernel.ts`. Pest: 226/226 owned
cases pass, no `test.todo`.

- **Real now (no longer stubs)**: `Databases/DatabaseConsole` (checked byte for byte against
  `tests/fixtures/services-scaling/database_console.json`), `Deploys/AppScaling`,
  `Deploys/Autoscaler`, `Deploys/ScalingReason`, `Machines/ServiceClones`, and the
  `mcp/tools/Service/ServiceView` and `ServiceWork` helpers (their signatures are kept).
  `AppScaling.forJob`, `setting`, `removed` are async now; the callers in `DaemonJobQueue`,
  `AppDeployController` and `Api/DaemonGatewayController` await them.
- **The service page's Sentry prop** calls `SentryReleases.props` (integrations-devnet) directly.
- **Other domains' `test.todo` that named services-scaling** were ported by the wave 4
  integrator and pass (ViewAsAudit, Activity, Groups, SiteSwitches, NoPlan, Logs, MachineFiles,
  MachineReadings, AnySiteTraffic, ExistingSitesTraffic, SiteTraffic, RepositoryInspect,
  DeployJobs, AppPageDeploy, AppDomainChange, AppLimits, Api, AuditCoverage); AppReleases turned
  itself on. ComposeDeploy 1 passes now that TemplateGuide is ported.

## UI: projects, agents, workflows and code (owner: ui-projects-agents)

- **Agents pages**: `workspace/Agents` and `workspace/AgentTaskShow` are React pages, matched
  with props captured from the Laravel controller (`port/oracle/probes/ProjectsAgentsProbeTest.php`,
  fixtures in `next/tests/fixtures/ui-projects-agents/`). AgentTaskController is ported now
  (workflows-ai), but nobody has loaded these two pages from the real controller in a browser
  yet: the e2e spec still serves them from fixtures. The composer's server mode posts to
  FixController, which is ported.
- **Seen in a browser and matched against the Laravel oracle**
  (`e2e/specs/ui-projects-agents.spec.ts`, `port/screenshots/ui-projects-agents/`, every shot
  within 0.01% of Laravel): `workspace/Projects` (empty, new dialog, table),
  `workspace/ProjectShow`, `workspace/Agents` (overview, starter, server mode),
  `workspace/AgentTaskShow` (switching runs), `workspace/Workflows` (empty with templates,
  table, search), `workspace/WorkflowEditor` (canvas, inspector, add, drag, undo, list view),
  `workspace/code/{WorkspaceCode,SetUpCode,ReviewChanges}`. The spec serves fixture pages
  through `page.route`, so it doesn't depend on the loaders. Workflows, WorkflowEditor and the
  code pages have their loaders now (WorkflowController, WorkspaceCodeController); the last
  test loads each from the server (a workflow made from a template), with no console or
  hydration errors. Agents and AgentTaskShow aren't loaded that way yet, though
  AgentTaskController is ported now (workflows-ai).
- **Agents preview**: the Servers/Agents switch and the sidebar's Agents link only show with
  `SERVEROS_AGENTS=true` (shared prop `agentsPreview`); run both sides with it when comparing.
- **Workflow editor state**: Vue's shared-ref composable `useWorkflowEditor` is an external
  store in React (`createWorkflowEditor`, `WorkflowEditorProvider`, `useEditorState(selector)`).
  Handlers read `editor.getState()`, not render-time values.

## Workflows and AI (owner: workflows-ai)

- **Real now**: `support/Workflows/*` (WorkflowEngine, WorkflowEvents, WorkflowSteps,
  WorkflowText, WorkflowTemplates, AgentSpec, AgentShots, ReleaseSpec), WorkflowController,
  `workflows:tick`, the Workflow MCP tools (`mcp/tools/WorkflowTools.ts`), OpenAgentPullRequest,
  DiagnoseFix, the AI providers and assistant, `ReadmeWords::write`, `AiAccounts::summary`,
  agent tasks (`support/Agents/*`, AgentTaskController, StartWithAgentsController, the Agent MCP
  tools in `mcp/tools/AgentTools.ts`, `agents:dispatch`, `dev:agents`).
  The cases elsewhere that waited on these (N8n 8, McpSettings 3, Integrations 2, Api 1,
  DaemonConnect, SecurityScan, MachineShowAndDeploy) were ported by the wave 4 integrator.
- **Backup steps** (`backup`, single machine or `@all`) call `BackupRunner::run`, real now
  (monitors-logs). WorkflowTemplates' "backing up every server skips the ones that are offline" passes on the
  original's own assertions (offline skipped; state running or failed).
- **The encrypt_workflow_http_secrets data migration** is
  `support/Workflows/EncryptWorkflowHttpSecrets.ts` (`up()`/`down()`), callable but not in the
  migrator: the baseline schema counts it as run (`baseline.tables.ts`).
- **Tracing** (`support/Sentry/Tracing.ts`) records spans in process only; the Sentry SDK
  (`SentryReporter.ts`) sends errors, not spans.
- **`agents:dispatch` is ported**. `tests/Unit/Console/FrameworkCommands.test.ts` (schedule:run)
  now runs at 10:00 and checks `backups:run-due`; every scheduled command is ported now, so
  the test takes that command's module out for the case (monitors-logs).
