# Test fidelity audit

Do the ported Vitest cases in `next/tests` test what their Pest originals in `tests/`
test? This file holds the sample, the method, what turned up and what was fixed.
Audited 2026-12-04, scope `fidelity-audit`.

## Counts

| | |
|---|---|
| Cases sampled | 215: 132 in a seeded random draw across every test directory, read line by line; 83 picked out by the scans below, read at least where the scan flagged them (most in full) |
| Clean | 189 |
| Weakened | 26 test cases: 1 by a spy in place of the query log, 25 by `toMatchObject` standing in for Pest's `toMatchArray` on nested values (1 of these was in the random sample) |
| Fixed | 26 (the `ProxmoxServers` one by the integrator after this round) |
| App changes needed | none: every restored assertion passes |
| Original JS tests with no port (a gap, not a weakening) | `tests/js/errors.test.mjs` and `formatting.test.mjs`, 11 cases: ported |

The random sample alone turned up 1 weakened case in 132 (the TeamTools one below, found only
once the `toMatchObject` scan pointed at it): line-by-line reading misses a matcher that is
looser than it looks. The scans found the rest.

## Method

1. **Random sample.** A seeded draw of 128 Pest cases, weighted toward the large domains
   (apps-deploy 14, workflows-ai 14, monitors-logs 14, services-scaling 12, workspace-team 12,
   mcp-api 12, integrations 13, then 5 or 6 from each other domain), topped up so each test
   directory is in it: `Feature` 93, `Feature/Mcp` 16, `Feature/Integrations` 12,
   `Feature/Auth` 4, `Feature/Settings` 1, `Unit` 2, plus the 4 cases of `js/update-picks`.
   Each TS case was read next to its PHP original: setup, every request, every assertion and
   its expected value, and the same-file helpers both call.
2. **Whole-suite scans** over every file in `next/tests`:
   - an AST pass for `expect(true)`, test bodies with no assertion, bare `expect(x)` with no
     matcher, unawaited `.rejects`/`.resolves`, block-bodied callbacks with no `return`
     passed to `assert*`, assertions inside an `if` with no `else`, and early `return`s;
   - a type-checked pass (the TS checker over all 379 test files) for `expect()` handed an
     unawaited promise, where `toBeDefined` or `not.toBeNull` would pass on anything: none;
   - unawaited `artisan(...)` chains, whose `expectsOutput` only checks when awaited: none;
   - `try`/`catch` that could swallow a failure; `skip`, `skipIf`, `todo`, conditional todos;
   - loose matchers (`toBeDefined`, `toBeTruthy`, `expect.any`, `expect.anything`,
     `arrayContaining`, `objectContaining`) checked against the original's matcher;
   - every `toMatchObject` (523) whose expected value holds a nested object or an array of
     objects (46; 33 in ports of Pest files), each checked against the original;
   - `vi.spyOn`, `vi.fn`, `mockImplementation`, `app.instance` and `swap` counted per file
     against the original's `mock`, `Mockery`, `partialMock`, `instance`, `spy`, `Sleep::fake`;
     all 24 files where the port has more were opened;
   - for every Pest case whose port was found by name (2,156): quoted strings and numbers on
     the original's assertion lines that appear nowhere in the TS file, and the count of each
     `assert*` method per case (same-file helpers followed) against the original's. Of the
     flags, every one with a lower count in the port was opened; flags that only came from
     helpers in other files (`Projects.helpers.ts`, `AppsDeploy.helpers.ts`,
     `devnet.helpers.ts`) were checked by reading those helpers, which keep the original's
     `assertOk`/`assertRedirect`.
3. **Fakes and harness fail when they should.** `TestResponse` and `AssertableJson` were read
   against Laravel's (`where` is `assertSame`-strict with key order ignored, a `where` closure
   must return `true`, `assertJsonValidationErrors` matches a substring as Laravel does). For
   the fakes, foundation tests already prove failure for `Http.assertSent`/`assertNotSent`
   (`Unit/HttpClient/Fakes`), `Notification.assertSentTo` (`Unit/Notifications`),
   `Mail.assertSent` (`Unit/Mail`) and `artisan(...).expectsOutput`/`doesntExpectOutput`
   (`Unit/Console/Console`). A throwaway probe (deleted afterwards) also showed the predicate
   forms throw on a mismatch: `Http.assertSent(fn)`, `Http.assertNotSent(fn)`,
   `Notification.assertSentTo(n, Class, () => false)`, `Mail.assertQueued(Class, () => false)`,
   `Storage.assertMissing`/`assertExists`, and `Log.spy().shouldHaveReceived(m).withArgs(fn)`.

## Findings and fixes

### Weakened: fixed

- **`AppDomainChange`: "checking that the main and other domains are free reads the
  machine’s deploys once".** The original counts the SQL queries with `"service" != ?` in
  `DB::getQueryLog()` and expects exactly one. The port spied on
  `DeployRequest.domainOwners` and counted calls, so a `domainOwners` that ran one query per
  domain would still have passed. Restored: the request runs inside `withQueryLog`
  (`tests/Support/logs/queryLog.ts`, the port's `DB::enableQueryLog`) and the test counts the
  queries containing `"service" != ?`.
- **Pest's `toMatchArray` on nested values, ported as Vitest's `toMatchObject`** (33
  assertions in 24 cases). Pest checks each listed key with `assertEquals`, so a nested array
  must match in full; `toMatchObject` only asks a nested object to contain the listed keys, so
  for example `customRole: { id, name }` passed with extra keys in it. Added
  `matchArray(actual, expected)` to the harness (`tests/harness/matchArray.ts`, exported from
  `@tests/harness`: every key present, each value `toEqual`) and used it at each site whose
  original is `toMatchArray`. Flat `toMatchObject` calls (scalar values) are equivalent and
  were left alone. The cases:
  - `AppNodes`: a copy that stopped on the app’s own machine is started again there, counting the copies elsewhere
  - `AppNodes`: a rollback gives the copies the very release it started again, not the newest deploy of its commit
  - `DokployImport`: a git address keeps its credentials out of the preview, and a cut-off import says so
  - `DokployImport`: two services in one import with the same domain, and a GitHub app limited to chosen repositories, are called out
  - `Integrations/DockerHub`: a tag deploys as an app: a Dockerfile pinned to the tag’s digest, the settings step’s port, health, domain and env, and the login sent but never stored
  - `Integrations/DockerHub`: redeploying on push gives the app its own webhook address, since Docker Hub’s API can’t add one, and a push of its tag redeploys it with the new digest
  - `Integrations/N8n`: connecting n8n lists its workflows with the API key, keeps the key encrypted and the address tidy
  - `Integrations/N8n`: the webhook ServerOS calls is read from the workflow’s nodes, as n8n builds its production URL
  - `Integrations/N8n`: a workflow step that doesn’t wait posts what happened to the webhook and goes on once n8n has it
  - `Integrations/N8n`: a step that waits for the answer exposes it to later steps, and a check can branch on it
  - `Integrations/N8n`: a step that waits for a callback hands n8n a one-off URL and finishes when n8n posts to it
  - `Integrations/OpenBao`: an AppRole signs in for a short-lived token, in its namespace, and gives it back after the check
  - `Integrations/Tailscale`: the account page adds several machines at once and says which couldn’t
  - `Integrations`: the alert webhook is Slack, Discord or a plain webhook from its address, and Telegram from its chat
  - `MachineDataClear`: clearing logs deletes only that machine’s lines and counts, and records it
  - `MachineDataClear`: the job clears, reports its state, and is safe to run again
  - `MachineDataOffers`: deleting skipped services removes only their lines and counts on that machine
  - `MachineDataOffers`: deleting skipped services past the limit runs in the background
  - `MachineTunnel`: behind a tunnel, an app’s domain on Cloudflare is ready, and the record to add is a CNAME to the tunnel
  - `Mcp/ServiceDeployTools`: an app built from Git moves to a new domain by deploying its live commit again
  - `Mcp/ServiceDeployTools`: update_app_settings changes only the named settings and deploys the live commit again
  - `Mcp/TeamTools`: list_members shows custom role names on Scale, and the base role off it
  - `SiteSwitches`: update_site_settings sets the switches through MCP
  - `WorkflowRelease`: a push redeploys an app built from that repository at the pushed commit

### Weakened: fixed after this round

- **`Integrations/ProxmoxServers`: "a new VM is cloned from the template, sized, given
  cloud-init, started, and ServerOS goes in through the guest agent"**: the same nested
  `toMatchObject` (`size: { cores, memoryGb, diskGb }`) on `images.0` and the operation's
  input. Both (and `images.1`, `images.2`) use `matchArray` now (integrator); the file passes.

### Gap: original tests with no port

- **`tests/js/errors.test.mjs` (8 cases) and `tests/js/formatting.test.mjs` (3 cases)** had no
  counterpart in `next/tests`; the other two `tests/js` files did. They aren't Pest cases, so
  `parity.mjs` never counted them. Ported line for line as `next/tests/js/errors.test.ts` and
  `next/tests/js/formatting.test.ts` against `@/ui/lib/errors` and `@/ui/lib/formatting`
  (`node:test` swapped for Vitest's `test`, two types added). All 11 pass.

### Weaker by design, worth a follow-up

- **`DashboardTheme`** (closed after this round): the original asserts the page HTML
  (`assertSee('<style id="workspace-theme">')`, `data-theme-appearance="dark"`). In the port
  that HTML comes from `src/app/layout.tsx`, a server component the test client doesn't render.
  The layout now takes the theme's forced mode and escaped CSS from
  `src/ui/lib/workspaceThemeHead.ts`, and the test's `themeHead` calls the same function, so a
  regression in that logic fails the test. Only the two JSX attribute names stay written twice.

### Clean, with a deliberate and documented adaptation

These differ from the original on purpose, say why in a comment, and assert what the
original means to. None is a weakening.

- `SupportBundle`: `runtime.php`/`runtime.laravel` become `runtime.node`/`runtime.next`, each
  checked against the running version.
- `Installer`, `SupportBundle`, `MachineTunnel`: Laravel's test routes keep the Cloud
  dashboard domain they booted with while the test flips the edition; the port's router reads
  the edition per request, so the test asks the host the edition really serves.
- `AppScaling` ("a scaled app counts as one service"): PHP's empty `[]` for `down` is `{}`
  here, still checked as empty with no notification sent.
- `AppNodes`: the query-count filter matches the port's SQL text (`where ("machine_id" = ?`).
- `CustomDomains` (warm cache): Laravel counts `RetrievingKey` events; the port's cache fires
  none, so a pass-through spy on `Repository.get` counts the same reads.
- `DeployFailure` ("a workflow step that fails says why"): PHP exception classes with no Node
  counterpart are plain `Error` subclasses with the same messages.
- `DocsUrl`: the original empties the router to reach the fallback; the port has no docs
  route, asserts that, and checks the same fallback URL.
- `WorkspaceInvitation`, `TeamTools`, `ViewAsAudit`: `assertSentOnDemand` with a closure is a
  loop over the on-demand notifications with the same conditions.
- `Cloudflare` ("connecting Cloudflare"): `Http::assertSent` (one request matches) is a loop
  that requires every recorded request to match, after the test has already checked that the
  fake saw both calls.

### Scans that came back clean

- No `expect(true)` outside `Unit/Example.test.ts` (the original `ExampleTest` asserts
  `true` too), no assertion-free tests (the 11 flagged all delegate to a named helper that
  asserts), no bare `expect(x)`, no unawaited `.rejects`/`.resolves`, no `expect()` on a
  promise, no unawaited `artisan(...)`.
- The three `catch` blocks are cleanup (`afterEach` unlinking a file), the feature check for a
  conditional todo, and a fake HTTP handler that rethrows as a `RequestException`, as the
  original does. None swallows an assertion.
- Every `if` around assertions (AppNodes, Locale, MachineReadme, ServiceDeployTools,
  ServiceTemplate, WorkflowProjectSteps, OpenBao, DocsUrl) is the original's own `if`.
- `skipIf` only in the Fortify tests the original skips with `skipUnlessFortifyHas`.
- Every `arrayContaining` matches an original `toHaveKeys` or multi-argument `toContain`;
  every `toBeDefined` is on a value that is `undefined` when missing (`executeTakeFirst`,
  `find`), matching the original's `exists()`/`not->toBeNull()`.
- In the 24 files where the port mocks more than the original, every extra is the
  `Sleep::fake()` (`app.instance('sleep', ...)`) or the self-hosted entitlements binding the
  original gets from its edition config; the others match one in the original, with call
  counts and arguments (`SyncDaemonReleases`: `push` once with `amd64`; `Slack`:
  `MonitorRunner`; `SelfHostedEdition`: the first-owner lock).
- The three `assertInertia` callbacks with block bodies (`OAuth`, `OAuthAudiences`) don't
  need a return value: `assertInertia` ignores it, as Laravel's does.

## What is still `test.todo`

Nothing. Every case listed here at the time of the audit runs now: the backups and status
page ones (monitors-logs), the integration ones and `ComposeDeploy` (integrations-todos), and
`Tags`' migration case (the integrator ported Laravel's `2027_01_01_000000_create_tags` with
its down() and the `migrate` / `migrate:rollback` commands; see port/STUBS.md, "Pest tests").

## Files changed

- `next/tests/Feature/AppDomainChange.test.ts` (apps-deploy's file): the query-log check.
- `next/tests/harness/matchArray.ts` (new) and one export line added to
  `next/tests/harness/index.ts` (shared, additive).
- `matchArray` in place of nested `toMatchObject` in 14 test files: `AppNodes`,
  `DokployImport`, `Integrations/DockerHub`, `Integrations/N8n`, `Integrations/OpenBao`,
  `Integrations/Tailscale`, `Integrations`, `MachineDataClear`, `MachineDataOffers`,
  `MachineTunnel`, `Mcp/ServiceDeployTools`, `Mcp/TeamTools`, `SiteSwitches`,
  `WorkflowRelease`. All 14 files pass (308 cases).
- `next/tests/js/errors.test.ts`, `next/tests/js/formatting.test.ts` (new).
- `port/STUBS.md` unchanged: nothing listed there was resolved.
- `node port/scripts/parity.mjs` was run with `--no-run` (reading the last full run), not a
  fresh full Vitest run: other agents were running suites in this tree at the same time.

## The sample

First the cases the scans picked out, then the random sample by domain.

**Picked out by the scans** (83: the 50 below; the 23 `matchArray` cases listed under Findings that are not in the random sample; the Proxmox case under Findings; and these 9, all clean: MachineTools get_machine, its offline readings and its disk scan; SetupGuide's two other cases; SentryReleases' Deploys card; DockerHub's connect case; DashboardTheme's draft case, see the follow-up note; and LogStoreRead's search_logs)

- `Feature/AppDomainChange`: checking that the main and other domains are free reads the machine’s deploys once (weakened, fixed)
- `Feature/Mcp/MachineTools`: list_machines filters, sorts and pages like the machines page
- `Feature/AdminNav`: without the packages, the admin sidebar has only the pages the panel serves itself
- `Feature/AdminOnMainDomain`: admin on the dashboard host goes to the main domain, path and query kept
- `Feature/Auth/AccountSecurity`: staff need two-factor on for the admin pages and Pulse, and are told how to get it
- `Feature/Auth/LastSignIn`: Google and GitHub sign-ins are remembered by name (both data sets)
- `Feature/Auth/PasskeySignIn`: when remember me signs someone back in, a passkey sign-in from that device still counts
- `Feature/Auth/RememberMe`: without Remember me there is no remember cookie
- `Feature/Auth/RememberMe`: signing someone out everywhere still ends their remembered devices
- `Feature/Auth/SocialLogin`: an existing account with the same email is linked, then found by the link
- `Feature/Auth/SocialLogin`: a picture that fails to download doesn't stop the sign-in
- `Feature/Auth/SocialLogin`: a Google credential still gets the two-factor prompt
- `Feature/MachineFirewall`: a change that fails its check asks the machine for a fresh scan
- `Feature/MachinePolicy`: on hello the policy wins: only what the daemon has differently is sent, and only what it reports
- `Feature/Mcp/WorkspaceTools`: get_activity reads like the Activity page, and says what came through MCP
- `Feature/Mcp/WorkspaceTools`: backup problems name the machine and point at the backups page
- `Feature/Mcp/WorkspaceTools`: dismiss_issues with all and nothing listed marks nothing and records nothing
- `Feature/Projects`: people outside the workspace can’t see or change its projects
- `Feature/Projects`: two connections applied one after the other both end up in the app
- `Feature/SecurityHeaders`: leaves a page that sets its own framing rules alone
- `Feature/WorkspaceCode`: the workspace is written out as files from what it really runs
- `Feature/SetupGuide`: step links stay inside the workspace
- `Feature/ViewAsAudit`: an entry nobody did keeps the IP and browser of whoever set it off out of the workspace
- `Feature/MachineVitals`: a rate over a long gap is left out rather than shown as current
- `Feature/MachineVitals`: a daemon saying hello after a reboot starts the counters again
- `Feature/Extensions`: pages outside the workspace group get no upgrade link or package sections, even with a workspace in the address
- `Feature/Integrations/VultrServers`: busy Vultr reads are tried again, but a POST is never sent twice after a server error
- `Feature/WorkspaceInvitation`: admins can invite people by email with a role
- `Feature/Integrations/Cloudflare`: connecting Cloudflare checks the token, lists its zones and keeps the token encrypted
- `Feature/Integrations/Cloudflare`: the service page shows each domain’s record and the purge setting
- `Feature/GitHubApp`: the deploy dialog lists only this workspace’s repositories, within a limited connection
- `Feature/GitHubAppSetup`: the app-setup activity row (`toBeDefined` on `executeTakeFirst`)
- `Feature/DeployJobs`: a deploy the person stopped waiting on still records how it really ended
- `Feature/Activity`: settings changes and removals are recorded
- `Feature/Activity`: console commands are recorded word for word, shown only to people who can run them
- `Feature/Integrations/N8n`: the account page says what the account is used for
- `Feature/Integrations/DockerHub`: the app page says when the tag has a newer image than the app runs, and Update now redeploys onto it
- `Feature/Integrations/DockerHub`: disconnecting stops every app redeploying on push and their webhook addresses stop working
- `Feature/Integrations/DockerHub`: the Integrations page offers to connect Docker Hub, and its row says what works
- `Feature/Integrations/Tailscale`: duplicate Tailscale hostnames do not link an arbitrary device to one machine
- `Feature/Integrations/OpenBao`: a secret ID with a use limit stops working on a later check, and one without keeps working
- `Feature/DocsUrl`: docs links go to the docs site when the install has one, and to serveros.com’s docs when it doesn’t
- `Feature/SelfHostedEdition`: the first-owner lock cases (2)
- `Feature/CustomDomains`: the warm-cache domain map read once per request
- `Feature/SyncDaemonReleases`: the two `DaemonUpdates::push` mock cases
- `Unit/DeployFailure`: a workflow step that fails says why, without leaking database or HTTP client details
- `Feature/AppScaling`: a scaled app counts as one service, and a copy that stops raises no alert
- `Feature/Installer`: before setup every page goes to the installer (the `/up` host)
- `Feature/ServiceTemplate`: refs from other Git hosts stop at 8 MB, whatever the status (the `catch`)
- `Feature/Maintenance`: the conditional todo's feature check (the `catch`)

**Random sample**

**apps-deploy** (14)

- `Feature/AnySiteTrafficTest.php`: a web server’s page lists its own sites, the ones with no log last, and containers count as theirs
- `Feature/ReverseProxyChoiceTest.php`: none deploys the app and leaves the proxy that already has ports 80 and 443
- `Feature/DeployOnPushTest.php`: a push that can’t deploy says why in the activity
- `Feature/AppSchedulesTest.php`: a Compose app can’t have scheduled commands
- `Feature/SiteSwitchesTest.php`: only people who manage machines can change a site
- `Feature/DeployBuildTest.php`: a pasted .env that doesn’t parse says which line
- `Feature/SiteSwitchesTest.php`: the app page shows the switches and the www name, never the hash
- `Feature/TemplatePhpVersionTest.php`: an old Laravel app is detected with its PHP version and a health check it has
- `Feature/ReverseProxyChoiceTest.php`: the deploy dialog is told the machine’s proxy and whether it can switch
- `Feature/SiteTrafficTest.php`: telemetry stores each site’s minutes in one go, and a minute sent again replaces it
- `Feature/ReverseProxyChoiceTest.php`: an older daemon can’t switch proxy, and only the four proxies can be picked
- `Feature/DeployBuildTest.php`: an older daemon gets the deploy it always did, and is told to update for what’s new
- `Feature/DeployDialogTest.php`: without a connected account the repository picker lists nothing
- `Feature/ServiceTemplateTest.php`: a pasted URL in the domain box becomes its host

**workflows-ai** (14)

- `Feature/WorkspaceAiKeysTest.php`: coding agents get the workspace’s key for their agent, by name
- `Feature/WorkspaceAiKeysTest.php`: with its own Anthropic key, server fixes run on it
- `Feature/WorkflowsTest.php`: only people who manage machines change or run workflows; commands need two-factor
- `Feature/AssistantTest.php`: a call Groq refuses over the letter of the schema still runs, so the tool can say what’s really wrong
- `Feature/WorkflowsTest.php`: the webhook starts an enabled workflow with its JSON as data
- `Feature/OpenAiDiagnosesTest.php`: OpenAI diagnoses require a completed response
- `Feature/AgentTasksTest.php`: a member’s follow-up runs as them, without the key only admins may hand out
- `Feature/AgentFixesTest.php`: asking the agent starts an investigation in the background
- `Feature/AgentFixesTest.php`: approving needs machine rights and two-factor; declining runs nothing; other workspaces can’t see it
- `Unit/DeployFailureTest.php`: a timeout says so
- `Feature/WorkflowReleaseTest.php`: a waiting release steps aside when a newer push comes in
- `Feature/WorkflowsTest.php`: a failure goes down the failed path, or fails the run when there is none
- `Feature/OpenAiAssistantTest.php`: OpenAI resumes a cached tool call only after approval
- `Feature/WorkflowTemplatesTest.php`: every server is only for backups, and needs a server to exist

**monitors-logs** (14)

- `Feature/TelegramAlertsTest.php`: a Telegram failure is logged without the token
- `Feature/WorkspaceLogStoreTest.php`: the saved password is never sent to a different server or user
- `Feature/MaintenanceTest.php`: ending maintenance early, and muting a monitor
- `Feature/LogsTest.php`: a service whose logs are muted has its lines dropped, and they don't count
- `Feature/StatusSubscriptionsTest.php`: incidents email confirmed subscribers once each, never the unconfirmed or unsubscribed
- `Feature/MaintenanceTest.php`: the weekly summary counts outages that have already recovered
- `Feature/WorkspaceHomeTest.php`: outsiders cannot skip a workspace setup guide
- `Feature/LogStoreIngestTest.php`: the buffer drops its oldest lines past the cap, and counts them
- `Feature/LogStoreCoreTest.php`: a workspace with its own store reads and writes there, others use ours
- `Feature/LogStoreReadTest.php`: search_logs reads the own store, and says so when it can't be reached
- `Feature/LogsTest.php`: logs stay inside their workspace
- `Feature/StatusPageTest.php`: the fleet page takes a page title, an icon and a favicon, for people who can manage machines
- `Feature/LogsTest.php`: the logs page filters by service, level and text
- `Feature/AlertControlsTest.php`: the weekly summary unsubscribes from the summary alone

**services-scaling** (12)

- `Feature/Mcp/ServiceDeployToolsTest.php`: an app built from its repository’s own Compose file only changes over a connection allowed to run commands
- `Feature/AppNodesTest.php`: a copy missing from some of the CPU readings counts at its last one, not as missing
- `Feature/Mcp/ServiceDeployToolsTest.php`: every tool that changes a service, group, job or deploy records it
- `Feature/ServicesIndexTest.php`: a service saved without ports still lists, with none
- `Feature/Mcp/ServiceDeployToolsTest.php`: get_connection gives an app the database’s settings at the Docker bridge, only to people who manage machines
- `Feature/AppScalingTest.php`: an app with scheduled commands is refused
- `Feature/AppNodesTest.php`: an app stopped by hand stays stopped: the autoscaler starts no copies until it’s started or deployed again
- `Feature/Mcp/ServiceDeployToolsTest.php`: services are hidden from list_services and shown again over MCP
- `Feature/AppScalingTest.php`: a number of copies set by hand is sent to the machine straight away and logged
- `Feature/AppScalingTest.php`: the scaling log reads in the reader’s language
- `Feature/AppScalingTest.php`: a scale up that took a while isn’t followed by another for the same spike
- `Feature/MachineServiceTest.php`: viewers can look but not act

**workspace-team** (12)

- `Feature/GoogleTeamAccessTest.php`: someone removed does not come straight back through the domain
- `Feature/WelcomeTest.php`: the trial runs on the plan chosen in the welcome flow
- `Feature/Mcp/TeamToolsTest.php`: the owner cannot be removed and cannot leave
- `Feature/WorkspaceRegistrationTest.php`: the availability check suggests free alternatives for taken names
- `Feature/Mcp/TeamToolsTest.php`: list_members shows custom role names on Scale, and the base role off it (weakened, fixed)
- `Feature/WorkspaceInvitationTest.php`: invitations can be revoked, but only within their workspace
- `Feature/WorkspaceRegistrationTest.php`: with Turnstile set up, signing up needs Cloudflare to say it was a person
- `Feature/TrialTest.php`: the dialog says whether a new workspace gets the trial
- `Feature/TagsTest.php`: a join command with tags puts them on the machine as it enrols, following a merge in between, one per scope
- `Feature/CustomDomainsTest.php`: a hand-off works only for the browser it was made for
- `Feature/CustomDomainsTest.php`: a package’s account routes on a domain open on ours too
- `Feature/WorkspaceMembersTest.php`: members can leave, owners cannot

**mcp-api** (12)

- `Feature/Mcp/WorkspaceToolsTest.php`: list_issues gives what the Home shows, with what each is about and what to do
- `Feature/DashboardThemeTest.php`: CSS that could leak the page or break out of its tag is refused
- `Feature/Mcp/McpServerTest.php`: browsers can reach it: CORS preflight
- `Feature/Mcp/OAuthTest.php`: tokens are bound to the workspace approved, and expire
- `Feature/PricesTest.php`: without prices the panel shows plans and usage with no price
- `Feature/Mcp/McpServerTest.php`: changes made through MCP are credited to the person, via MCP
- `Feature/Mcp/McpSettingsTest.php`: a key that can run commands needs a fresh two-factor code, for MCP and the API alike
- `Feature/Mcp/McpServerTest.php`: read-only connections only see read tools, and calls are logged with secrets hidden
- `Feature/Mcp/InstallMcpTest.php`: behind a tunnel it asks for the gateway name and keeps the token out of the chat
- `Feature/DashboardThemeTest.php`: a palette of a few colours becomes a whole theme, and a dark-only palette keeps the dashboard dark
- `Feature/Mcp/InstallMcpTest.php`: a local install needs no questions past where
- `Feature/Mcp/InstallMcpTest.php`: it isn’t there on self-hosted panels, and answers POST only

**integrations-core** (4)

- `Feature/Integrations/SlackTest.php`: a deploy failing goes to the deploys channel, not alerts, and a channel the app isn’t in fails the post with how to fix it
- `Feature/IntegrationsTest.php`: GitHub is connected from the workspace’s real installations, and connects through the GitHub App when it is set up
- `Feature/Integrations/SlackTest.php`: a deploy notice offers Roll back to the version before, which rolls back as the member and notes it
- `Feature/Integrations/SlackTest.php`: an unlinked Slack user gets a one-time link, and the member who opens it is who the presses run as

**integrations-cloud** (4)

- `Feature/Integrations/IntegrationAccountsTest.php`: the same project can’t be connected twice, but another one can
- `Feature/Integrations/ProxmoxServersTest.php`: deleting the server stops the VM first, then destroys it with its disks and backup jobs
- `Feature/Integrations/IntegrationAccountsTest.php`: credentials never reach the browser or the activity log
- `Feature/Integrations/DigitalOceanServersTest.php`: growing the disk is for good: smaller sizes are no longer offered

**integrations-devnet** (5)

- `Feature/Integrations/GitLabTest.php`: the service page shows commit messages and the deploy each push switch for a GitLab app
- `Feature/Integrations/OpenBaoTest.php`: a self-hosted panel can reach its own OpenBao on a private address when it allows that
- `Feature/Integrations/CloudflareTest.php`: a domain matches the longest connected zone, for the apex, subdomains and wildcards
- `Feature/Integrations/TailscaleTest.php`: add to tailnet makes a one-off key, deploys Tailscale with it, and links the device that turns up
- `Feature/Integrations/GitLabTest.php`: a GitLab deploy clones with the account’s token, sent with the job and never stored

**slice** (7)

- `Feature/Auth/SocialLoginTest.php`: a provider without keys is turned away
- `Feature/Auth/SocialLoginTest.php`: a Google credential is refused while the button is off
- `Feature/MachineIndexTest.php`: outsiders cannot list a workspace machines
- `Feature/Auth/SocialLoginTest.php`: a picture they chose is kept, and other hosts are never fetched
- `Feature/Auth/SocialLoginTest.php`: their Google or GitHub picture becomes their profile picture
- `Feature/McpTermsTest.php`: the MCP terms must be explicitly accepted
- `Feature/Settings/NavLayoutTest.php`: guests cannot change it

**platform** (6)

- `Feature/ThrottlePerRouteTest.php`: each route still keeps to its own limit, per person
- `Feature/WorkspaceAddressTest.php`: invited members can view the workspace
- `Feature/GrantAdminTest.php`: an email with no account is an error, and nobody changes
- `Feature/MailDiagnosticsTest.php`: the log mailer is reported as not sending
- `Feature/ExtensionsTest.php`: a package’s workspace routes get the workspace group’s binding and sign-in checks
- `Feature/GroupsTest.php`: a group can have an icon, removed with it

**fleet-core** (5)

- `Feature/SyncDaemonReleasesTest.php`: the release feed is only copied on self-hosted installs
- `Feature/DaemonConnectTest.php`: a machine joining with a command staff left reads as ServerOS Support, with no IP on either row
- `Feature/DaemonConnectTest.php`: at the machine limit, a new command takes the place of your own unused one, as after a failed install
- `Feature/DaemonInstallScriptTest.php`: a release key that isn’t one is left out of the installer
- `Feature/DaemonReleaseTest.php`: a stable release is offered to machines as soon as it’s registered

**machines** (6)

- `Feature/MachineFirewallTest.php`: SSH, Docker’s ports, and a firewall that’s off are refused before anything is sent
- `Feature/MachinePolicyTest.php`: the welcome flow sets the default policy: a preset from what they run, then what they choose
- `Feature/MachineDisksZfsTest.php`: the datasets of a ZFS pool count once as the pool, and a FUSE mount reporting 16E is left out
- `Feature/ScheduledMaintenanceTest.php`: it starts on time, holds alerts, and the status page says when it ends; with no work it runs its full time
- `Feature/Mcp/MachineToolsTest.php`: checking for updates and reading the result
- `Feature/MachinePolicyTest.php`: managers create, change, make default and delete policies; changes reach the machines that follow them

**projects-code** (6)

- `Feature/ProjectsTest.php`: an app whose deploys all failed shows as failed, keeps its settings to fix, and deletes without touching the machine
- `Feature/GitHubAppTest.php`: an installation removed on GitHub is forgotten here
- `Feature/ProjectsTest.php`: previews need GitHub connected and a machine with Docker, and stop when turned off or when whoever turned them on can’t manage machines
- `Feature/DashboardScreensTest.php`: members can open the new dashboard screens
- `Feature/ProjectsTest.php`: people who can’t manage machines, or outside the workspace, can’t change environments
- `Feature/DokployImportTest.php`: a domain another app on the machine serves needs freeing first, and names it would take get a number

**security-selfhosted** (6)

- `Feature/SupportBundleTest.php`: the bundle has versions, drivers, health checks and the end of the log
- `Feature/PanelHealthTest.php`: only the install’s admins see the panel’s health
- `Feature/InstallPingTest.php`: --show prints exactly what would be sent, and sends nothing
- `Feature/WorkspaceSettingsTest.php`: only the owner can delete a workspace
- `Feature/InstallerTest.php`: in Docker the database is already set up, so that step is skipped, and the address is the install’s
- `Feature/PackageUpdatesTest.php`: machines without a daemon still show on the Updates page, but nothing is sent to them

**ui-shared** (1)

- `Unit/FileBrowserSaveTest.php`: keeps file editor saves consistent when editing or navigating during a write

**tests/js** (4)

- `js/update-picks.test.mjs`: all 4 cases.
