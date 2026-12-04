#!/usr/bin/env node
/**
 * Partitions all remaining port work into domains, checks the partition and writes port/domains.json.
 *
 *   node port/scripts/domains.mjs           # write port/domains.json, print the summary and the coverage check
 *   node port/scripts/domains.mjs --tests   # also print how every test file was placed (evidence, overrides, moves)
 *   node port/scripts/domains.mjs --deps    # also print every cross-domain dependency with the files behind it
 *   node port/scripts/domains.mjs --ui      # also print every UI file and why it went where it did
 *   node port/scripts/domains.mjs --all     # print every problem, not the first 60
 *
 * This file is the source of truth: SLICE and DOMAINS (claims by path, route, name, model stub), the seams,
 * TEST_OVERRIDES and UI_OVERRIDES. Everything else is computed from the repo and port/manifest:
 *
 * - PHP files (app/**, minus models/enums/casts/policies/rules/exceptions, which are ported) belong to the
 *   domain whose `php` claim matches longest (a file path beats its folder). The same claim in two domains
 *   is an error. Files already ported in next/ count as 0 lines.
 * - Routes follow their controller file (a controller file is never split). Closure and vendor routes are
 *   claimed explicitly; api/v1 routes follow the MCP tool they run (api_v1.json).
 * - MCP tools, jobs, commands, listeners, mail and notifications follow their class file; schedule entries
 *   (the union of both editions, keyed by command) follow their command.
 * - Tests go to the domain their evidence points to (App classes, route names, URIs, MCP tool names,
 *   artisan commands, tests/Support fakes), then to the latest-wave domain whose code they use, unless
 *   TEST_OVERRIDES says otherwise. JS tests follow the ui file they import.
 * - UI: pages are claimed by path. Components/lib/composables/types go to the slice when its roots (app.ts,
 *   layouts, slice pages) import them, else to the one ui domain whose pages import them, else ui-shared.
 * - Dependencies: a domain depends on every domain owning (unported) PHP that its files or tests reference.
 *   Same-wave references are allowed (listed as same_wave_links). A reference to a later wave fails the
 *   check unless the referring domain declares a seam for it; each later-wave file called across a seam
 *   gets one stub creator. A test that needs later-wave code always fails the check.
 *
 * Exit code 1 when coverage, disjointness or wave order fails.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
/** The Laravel app (app/, resources/js, tests/...) is read from its last commit (port/oracle/tree.sh). */
const laravel = execFileSync(path.join(repo, 'port/oracle/tree.sh'), { encoding: 'utf8' }).trim();
/** port/... and next/... (the port, now at the repo root) are here; everything else is the Laravel tree. */
const at = (p) => (p.startsWith('port/') ? path.join(repo, p) : p.startsWith('next/') ? path.join(repo, p.slice(5)) : path.join(laravel, p));
const args = new Set(process.argv.slice(2));
const read = (p) => JSON.parse(fs.readFileSync(at(p), 'utf8'));
const srcCache = new Map();
const src = (p) => {
    if (!srcCache.has(p)) srcCache.set(p, fs.readFileSync(at(p), 'utf8'));
    return srcCache.get(p);
};
const lineCount = (p) => src(p).split('\n').length - (src(p).endsWith('\n') ? 1 : 0);
function walk(dir, out = []) {
    const abs = at(dir);
    if (!fs.existsSync(abs)) return out;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(rel, out);
        else out.push(rel);
    }
    return out;
}

// =====================================================================================
// The slice (being ported now by two agents) and the domains.
// =====================================================================================

/** Files already ported in next/ (assigned to an owner for the record, counted as 0 lines). */
const PORTED_PHP = [
    'app/Support/Edition.php',
    'app/Support/DaemonGatewayClient.php',
    'app/Support/DaemonCertificateAuthority.php',
    'app/Support/Audit/AccountEventLine.php',
    'app/Support/Audit/AuditCoverage.php',
    'app/Support/Audit/Device.php',
    'app/Support/Mail/',
    'app/Support/Workspaces/Dashboard.php',
    'app/Console/Commands/DaemonCa.php',
    'app/Console/Commands/RollUpTraffic.php',
    'app/Jobs/SendNtfy.php',
    'app/Http/Controllers/LocaleController.php',
    'app/Http/Requests/UpdateWorkspaceRequest.php',
    'app/Mail/',
    'app/Notifications/',
    'app/Events/',
];

/** PHP not in the partition universe: ported wholesale (port/STUBS.md lists the gaps, claimed below as modelStubs). */
const OUT_OF_UNIVERSE = ['app/Models/', 'app/Enums/', 'app/Casts/', 'app/Policies/', 'app/Rules/', 'app/Exceptions/'];

const SLICE = {
    name: 'slice',
    track: 'slice',
    wave: 0,
    brief:
        'Being ported now: Fortify sign-in/registration/reset/verification, passkeys, 2FA, social login, account settings (routes/settings.php), ' +
        'workspace resolution and HandleInertiaRequests shared props, the Machines index and the machine page shell (MachineController), ' +
        'and the UI foundation (components/ui, layouts and everything they import, auth and settings pages). ' +
        'Boundary rule: the slice owns the MachineShow page file but not the tab panels it imports (ui-machine-panels owns those).',
    php: [
        'app/Actions/Fortify/',
        'app/Concerns/',
        'app/Providers/FortifyServiceProvider.php',
        'app/Http/Controllers/Auth/',
        'app/Http/Controllers/Settings/',
        'app/Http/Controllers/MachineController.php',
        'app/Http/Requests/Settings/',
        'app/Http/Responses/',
        'app/Http/Resources/MachineResource.php',
        'app/Http/Middleware/', // ported except the stubs claimed by domains below
        'app/Support/Auth/PasskeySignIn.php',
        'app/Support/Auth/DisposableEmail.php',
        'app/Support/Auth/PublicMailDomains.php',
        'app/Support/Auth/SignUps.php',
        'app/Support/Auth/Turnstile.php',
        'app/Support/LastSignIn.php',
        'app/Listeners/SignOutOtherSessions.php',
    ],
    routes: [
        { action: /^Laravel\\(Fortify|Passkeys)\\/ },
        { name: 'well-known.passkeys' },
        { key: 'GET|HEAD settings/appearance' },
        { action: /^Illuminate\\Routing\\RedirectController$/ }, // settings -> settings/profile
        { name: 'workspace.settings' }, // {workspace}/settings closure redirect
    ],
    modelStubs: ['Workspace->satisfiesTwoFactor()', 'Workspace->toPageProps()', 'vendor/laravel/framework'],
    tests: ['tests/Feature/Auth/', 'tests/Feature/Settings/'],
    // UI: roots whose whole import closure is the slice's.
    uiRoots: ['resources/js/app.ts', 'resources/js/ssr.ts', 'resources/js/layouts/'],
    pages: ['resources/js/pages/auth/', 'resources/js/pages/settings/', 'resources/js/pages/workspace/Machines.vue', 'resources/js/pages/workspace/MachineShow.vue', 'resources/js/pages/Dashboard.vue'],
    // MachineShow is owned (page file) but not a root: its tab panels belong to ui-machine-panels.
    pageNotRoot: ['resources/js/pages/workspace/MachineShow.vue'],
    ui: ['resources/js/components/ui/', 'resources/js/components/auth/', 'resources/js/types/'],
};

const DOMAINS = [
    // ------------------------------------------------------------------ wave 1: foundations
    {
        name: 'platform',
        track: 'server',
        wave: 1,
        brief:
            'Cross-cutting foundations every other domain calls. AuditContext and the Audited/NotAudited attributes (AuditCoverage is ported and fails write tests until AuditContext records), Activity lines/groups and Activity::record/system, ' +
            'account events (RecordAccountEvents listener, AccountEvent::record/lockout), admin pages, impersonation/view-as (TrackViewAs, AdminAction), Extensions (the plugin seam: nav/settings items, billing, prices, trial cards, sign-in/up hooks; binds the `entitlements`/`trialCards` container keys), ' +
            'Entitlements and plans (plans:* commands), licensing, tags, saved views, theme builder/sharing, docs, setup guide, brand, error page, stats, workspace slugs, CreateWorkspace, Google team sign-in (GoogleTeamAccess/GoogleIdToken, RequireWorkspaceGoogleSignIn), ' +
            'and small helpers everyone parses with: AppReleases/ServiceLabels/ContainerNames (service and container naming), DaemonFacts, MachinePolicies/MachineMetadata (+ ApplyMachinePolicy job), ConsoleLock, HostResolver (the pinned DNS resolver every outbound HTTP client and test fake goes through), InstallPing. ' +
            'Owns the framework closure routes (/, up, storage/{path}, pulse and its Livewire assets) and the scheduler heartbeat. No external services; tests are DB + Inertia prop assertions, Http::fake for Google ID tokens.',
        php: [
            'app/Support/DaemonFacts.php',
            'app/Http/Middleware/RequireWorkspaceGoogleSignIn.php',
            'app/Support/Auth/GoogleIdToken.php',
            'app/Support/Auth/GoogleTeamAccess.php',
            'app/Support/ConsoleLock.php',
            'app/Jobs/ApplyMachinePolicy.php',
            'app/Support/Machines/MachineMetadata.php',
            'app/Support/Machines/MachinePolicies.php',
            'app/Support/Deploys/AppReleases.php',
            'app/Support/Deploys/ServiceLabels.php',
            'app/Support/Deploys/ContainerNames.php',
            'app/Support/InstallPing.php',
            'app/Actions/Workspaces/CreateWorkspace.php',
            'app/Support/Monitors/HostResolver.php',
            'app/Providers/AppServiceProvider.php',
            'app/Http/Controllers/Controller.php',
            'app/Jobs/SendNtfy.php',
            'app/Support/Audit/',
            'app/Support/Activity/',
            'app/Support/Admin/',
            'app/Support/Extensions/',
            'app/Support/Entitlements/',
            'app/Support/Licensing/',
            'app/Support/Tags/',
            'app/Support/SavedViews/',
            'app/Support/Theme/',
            'app/Support/Docs/',
            'app/Support/Stats/',
            'app/Support/Sentry/Scrub.php',
            'app/Support/Brand.php',
            'app/Support/Edition.php',
            'app/Support/ErrorPage.php',
            'app/Support/ProviderAvatar.php',
            'app/Support/CachedSsrGateway.php',
            'app/Support/SchedulerHeartbeat.php',
            'app/Support/SetupGuide.php',
            'app/Support/WorkspaceSlugs.php',
            'app/Support/Workspaces/',
            'app/Support/TeamPush.php',
            'app/Support/Mail/',
            'app/Listeners/RecordAccountEvents.php',
            'app/Http/Middleware/TrackViewAs.php',
            'app/Http/Middleware/RecordWorkspaceVisit.php',
            'app/Http/Controllers/ActivityController.php',
            'app/Http/Controllers/TagController.php',
            'app/Http/Controllers/SavedViewController.php',
            'app/Http/Controllers/ThemeShareController.php',
            'app/Http/Controllers/WorkspaceThemeController.php',
            'app/Http/Controllers/SetupGuideController.php',
            'app/Http/Controllers/HelpController.php',
            'app/Http/Controllers/RobotsTxtController.php',
            'app/Http/Controllers/PanelVersionController.php',
            'app/Http/Controllers/DashboardRedirectController.php',
            'app/Http/Controllers/ImpersonationController.php',
            'app/Http/Controllers/MailDiagnosticsController.php',
            'app/Http/Controllers/UnsubscribeController.php',
            'app/Http/Controllers/LocaleController.php',
            'app/Http/Controllers/CommunityLicenseController.php',
            'app/Console/Commands/GrantAdmin.php',
            'app/Console/Commands/CloseStaleViewAs.php',
            'app/Console/Commands/ExpireManualPlans.php',
            'app/Console/Commands/EndPlanGrace.php',
            'app/Console/Commands/CheckReservedSlugs.php',
            'app/Events/EmailUnsubscribed.php',
            'app/Events/WorkspaceCreated.php',
            'app/Mail/TestEmail.php',
            'app/Notifications/EmailChanged.php',
        ],
        routes: [
            { name: 'home' },
            { name: 'pulse' },
            { key: 'GET|HEAD up' },
            { name: 'storage.local' },
            { name: 'storage.local.upload' },
            { uri: /^livewire-[0-9a-f]+\// },
        ],
        commands: ['inspire'],
        schedule: ['scheduler-heartbeat'],
        modelStubs: [
            'AccountEvent::record()',
            'AccountEvent::fromStaff()',
            'AccountEvent::lockout()',
            'AccountEvent::forPerson()',
            'AccountEvent::forStaff()',
            'AccountEvent::staffRow()',
            'Activity::record()',
            'Activity::system()',
            'AdminAction::record()',
            'AdminAction::recordForSession()',
            'AdminAction::recordSave()',
            'AdminAction::targets()',
            'AdminAction::typeOf()',
            'AdminAction scope about (scopeAbout)',
            'AdminAction::historyFor()',
            'ImpersonationSession->finish()',
            'Workspace->billingSummary()',
            'app/Enums/Plan.php',
            'app/Enums/Currency.php',
            'app/Support/Edition.php',
            'app/Models/Workspace.php:107',
            'app/Exceptions/MachineLimitReached.php',
            'trialCards',
            'entitlements',
        ],
        seams: {
            'mcp-api':
                'Extensions lets packages add MCP tools and OAuth audiences: Extensions calls McpContext/Tool/OAuthAudience/WorkspaceAudience through stubs until mcp-api lands.',
            'integrations-core':
                'ActivityLine formats durations with MonitorAlerts::duration: port that pure helper into the stub module.',
            'apps-deploy':
                'AppReleases::parse asks AppDeploys::isApp (pure helper: port it into the stub); AppServiceProvider binds StoredGitHubApp.',
            'workspace-team':
                'AppServiceProvider binds `customDomains.dashboardHostFor` to CustomDomains; the default (no custom hosts) holds until workspace-team binds it.',
            'fleet-core':
                'AppServiceProvider registers dev:daemon and dev:node (local only): fleet-core registers them itself.',
            'workflows-ai':
                'AppServiceProvider registers dev:agents (local only): workflows-ai registers it itself.',
        },
    },
    {
        name: 'fleet-core',
        track: 'server',
        wave: 2,
        brief:
            'The machine side of the wire and fleet state. The gateway API the daemon calls (DaemonGatewayController: ingest, job polling, hello, releases; enrol), DaemonJobQueue (the daemon_jobs state machine every machine action goes through), DaemonUpdates and panel updates/backups (Support/Updates), ' +
            'Health (WorkspaceHealth issues, Machine/ServiceWatcher, JobAlerts, weekly summary), StatusReport naming, search, firewall rules, the security scan parser, file jobs, DeployFailure (DaemonJob::toPageProps), connect flow, install script, join command, daemon release commands, dev:daemon/dev:node. ' +
            'The gateway hub calls into eight later domains through stubs (see seams): ingest of logs, vitals, packages, traffic, workflows. Wire fixtures in next/tests/fixtures/daemon; tests use tests/Support/Daemon + FakeGateway (ported). DaemonGatewayClient and the CA are already ported.',
        php: [
            'app/Support/Updates/',
            'app/Http/Controllers/SearchController.php',
            'app/Support/StatusPages/StatusReport.php',
            'app/Support/Health/',
            'app/Support/Logs/LogSkipRules.php',
            'app/Support/Machines/CloudflareTunnel.php',
            'app/Support/DaemonGatewayClient.php',
            'app/Support/DaemonCertificateAuthority.php',
            'app/Support/DaemonJobQueue.php',
            'app/Support/DaemonUpdates.php',
            'app/Support/Firewall.php',
            'app/Support/SecurityScan.php',
            'app/Support/Deploys/DeployFailure.php',
            'app/Support/Files/',
            'app/Actions/Machines/CreateJoinCommand.php',
            'app/Http/Controllers/Api/DaemonGatewayController.php',
            'app/Http/Controllers/Api/DaemonEnrolController.php',
            'app/Http/Controllers/Api/DaemonReleaseController.php',
            'app/Http/Controllers/DaemonConnectController.php',
            'app/Http/Controllers/DaemonInstallScriptController.php',
            'app/Http/Controllers/DaemonJobController.php',
            'app/Http/Controllers/ConsoleLockController.php',
            'app/Console/Commands/DaemonCa.php',
            'app/Console/Commands/PushDaemonUpdate.php',
            'app/Console/Commands/RegisterDaemonRelease.php',
            'app/Console/Commands/SyncDaemonReleases.php',
            'app/Console/Dev/DevDaemon.php',
            'app/Console/Dev/DevNode.php',
        ],
        modelStubs: ['DaemonJob->toPageProps()'],
        seams: {
            'machines':
                'Gateway ingest hands vitals, disks, SSH access, package and daemon-update reports to the machines modules.',
            'apps-deploy':
                'Gateway and DaemonJobQueue finish deploys (DeployOnPush, AppDeploys, AppDatabase, AppLimits, GitHubApp) and traffic switches (Traffic/*).',
            'services-scaling':
                'Gateway and DaemonJobQueue call back into AppNodes, AppScaling and DatabaseConsole.',
            'projects-code':
                'Gateway reports project network, links and data, and README facts.',
            'monitors-logs':
                'Gateway ingest of log lines (LogIngest) and backup results (BackupRunner).',
            'integrations-devnet':
                'Gateway and DaemonJobQueue point Cloudflare DNS, sync GitLab hooks/repos and record Sentry releases.',
            'workflows-ai':
                'Gateway events resume workflows (WorkflowEngine, WorkflowEvents) and fix runs (FixRunner).',
            'security-selfhosted':
                'Gateway image-update reports (ImageUpdates).',
        },
    },
    {
        name: 'mcp-api',
        track: 'server',
        wave: 2,
        brief:
            'The MCP server core (McpServer JSON-RPC, Tool, Schema, ToolRegistry/ToolGroup, McpContext, Present, Scopes), MCP OAuth 2.1 (metadata, dynamic registration, consent, token, audiences), the server card, MCP install on the main domain, usage metering, ' +
            'the REST /api/v1 layer generated from tools (ApiRoutes/ApiRunner/OpenApi, AuthenticateApiKey middleware), workspace MCP and API key settings, and the Workspace and Theme tool groups. Every other tool group plugs into ToolRegistry and its api/v1 routes run through ApiRunner. ' +
            'Token SHA-256 hashes and prefixes must match (FACTS.md). Tests use mcpKey/mcpRequest/mcpCall from the harness.',
        php: [
            'app/Mcp/Tools/ThemeTools.php',
            'app/Mcp/Tools/Theme/',
            'app/Mcp/McpContext.php',
            'app/Mcp/McpServer.php',
            'app/Mcp/Present.php',
            'app/Mcp/Schema.php',
            'app/Mcp/Scopes.php',
            'app/Mcp/Tool.php',
            'app/Mcp/ToolError.php',
            'app/Mcp/ToolGroup.php',
            'app/Mcp/ToolRegistry.php',
            'app/Mcp/Support/',
            'app/Mcp/Install/',
            'app/Mcp/Tools/Workspace/',
            'app/Mcp/Tools/WorkspaceTools.php',
            'app/Support/Mcp/',
            'app/Api/',
            'app/Http/Middleware/AuthenticateApiKey.php',
            'app/Http/Controllers/Mcp/',
            'app/Http/Controllers/Api/V1/',
            'app/Http/Controllers/WorkspaceMcpController.php',
            'app/Http/Controllers/WorkspaceApiController.php',
        ],
        routes: [{ key: 'OPTIONS mcp@{workspace}.localhost' }, { key: 'OPTIONS mcp@localhost' }, { key: 'OPTIONS {workspace:slug}/mcp' }, { key: 'OPTIONS oauth/{endpoint}' }, { key: 'OPTIONS .well-known/{document}' }],
        seams: {
            'workflows-ai':
                'The MCP settings page shows the AI features (AiFeatures, WorkspaceAiController props).',
        },
    },
    {
        name: 'integrations-core',
        track: 'server',
        wave: 2,
        brief:
            'The integration framework and everything that alerts. Provider/ProviderClient, capabilities, the provider registry (IntegrationProviders: later families fill their entries, see seams) and catalogue, WorkspaceIntegrations, connected accounts and OAuth connect, routing, ' +
            'the cloud-server contracts (Integrations/Servers: ServerOperations, CloudServers, sizes, regions, cloud-init) and CloudServerController, incident routing (Incidents/*), chat (Chat/*: commands, targets, links), ' +
            'monitors and alert delivery (Support/Monitors: MonitorRunner/Probe/Service/Report/Settings, AlertKinds, MonitorAlerts, TelegramAlerts), and the chat/alerting providers: Slack (signed requests, slash commands, Block Kit, HandleSlackRequest job), Discord (Ed25519 interactions), Teams, Telegram, PagerDuty, Linear. ' +
            'AdvanceIntegrationOperation/DeliverIntegrationEvent jobs, integrations:incidents. Fakes: FakeSlack, FakeDiscord, FakeTeams, FakeTelegram, FakePagerDuty, FakeLinear; signatures must match byte for byte.',
        php: [
            'app/Support/Monitors/',
            'app/Support/Integrations/Capability.php',
            'app/Support/Integrations/ConnectField.php',
            'app/Support/Integrations/ConnectedAccount.php',
            'app/Support/Integrations/ConnectsWithOAuth.php',
            'app/Support/Integrations/HasAccountPage.php',
            'app/Support/Integrations/HostsRepositories.php',
            'app/Support/Integrations/IntegrationCatalogue.php',
            'app/Support/Integrations/IntegrationFailed.php',
            'app/Support/Integrations/IntegrationProviders.php',
            'app/Support/Integrations/KeepsCredentials.php',
            'app/Support/Integrations/PinnedAddress.php',
            'app/Support/Integrations/PostsToChannels.php',
            'app/Support/Integrations/Provider.php',
            'app/Support/Integrations/ProviderClient.php',
            'app/Support/Integrations/WorkspaceIntegrations.php',
            'app/Support/Integrations/Servers/',
            'app/Support/Integrations/Incidents/',
            'app/Support/Integrations/Chat/',
            'app/Http/Controllers/IntegrationController.php',
            'app/Http/Controllers/IntegrationOAuthController.php',
            'app/Http/Controllers/IntegrationRoutingController.php',
            'app/Http/Controllers/CloudServerController.php',
            'app/Jobs/AdvanceIntegrationOperation.php',
            'app/Jobs/DeliverIntegrationEvent.php',
            'app/Console/Commands/SweepIntegrationIncidents.php',
            // chat and alerting providers
            'app/Support/Integrations/Slack/',
            'app/Support/Integrations/Discord/',
            'app/Support/Integrations/Teams/',
            'app/Support/Integrations/Telegram/',
            'app/Support/Integrations/PagerDuty/',
            'app/Support/Integrations/Linear/',
            'app/Http/Controllers/ChatAccountController.php',
            'app/Http/Controllers/ChatChannelsController.php',
            'app/Http/Controllers/DiscordConnectionController.php',
            'app/Http/Controllers/DiscordInteractionController.php',
            'app/Http/Controllers/SlackLinkController.php',
            'app/Http/Controllers/TelegramWebhookController.php',
            'app/Http/Controllers/Api/SlackController.php',
            'app/Jobs/HandleSlackRequest.php',
        
            // alert delivery (monitor, job, update and vulnerability alerts all go out through here)
        ],
        modelStubs: ['Integration->provider()'],
        seams: {
            'integrations-cloud':
                'IntegrationProviders names the cloud server providers: each family fills its entry when it lands.',
            'apps-deploy':
                'Slack slash commands deploy and roll back (AppVersions, Deploy tools, AppVersionController); WorkspaceIntegrations lists the GitHub App.',
            'machines':
                'Chat commands start and end maintenance (MaintenanceController).',
            'monitors-logs':
                'IntegrationProviders names the R2/B2 storage providers; MonitorRunner notifies status page subscribers (StatusSubscriptions).',
            'integrations-devnet':
                'IntegrationProviders names the devnet providers; incident routing and account pages read SentryProvider.',
            'workflows-ai':
                'IntegrationProviders names the AI providers; WorkspaceIntegrations lists AI accounts.',
        },
    },
    // ------------------------------------------------------------------ wave 2
    {
        name: 'apps-deploy',
        track: 'server',
        wave: 3,
        brief:
            'Deploying apps. DeployRequest (the single entry for every deploy), AppDeploys, build settings, image deploys (ImageReference), env files, git remotes and deploy keys, deploy hooks and deploy-on-push (GitHub/GitLab webhooks), releases/versions/rollback, app domain changes and domain checks, commits, ' +
            'site switches (maintenance/HTTPS/reverse proxy), app limits, site and existing-sites traffic (Traffic/*, traffic:roll-up is ported), the GitHub App client, deploy sources (zip uploads), service templates and the repository detector, app install stats, and the Deploy MCP tools. ' +
            'All work is DaemonJobQueue jobs; tests use Http::fake for GitHub plus the daemon fakes; ComposeDeploy/RepositoryInspect read tests/Fixtures. The largest server domain with workflows-ai.',
        php: [
            'app/Support/Projects/AppSettings.php',
            'app/Support/Projects/Placement.php',
            'app/Console/Commands/RunAppSchedules.php',
            'app/Support/Deploys/AppSchedules.php',
            'app/Support/Stats/AppInstalls.php',
            'app/Console/Commands/RollUpTraffic.php',
            'app/Http/Controllers/MachineTrafficController.php',
            'app/Mcp/Tools/Deploy/ListSiteTraffic.php',
            'app/Mcp/Tools/Deploy/GetSiteTraffic.php',
            'app/Mcp/Tools/Deploy/ChangeSiteLogging.php',
            'app/Support/Traffic/',
            'app/Support/Images/ImageReference.php',
            'app/Support/Domains/DomainResolver.php',
            'app/Support/Domains/DomainCheck.php',
            'app/Support/Deploys/',
            'app/Support/DeploySources/',
            'app/Support/ServiceTemplates/',
            'app/Support/GitHub/',
            'app/Http/Controllers/AppDeployController.php',
            'app/Http/Controllers/AppVersionController.php',
            'app/Http/Controllers/MachineDeployController.php',
            'app/Http/Controllers/Api/DeployHookController.php',
            'app/Http/Controllers/Api/GitSourceController.php',
            'app/Http/Controllers/DeployKeyController.php',
            'app/Http/Controllers/DeploySourceController.php',
            'app/Http/Controllers/DomainCheckController.php',
            'app/Http/Controllers/GitHubWebhookController.php',
            'app/Jobs/RedeployImageApp.php',
            'app/Events/DeployQueued.php',
            'app/Console/Commands/PruneDeploySources.php',
            'app/Console/Commands/ReleaseWaitingDeploys.php',
            'app/Console/Commands/BackfillAppInstalls.php',
            'app/Mcp/Tools/Deploy/',
            'app/Mcp/Tools/DeployTools.php',
        ],
        seams: {
            'workflows-ai':
                'GitHub push webhooks start release workflows (WorkflowEngine).',
            'services-scaling':
                'The app page and get_app show scaling (AppScaling).',
            'projects-code':
                'Push webhooks open previews (Previews), deploy pages read project connections (Connections, ProjectFacts).',
            'integrations-devnet':
                'GitLab hooks/repos for versions and commit messages, Cloudflare DNS for domain checks, Docker Hub for image redeploys.',
        },
    },
    {
        name: 'machines',
        track: 'server',
        wave: 3,
        brief:
            "Everything about a machine beyond the slice's index and page shell: settings, metadata, policies UI, groups, disks/disk usage/vitals/usage history, files, firewall, security scan, SSH access grants (SshAccessNotice), Cloudflare tunnels, region places, " +
            'scheduled maintenance (maintenance:tick, MaintenanceController), package updates and rollouts (PackageUpdates/Rollouts/Holds, CheckMachineUpdates job, updates:check-due, updates:tick), daemon update notices, clearing machine data (MachineDataEraser, ClearMachineData job), ' +
            'cloud server actions on a machine (MachineServerController over the Integrations/Servers contracts), and the Machine MCP tools. machines:watch, ssh-access:end. Tests drive the daemon fakes (tests/Support/Daemon, FakeGateway) and FakeHetzner for server actions.',
        php: [
            'app/Console/Commands/TickRollouts.php',
            'app/Console/Commands/CheckDueUpdates.php',
            'app/Jobs/CheckMachineUpdates.php',
            'app/Http/Controllers/MachineUpdatesController.php',
            'app/Support/Machines/DaemonUpdateNotices.php',
            'app/Support/Machines/PackageUpdates.php',
            'app/Support/Machines/PackageRollouts.php',
            'app/Support/Machines/PackageHolds.php',
            'app/Console/Commands/MaintenanceTick.php',
            'app/Http/Controllers/MaintenanceController.php',
            'app/Support/Maintenance/',
            'app/Support/Machines/',
            'app/Http/Controllers/MachineSettingsController.php',
            'app/Http/Controllers/MachineServerController.php',
            'app/Http/Controllers/MachineSshAccessController.php',
            'app/Http/Controllers/MachineMetadataController.php',
            'app/Http/Controllers/WorkspaceMachinePolicyController.php',
            'app/Http/Controllers/MachineDiskUsageController.php',
            'app/Http/Controllers/MachineDataController.php',
            'app/Http/Controllers/MachineFileController.php',
            'app/Http/Controllers/MachineFirewallController.php',
            'app/Http/Controllers/MachineScanController.php',
            'app/Http/Controllers/MachineTunnelController.php',
            'app/Jobs/ClearMachineData.php',
            'app/Console/Commands/WatchMachines.php',
            'app/Console/Commands/EndSshAccess.php',
            'app/Notifications/SshAccessNotice.php',
            'app/Mcp/Tools/Machine/',
            'app/Mcp/Tools/MachineTools.php',
        ],
        modelStubs: ['Machine->volumes()', 'Machine->fullestDisk()', 'MachinePolicy->appliesTo()'],
        seams: {
            'security-selfhosted':
                'list_package_updates reuses the Updates page query (UpdatesController).',
            'services-scaling':
                'get_machine lists scheduled tasks (ScheduledTasks).',
            'integrations-devnet':
                'The settings page lists Tailscale devices (TailscaleDevices).',
        },
    },
    {
        name: 'workspace-team',
        track: 'server',
        wave: 3,
        brief:
            'Workspaces and the people in them: create/update/delete, members, roles and custom roles (role ceiling), invitations and join requests, verified email domains (DNS TXT/MX lookups: fake the resolver), custom and wildcard domains ' +
            '(CustomDomains, ResolveCustomDomain/SendToCustomDomain middleware, binds `customDomains.dashboardHostFor`), registry credentials, welcome/onboarding, workspace switcher/pins/index/availability, moving machines between workspaces (MoveMachines), and the Team and Tag MCP tools. ' +
            'domains:check, email-domains:recheck. Notifications are ported. Owns WorkspaceRegistrationTest (sign-up creates the workspace) and TagsTest.',
        php: [
            'app/Mcp/Tools/TagTools.php',
            'app/Mcp/Tools/Tag/',
            'app/Support/Domains/',
            'app/Support/Auth/EmailDomainVerifier.php',
            'app/Support/Auth/MailExchangers.php',
            'app/Support/Auth/TxtRecords.php',
            'app/Actions/Machines/MoveMachines.php',
            'app/Support/Machines/MovableMachines.php',
            'app/Http/Requests/DeleteWorkspaceRequest.php',
            'app/Http/Requests/InviteMemberRequest.php',
            'app/Http/Requests/StoreWorkspaceRequest.php',
            'app/Http/Requests/UpdateMemberRoleRequest.php',
            'app/Http/Requests/UpdateWorkspaceRequest.php',
            'app/Http/Middleware/ResolveCustomDomain.php',
            'app/Http/Middleware/SendToCustomDomain.php',
            'app/Http/Controllers/WorkspaceController.php',
            'app/Http/Controllers/WorkspaceMemberController.php',
            'app/Http/Controllers/WorkspaceInvitationController.php',
            'app/Http/Controllers/InvitationController.php',
            'app/Http/Controllers/WorkspaceJoinRequestController.php',
            'app/Http/Controllers/WorkspaceCustomRoleController.php',
            'app/Http/Controllers/WorkspaceGoogleSignInController.php',
            'app/Http/Controllers/WorkspaceEmailDomainController.php',
            'app/Http/Controllers/WorkspaceDomainController.php',
            'app/Http/Controllers/WorkspaceRegistryController.php',
            'app/Http/Controllers/WorkspaceWelcomeController.php',
            'app/Http/Controllers/WorkspaceOnboardingController.php',
            'app/Http/Controllers/WorkspaceIndexController.php',
            'app/Http/Controllers/WorkspaceSwitchController.php',
            'app/Http/Controllers/WorkspacePinController.php',
            'app/Http/Controllers/WorkspaceAvailabilityController.php',
            'app/Console/Commands/CheckDomains.php',
            'app/Console/Commands/RecheckEmailDomains.php',
            'app/Notifications/AccountCreatedForYou.php',
            'app/Notifications/WorkspaceInvitationSent.php',
            'app/Notifications/WorkspaceJoinRequested.php',
            'app/Mcp/Tools/Team/',
            'app/Mcp/Tools/TeamTools.php',
        ],
        modelStubs: ['WorkspaceInvitation->sentBy()', 'app/Models/Membership.php', 'customDomains.dashboardHostFor'],
        seams: {
            'services-scaling':
                'MoveMachines moves app copies along (AppNodes).',
            'projects-code':
                'MoveMachines rewires the project network (ProjectNetwork); the tag tools resolve project refs (Project tools).',
        },
    },
    // ------------------------------------------------------------------ wave 3
    {
        name: 'services-scaling',
        track: 'server',
        wave: 4,
        brief:
            'Services on machines and apps across machines. The service page and index, service actions (start/stop/restart/repair/hide/rename/icons), groups, cloning (ServiceClones), detection, Docker panel actions, database consoles, scheduled tasks, jobs list/retry/cancel, run-command, the Service MCP tools; ' +
            'app nodes/copies (AppNodes, incl. the Machine deleting hook machineLeaving, so MachineDeleteTest lives here), scaling and the autoscaler (apps:autoscale, onOneServer), app schedules (apps:run-schedules). ' +
            'All side effects are DaemonJobQueue jobs; tests assert queued daemon jobs, use the daemon fakes and time travel. No external services.',
        php: [
            'app/Support/Databases/',
            'app/Support/ScheduledTasks.php',
            'app/Support/Machines/ServiceClones.php',
            'app/Http/Controllers/MachineServiceController.php',
            'app/Http/Controllers/ServiceController.php',
            'app/Http/Controllers/ServiceDetectController.php',
            'app/Http/Controllers/ServiceGroupController.php',
            'app/Http/Controllers/MachineDockerController.php',
            'app/Mcp/Tools/Service/',
            'app/Mcp/Tools/ServiceTools.php',
            // app copies, scaling and traffic
            'app/Support/Deploys/AppNodes.php',
            'app/Support/Deploys/AppScaling.php',
            'app/Support/Deploys/Autoscaler.php',
            'app/Support/Deploys/ScalingReason.php',
            'app/Http/Controllers/AppScalingController.php',
            'app/Http/Controllers/AppSiteController.php',
            'app/Console/Commands/AutoscaleApps.php',
        
        ],
        modelStubs: ['Machine deleting hook (machineLeaving)'],
        seams: {},
    },
    {
        name: 'projects-code',
        track: 'server',
        wave: 4,
        brief:
            'Projects (environments, previews, placement, connections, project network, links, facts), the Code area (code plan, GitHub-backed repos, diffs, review changes, workspace export), GitHub App setup/connection/repository pickers, ' +
            'machine READMEs (ReadmeFacts/Words/Markdown, WriteMachineReadme job), Dokploy imports (DokployApi/Bundle/Snapshot/Preview, scrypt, ReadImport job), and the Project and Import MCP tools. projects:tick, imports:tidy. ' +
            'Tests fake GitHub over Http::fake; Dokploy imports read tests/Fixtures.',
        php: [
            'app/Jobs/WriteMachineReadme.php',
            'app/Http/Controllers/MachineReadmeController.php',
            'app/Support/Machines/Readme/',
            'app/Support/Projects/',
            'app/Support/Code/',
            'app/Support/Imports/',
            'app/Http/Controllers/ProjectController.php',
            'app/Http/Controllers/WorkspaceCodeController.php',
            'app/Http/Controllers/GitHubAppSetupController.php',
            'app/Http/Controllers/GitHubConnectionController.php',
            'app/Http/Controllers/GitHubRepositoryController.php',
            'app/Http/Controllers/ImportController.php',
            'app/Jobs/ReadImport.php',
            'app/Console/Commands/ProjectsTick.php',
            'app/Console/Commands/TidyImports.php',
            'app/Mcp/Tools/Project/',
            'app/Mcp/Tools/ProjectTools.php',
            'app/Mcp/Tools/Import/',
            'app/Mcp/Tools/ImportTools.php',
        ],
        seams: {},
    },
    {
        name: 'workflows-ai',
        track: 'server',
        wave: 4,
        brief:
            'Workflows (WorkflowEngine graph runner, steps, templates, schedule, release spec, agent spec; workflows:tick every 30s), agent tasks (AgentTasks, OpenAgentPullRequest job, agents:dispatch), fixes (FixRunner/Diagnoser, DiagnoseFix job), ' +
            'AI providers and features (AiProviders, compatible endpoints, usage log, workspace AI keys, Integrations/Ai accounts), the assistant (AssistantAgent, AgentChat, GroqStream: a streamed response endpoint), Sentry AI traces, and the Workflow and Agent MCP tools. ' +
            'Last wave: nearly every domain calls into it through seams. Fakes: FakeAiProviders (OpenAI/Anthropic/Groq/OpenRouter/Ollama via Http::fake), FakeSentry, FakeN8n (N8nTest lives here). Largest server domain; split assistant/fixes off if it runs long.',
        php: [
            'app/Support/Integrations/Ai/',
            'app/Support/Workflows/',
            'app/Support/Agents/',
            'app/Support/Fixes/',
            'app/Support/Ai/',
            'app/Support/Assistant/',
            'app/Support/Sentry/AiTrace.php',
            'app/Http/Controllers/WorkflowController.php',
            'app/Http/Controllers/AgentTaskController.php',
            'app/Http/Controllers/FixController.php',
            'app/Http/Controllers/AssistantController.php',
            'app/Http/Controllers/WorkspaceAiController.php',
            'app/Http/Controllers/StartWithAgentsController.php',
            'app/Jobs/DiagnoseFix.php',
            'app/Jobs/OpenAgentPullRequest.php',
            'app/Console/Commands/TickWorkflows.php',
            'app/Console/Commands/DispatchAgents.php',
            'app/Console/Dev/DevAgents.php',
            'app/Notifications/WorkflowMessage.php',
            'app/Mcp/Tools/Workflow/',
            'app/Mcp/Tools/WorkflowTools.php',
            'app/Mcp/Tools/Agent/',
            'app/Mcp/Tools/AgentTools.php',
        ],
        seams: {},
    },
    {
        name: 'monitors-logs',
        track: 'server',
        wave: 3,
        brief:
            'Watching and keeping data. Monitor pages and the Monitor MCP tools (the runner itself is in integrations-core), status pages (public pages, embeds, OG images, incidents, email subscriptions with confirm/unsubscribe mail, Discord embeds, fleet reports) and the StatusPage MCP tools, the workspace home page, ' +
            'logs (gateway ingest, LogBuffer flushed every minute, LogStore incl. bring-your-own store, levels, counts, quota, deletion via DeleteLogLines), workspace metrics (endpoint, tokens), backups (BackupRunner, receivers, destinations, S3 probe) and object storage providers (R2, Backblaze B2, BackupStorage), the Log and Backup MCP tools. ' +
            'monitors:run (every 30s), logs:*, backups:run-due, summaries:send, model:prune ChatPost. Fakes: FakeR2/FakeCloudflare (R2 API), FakeB2; probes use Http::fake and HostResolver.',
        php: [
            'app/Support/Logs/',
            'app/Support/Metrics/',
            'app/Support/Backups/',
            'app/Support/Integrations/Storage/',
            'app/Support/Integrations/R2/',
            'app/Support/Integrations/Backblaze/',
            'app/Http/Controllers/LogController.php',
            'app/Http/Controllers/WorkspaceLogStoreController.php',
            'app/Http/Controllers/MetricsController.php',
            'app/Http/Controllers/BackupController.php',
            'app/Http/Controllers/BackupDestinationController.php',
            'app/Http/Controllers/BackupStorageController.php',
            'app/Jobs/DeleteLogLines.php',
            'app/Console/Commands/PruneLogs.php',
            'app/Console/Commands/FlushLogBuffers.php',
            'app/Console/Commands/RelevelLogs.php',
            'app/Console/Commands/BackfillLogCounts.php',
            'app/Console/Commands/RunDueBackups.php',
            'app/Mcp/Tools/Log/',
            'app/Mcp/Tools/LogTools.php',
            'app/Mcp/Tools/Backup/',
            'app/Mcp/Tools/BackupTools.php',
        
            'app/Support/StatusPages/',
            'app/Http/Controllers/MonitorController.php',
            'app/Http/Controllers/PublicStatusController.php',
            'app/Http/Controllers/StatusIncidentController.php',
            'app/Http/Controllers/StatusSubscriptionController.php',
            'app/Http/Controllers/WorkspaceStatusPageController.php',
            'app/Http/Controllers/WorkspaceHomeController.php',
            'app/Console/Commands/RunMonitors.php',
            'app/Console/Commands/SendWeeklySummaries.php',
            'app/Mail/StatusPageUpdate.php',
            'app/Mail/StatusSubscribeConfirm.php',
            'app/Notifications/MonitorAlert.php',
            'app/Notifications/WeeklySummaryMail.php',
            'app/Mcp/Tools/Monitor/',
            'app/Mcp/Tools/MonitorTools.php',
            'app/Mcp/Tools/StatusPage/',
            'app/Mcp/Tools/StatusPageTools.php',
        ],
        schedule: ["artisan model:prune --model='App\\Models\\ChatPost'"],
        modelStubs: ['StatusPage::draftFor()', 'StatusPage::recordingFor()', 'StatusPage->storeBrandingImage()', 'WorkspaceStatusPage->storeBrandingImage()'],
        seams: {
            'workflows-ai':
                'run_backup words its step with WorkflowSteps (pure helper).',
        },
    },
    {
        name: 'security-selfhosted',
        track: 'server',
        wave: 4,
        brief:
            'Container image updates (image scanner), the CVE watcher (OSV/CISA KEV/NVD/EPSS feeds over Http::fake, VulnerabilityMail, Discord feed, security:cves), security posture, the Updates page, ' +
            'and the self-hosted panel: installer (Installer, DatabaseSetup, EnvFile writing, SetupCode; EnsureInstalling/SendToInstaller middleware), panel update/backup controllers and panel:* commands (shell-outs), panel health and TLS checks, install ping, support bundle (redaction), ' +
            'the workspace settings page controller (it gathers panel, chat and GitHub settings from every domain, so it comes last). Also owns tests that need this code: IncidentRoutingTest (vulnerability incidents), MachineTunnelTest (installer address check), SelfHostedFixesTest.',
        php: [
            'app/Http/Controllers/UpdatesController.php',
            'app/Http/Controllers/WorkspaceSettingsController.php',
            'app/Support/Health/TlsCertificates.php',
            'app/Support/Health/PanelHealth.php',
            'app/Support/Security/',
            'app/Support/Images/',
            'app/Support/Install/',
            'app/Support/SupportBundle/',
            'app/Http/Middleware/EnsureInstalling.php',
            'app/Http/Middleware/SendToInstaller.php',
            'app/Http/Controllers/ContainerImageController.php',
            'app/Http/Controllers/PanelUpdateController.php',
            'app/Http/Controllers/PanelBackupController.php',
            'app/Http/Controllers/InstallController.php',
            'app/Http/Controllers/SupportBundleController.php',
            'app/Notifications/VulnerabilityMail.php',
            'app/Console/Commands/CheckImages.php',
            'app/Console/Commands/WatchVulnerabilities.php',
            'app/Console/Commands/CheckPanelHealth.php',
            'app/Console/Commands/CheckPanelUpdates.php',
            'app/Console/Commands/ClaimPanelUpdate.php',
            'app/Console/Commands/FinishPanelUpdate.php',
            'app/Console/Commands/PanelBackupSchedule.php',
            'app/Console/Commands/SendInstallPing.php',
            'app/Console/Commands/ShowInstallCode.php',
        ],
        seams: {},
    },
    {
        name: 'integrations-cloud',
        track: 'server',
        wave: 3,
        brief:
            'Cloud server providers behind Integrations/Servers: AWS EC2 (SigV4 via AwsSigner, prices, regions), DigitalOcean, Hetzner, OVHcloud (OVH request signature), Proxmox (API tokens, cloud-init), Vultr: create/resize/snapshot/delete through AdvanceIntegrationOperation. ' +
            'No routes of its own (CloudServerController is core). Fakes: FakeAws, FakeDigitalOcean, FakeHetzner, FakeOVHcloud, FakeProxmox, FakeVultr; signatures checked against oracle fixtures. Runs in wave 2 next to integrations-core, coding against its contracts.',
        php: [
            'app/Support/Integrations/Aws/',
            'app/Support/Integrations/DigitalOcean/',
            'app/Support/Integrations/Hetzner/',
            'app/Support/Integrations/OVHcloud/',
            'app/Support/Integrations/Proxmox/',
            'app/Support/Integrations/Vultr/',
        ],
        seams: {},
    },
    {
        name: 'integrations-devnet',
        track: 'server',
        wave: 4,
        brief:
            'Network and developer-tool providers: Cloudflare (DNS, the PointDomainsAtCloudflare listener and job), Tailscale (tailnet devices/install, AdvanceTailnetChange job), OpenBao (secrets, namespaces), GitLab (repos, hooks, SyncGitLabHooks job, webhooks), ' +
            'Docker Hub (repos/apps, registry client, webhooks), Grafana (dashboards, metrics push, PushGrafanaMetrics job, integrations:metrics), Sentry releases, n8n (workflows, callbacks, RunN8nWorkflow job), and the per-provider integration account page (IntegrationAccountController). ' +
            'Fakes: FakeCloudflare, FakeTailscale, FakeOpenBao, FakeGitLab, FakeDockerHub, FakeGrafana, FakeSentry, FakeN8n. Wave 4 because it calls into apps-deploy (22 refs) more than apps-deploy calls it (8, a seam). N8nTest also needs workflows-ai (same wave).',
        php: [
            'app/Support/Images/RegistryClient.php',
            'app/Http/Controllers/IntegrationAccountController.php',
            'app/Support/Integrations/Cloudflare/',
            'app/Support/Integrations/Tailscale/',
            'app/Support/Integrations/OpenBao/',
            'app/Support/Integrations/GitLab/',
            'app/Support/Integrations/DockerHub/',
            'app/Support/Integrations/Grafana/',
            'app/Support/Integrations/Sentry/',
            'app/Support/Integrations/N8n/',
            'app/Http/Controllers/CloudflareDomainController.php',
            'app/Http/Controllers/TailnetController.php',
            'app/Http/Controllers/GitLabRepositoryController.php',
            'app/Http/Controllers/GitLabWebhookController.php',
            'app/Http/Controllers/DockerHubController.php',
            'app/Http/Controllers/DockerHubWebhookController.php',
            'app/Http/Controllers/GrafanaController.php',
            'app/Http/Controllers/N8nController.php',
            'app/Http/Controllers/N8nCallbackController.php',
            'app/Http/Controllers/AppSentryController.php',
            'app/Listeners/PointDomainsAtCloudflare.php',
            'app/Jobs/AdvanceTailnetChange.php',
            'app/Jobs/PointCloudflareDomains.php',
            'app/Jobs/PushGrafanaMetrics.php',
            'app/Jobs/RunN8nWorkflow.php',
            'app/Jobs/SyncGitLabHooks.php',
            'app/Console/Commands/PushIntegrationMetrics.php',
        ],
        seams: {},
    },
    // ------------------------------------------------------------------ ui
    {
        name: 'ui-shared',
        track: 'ui',
        wave: 1,
        shared: true,
        brief:
            'Components, composables and lib modules imported by pages of more than one ui domain (dash table/toolbar pieces, workspace dialogs, tags, logos, formatting helpers) and not already pulled in by the slice. ' +
            'Port these first, as React components with the same props and slots-as-children, so the feature ui domains can start in wave 2.',
        pages: [],
    },
    {
        name: 'ui-machine-panels',
        track: 'ui',
        wave: 2,
        brief:
            'The machine page tabs and panels the slice\'s MachineShow page renders: overview, console (xterm over the daemon), file browser (with the file-browser-save state machine and its node test), firewall, Docker, disk usage, database browser, traffic, tunnels, services tab, backups tab, updates tab, readme, access, server actions, settings, plus the MachineSettings and SshAccessApproval pages. ' +
            'Until this lands, the slice\'s MachineShow shows these tabs as not ported.',
        pages: ['resources/js/pages/workspace/MachineSettings.vue', 'resources/js/pages/workspace/SshAccessApproval.vue'],
        uiRoots: ['resources/js/pages/workspace/MachineShow.vue'],
    },
    {
        name: 'ui-apps-services',
        track: 'ui',
        wave: 2,
        brief: 'Services index and service page (apps, deploy dialogs, versions, scaling, domains, site switches, env editors), components/apps, deploy, service, services.',
        pages: ['resources/js/pages/workspace/Services.vue', 'resources/js/pages/workspace/ServiceShow.vue'],
    },
    {
        name: 'ui-projects-agents',
        track: 'ui',
        wave: 4,
        brief: 'Projects, the Code area, workflows (editor canvas), agents and agent tasks, fixes, imports; components/projects, code, workflows, agents, fixes, imports.',
        pages: [
            'resources/js/pages/workspace/Projects.vue',
            'resources/js/pages/workspace/ProjectShow.vue',
            'resources/js/pages/workspace/code/',
            'resources/js/pages/workspace/Workflows.vue',
            'resources/js/pages/workspace/WorkflowEditor.vue',
            'resources/js/pages/workspace/Agents.vue',
            'resources/js/pages/workspace/AgentTaskShow.vue',
        ],
    },
    {
        name: 'ui-observability',
        track: 'ui',
        wave: 4,
        brief: 'Monitors, monitor page, logs, activity, backups, updates, public status pages and embeds, the workspace home; components/monitors, status, backups, updates, maintenance, home, summary.',
        pages: [
            'resources/js/pages/workspace/Monitors.vue',
            'resources/js/pages/workspace/MonitorShow.vue',
            'resources/js/pages/workspace/Logs.vue',
            'resources/js/pages/workspace/Activity.vue',
            'resources/js/pages/workspace/Backups.vue',
            'resources/js/pages/workspace/Updates.vue',
            'resources/js/pages/workspace/Home.vue',
            'resources/js/pages/workspace/Fixes.vue',
            'resources/js/pages/workspace/ImportShow.vue',
            'resources/js/pages/status/',
        ],
    },
    {
        name: 'ui-settings',
        track: 'ui',
        wave: 2,
        brief: 'Workspace settings pages: general, members and roles, API keys, MCP, domains, status page editor, theme builder, tags, machine policies, GitHub App, log storage, security, profile, appearance, community licence.',
        pages: ['resources/js/pages/workspace/settings/'],
    },
    {
        name: 'ui-integrations-onboarding',
        track: 'ui',
        wave: 2,
        brief:
            'Integrations index and integration page (connect forms, accounts, routing), the welcome and setup guide flow, workspaces index, help, Slack link, the self-hosted installer page, the theme share page and the error page; components/integrations, install.',
        pages: [
            'resources/js/pages/workspace/Integrations.vue',
            'resources/js/pages/workspace/IntegrationShow.vue',
            'resources/js/pages/workspace/SetupGuide.vue',
            'resources/js/pages/workspace/Help.vue',
            'resources/js/pages/workspace/SlackLink.vue',
            'resources/js/pages/workspaces/',
            'resources/js/pages/welcome/',
            'resources/js/pages/install/',
            'resources/js/pages/themes/',
            'resources/js/pages/errors/',
        ],
    },
];

const ALL = [SLICE, ...DOMAINS];
const byName = new Map(ALL.map((d) => [d.name, d]));

/** Hand-written lines in port/stubs/models.md that record a difference, not work for a domain. */
const HANDWRITTEN_NOT_WORK = ['app/Models/Integration.php', 'IlluminateNotificationsDatabaseNotification'];

/** Test files whose evidence is ambiguous: settled by hand. */
const TEST_OVERRIDES = {
    'tests/Feature/WelcomeTest.php': 'workspace-team',
    'tests/Unit/ExampleTest.php': 'platform',
    'tests/Unit/LangFilesTest.php': 'platform',
    'tests/Feature/ErrorPageTest.php': 'platform',
    'tests/Feature/SecurityHeadersTest.php': 'platform',
    'tests/Feature/ThrottlePerRouteTest.php': 'platform',
    'tests/Feature/TrustCloudflareTest.php': 'platform',
    'tests/Unit/SelfHostedSetupTest.php': 'security-selfhosted',
    'tests/Feature/LogEntriesPruneIndexTest.php': 'monitors-logs',
    'tests/Unit/FileBrowserSaveTest.php': 'ui-shared', // runs node on components/machines/file-browser-save.js (FileBrowser is shared)
    'tests/Unit/AnalyticsPrivacyTest.php': 'slice', // runs node on resources/js/lib/analyticsPrivacy.ts (imported by app.ts)
    'tests/Feature/WorkspacePathsTest.php': 'slice', // checks the frontend for bare workspace paths
    'tests/Feature/AccountMenuTest.php': 'slice', // shared props: panel version and role in the account menu
    'tests/Feature/MachineIndexTest.php': 'slice',
    'tests/Feature/MachinePageTest.php': 'slice',
    'tests/Feature/AccountEventsTest.php': 'platform', // RecordAccountEvents + AccountEvent::record; drives the slice's sign-in routes
    'tests/Feature/PanelVersionTest.php': 'platform',
    'tests/Feature/GatewayThrottleTest.php': 'fleet-core',
    'tests/Feature/ServiceSamplesTest.php': 'fleet-core', // service readings arrive on the gateway ingest
    'tests/Feature/AppNodesTest.php': 'services-scaling',
    'tests/Feature/MachineDeleteTest.php': 'services-scaling', // the slice ports the route; it passes once AppNodes::machineLeaving does
    'tests/Feature/CustomAiProviderTest.php': 'workflows-ai',
    'tests/Feature/DeployHookTest.php': 'apps-deploy',
    'tests/Feature/DeployJobsTest.php': 'apps-deploy',
    'tests/Feature/DockerRescanTest.php': 'apps-deploy',
    'tests/Feature/DomainCheckTest.php': 'apps-deploy',
    'tests/Feature/MachineShowAndDeployTest.php': 'apps-deploy', // the show half is the slice's; the deploy half is the work
    'tests/Feature/LogSkipTest.php': 'monitors-logs',
    'tests/Feature/MachineFilesTest.php': 'machines',
    'tests/Feature/MachineSettingsPageTest.php': 'machines',
    'tests/Feature/MachineUsageHistoryTest.php': 'machines',
    'tests/Feature/MachineVitalsTest.php': 'machines',
    'tests/Feature/SecurityScanTest.php': 'machines',
    'tests/Feature/MoveMachinesTest.php': 'workspace-team',
    'tests/Feature/WorkspaceHomeTest.php': 'monitors-logs',
    'tests/Feature/ServiceDetectTest.php': 'services-scaling',
    'tests/Feature/ServicePageTest.php': 'services-scaling',
    'tests/Feature/DashboardScreensTest.php': 'projects-code', // three of its five screens are the Code area
};

/** UI files that the graph can't place (unused, or dynamically imported): settled by hand. */
const UI_OVERRIDES = {
    // no page in this repo imports it: the admin pages that use it come from extension packages, under the slice's AdminLayout
    'resources/js/components/admin/AdminTable.vue': 'ui-shared',
};

/** Which domain owns each tests/Support fake (already ported in next/tests/Support): used for scoring and briefs. */
const FAKE_OWNERS = {
    FakeAiProviders: 'workflows-ai',
    FakeAws: 'integrations-cloud',
    FakeB2: 'monitors-logs',
    FakeCloudflare: 'integrations-devnet',
    FakeDigitalOcean: 'integrations-cloud',
    FakeDiscord: 'integrations-core',
    FakeDockerHub: 'integrations-devnet',
    FakeGitLab: 'integrations-devnet',
    FakeGrafana: 'integrations-devnet',
    FakeHetzner: 'integrations-cloud',
    FakeLinear: 'integrations-core',
    FakeN8n: 'integrations-devnet',
    FakeOVHcloud: 'integrations-cloud',
    FakeOpenBao: 'integrations-devnet',
    FakePagerDuty: 'integrations-core',
    FakeProxmox: 'integrations-cloud',
    FakeR2: 'monitors-logs',
    FakeSentry: 'integrations-devnet',
    FakeSlack: 'integrations-core',
    FakeTailscale: 'integrations-devnet',
    FakeTeams: 'integrations-core',
    FakeTelegram: 'integrations-core',
    FakeVultr: 'integrations-cloud',
};

// =====================================================================================
// Inventory
// =====================================================================================

const routesManifest = read('port/manifest/routes.json').routes;
const testsManifest = read('port/manifest/tests.json');
const jobsManifest = read('port/manifest/jobs.json');
const commandsManifest = read('port/manifest/commands.json');
const scheduleManifest = read('port/manifest/schedule.json').by_edition;
const mcpManifest = read('port/manifest/mcp_tools.json');
const mailManifest = read('port/manifest/mail.json');
const eventsManifest = read('port/manifest/events.json');
const apiV1 = read('port/manifest/api_v1.json').routes;
const registry = fs.existsSync(at('port/registry-status.json')) ? read('port/registry-status.json') : { routes: [] };
const fileOfClass = (f) => f.split(':')[0];

const phpAll = walk('app').filter((f) => f.endsWith('.php'));
const phpUniverse = phpAll.filter((f) => !OUT_OF_UNIVERSE.some((p) => f.startsWith(p)));
const portedClasses = new Set([
    ...(registry.middleware || []).filter((m) => m.ported).map((m) => m.name),
    ...(registry.jobs || []).filter((j) => j.status === 'ported').map((j) => j.class),
    ...(registry.commands || []).filter((c) => c.status === 'ported').map((c) => c.class),
]);
let isPortedPhp = (f) => PORTED_PHP.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p));

// ---------------------------------------------------------------- PHP class index and references
const classFile = new Map();
const nsOfFile = new Map();
for (const f of phpAll) {
    const ns = (src(f).match(/^namespace\s+([^;]+);/m) || [])[1];
    if (!ns) continue;
    classFile.set(`${ns}\\${path.basename(f, '.php')}`, f);
    nsOfFile.set(f, ns);
}
{
    const portedFiles = new Set([...portedClasses].map((c) => classFile.get(c)).filter(Boolean));
    const base = isPortedPhp;
    isPortedPhp = (f) => base(f) || portedFiles.has(f);
}
const classesByNs = new Map();
for (const [fq, f] of classFile) {
    const ns = fq.slice(0, fq.lastIndexOf('\\'));
    if (!classesByNs.has(ns)) classesByNs.set(ns, []);
    classesByNs.get(ns).push([fq.slice(fq.lastIndexOf('\\') + 1), f]);
}
/** App PHP files a PHP source references (use statements, FQCNs, same-namespace class names). */
function phpRefs(file) {
    const s = src(file);
    const out = new Set();
    for (const m of s.matchAll(/^use\s+([^;]+);/gm)) {
        const u = m[1].trim();
        const g = u.match(/^(.*)\\\{(.*)\}$/s);
        const list = g ? g[2].split(',').map((x) => `${g[1]}\\${x.trim()}`) : [u];
        for (let x of list) {
            x = x.replace(/\s+as\s+\w+$/, '').replace(/^(function|const)\s+/, '').replace(/^\\/, '');
            if (classFile.has(x)) out.add(classFile.get(x));
        }
    }
    for (const m of s.matchAll(/\\?(App\\[A-Za-z0-9_\\]+)/g)) if (classFile.has(m[1])) out.add(classFile.get(m[1]));
    const ns = nsOfFile.get(file);
    if (ns) {
        const body = s.replace(/^use .*$/gm, '');
        for (const [n, f] of classesByNs.get(ns) || []) if (f !== file && new RegExp(`\\b${n}\\b`).test(body)) out.add(f);
    }
    out.delete(file);
    return out;
}

// =====================================================================================
// Ownership: PHP files
// =====================================================================================
const problems = [];
const claimIndex = new Map(); // prefix -> domain
for (const d of ALL) {
    for (const p of d.php || []) {
        if (claimIndex.has(p)) problems.push(`php claim "${p}" is in both ${claimIndex.get(p)} and ${d.name}`);
        claimIndex.set(p, d.name);
    }
}
const phpOwner = new Map();
for (const f of phpUniverse) {
    let best = null;
    for (const [p, d] of claimIndex) {
        const hit = p.endsWith('/') ? f.startsWith(p) : f === p;
        if (hit && (!best || p.length > best[0].length)) best = [p, d];
    }
    if (best) phpOwner.set(f, best[1]);
}
for (const p of claimIndex.keys()) if (!phpUniverse.some((f) => (p.endsWith('/') ? f.startsWith(p) : f === p))) problems.push(`php claim "${p}" matches no file`);
const ownerOfPhp = (f) => phpOwner.get(f) ?? null;

// =====================================================================================
// Routes
// =====================================================================================
const dupRoutes = new Set();
{
    const seen = new Set();
    for (const r of routesManifest) {
        const k = `${r.method} ${r.uri}`;
        if (seen.has(k)) dupRoutes.add(k);
        seen.add(k);
    }
}
/** "METHOD uri", plus "@host" only when the same method and uri exist on two hosts (POST/OPTIONS mcp). */
const routeKey = (r) => {
    const k = `${r.method} ${r.uri}`;
    return dupRoutes.has(k) ? `${k}@${r.domain?.cloud ?? r.domain?.['self-hosted']}` : k;
};
const toolByClass = new Map(mcpManifest.map((t) => [t.class, t]));
const routeOwner = new Map();
const routeWhy = new Map();
const claimMatches = (c, r) =>
    (c.name !== undefined && r.name === c.name) ||
    (c.key !== undefined && routeKey(r) === c.key) ||
    (c.action !== undefined && c.action.test(r.action)) ||
    (c.uri !== undefined && c.uri.test(r.uri));
const usedRouteClaims = new Set();
for (const r of routesManifest) {
    const k = routeKey(r);
    const claimers = [];
    for (const d of ALL)
        for (const c of d.routes || [])
            if (claimMatches(c, r)) {
                claimers.push(d.name);
                usedRouteClaims.add(c);
            }
    let owner = null;
    let why = '';
    if (claimers.length > 1) problems.push(`route ${k} claimed by ${claimers.join(', ')}`);
    if (claimers.length) {
        owner = claimers[0];
        why = 'claim';
    } else if (r.uri.startsWith('api/v1/') || r.uri === 'api/v1') {
        const m = r.method.split('|')[0];
        const api = apiV1.find((a) => a.url.replace(/^\//, '') === r.uri && a.method === m);
        if (api) {
            owner = ownerOfPhp(fileOfClass(toolByClass.get(api.tool_class)?.file ?? ''));
            why = `api/v1 -> ${api.tool}`;
        } else if (r.action.startsWith('App\\')) {
            const file = classFile.get(r.action.split('@')[0]);
            owner = file ? ownerOfPhp(file) : null;
            why = 'controller';
        }
    } else if (r.action.startsWith('App\\')) {
        const file = classFile.get(r.action.split('@')[0]);
        owner = file ? ownerOfPhp(file) : null;
        why = 'controller';
    }
    if (!owner) problems.push(`route ${k} (${r.action}) has no owner`);
    routeOwner.set(k, owner);
    routeWhy.set(k, why);
}
for (const d of ALL) for (const c of d.routes || []) if (!usedRouteClaims.has(c)) problems.push(`route claim ${JSON.stringify(c, (k, v) => (v instanceof RegExp ? String(v) : v))} in ${d.name} matches no route`);
const routeByName = new Map(routesManifest.filter((r) => r.name).map((r) => [r.name, r]));

// =====================================================================================
// MCP tools, jobs, commands, schedule, listeners, mail, notifications, model stubs
// =====================================================================================
const toolOwner = new Map(mcpManifest.map((t) => [t.name, ownerOfPhp(fileOfClass(t.file))]));
const jobOwner = new Map(jobsManifest.map((j) => [j.class, ownerOfPhp(fileOfClass(j.file))]));
const commandOwner = new Map();
for (const c of commandsManifest) {
    let owner = null;
    if (c.file && c.file.startsWith('app/')) owner = ownerOfPhp(fileOfClass(c.file));
    const claimers = ALL.filter((d) => (d.commands || []).includes(c.name)).map((d) => d.name);
    if (claimers.length > 1 || (claimers.length && owner)) problems.push(`command ${c.name} claimed twice (${[owner, ...claimers].filter(Boolean).join(', ')})`);
    commandOwner.set(c.name, owner ?? claimers[0] ?? null);
}
const scheduleEntries = new Map(); // key -> {key, editions, expression}
for (const [edition, list] of Object.entries(scheduleManifest))
    for (const e of list) {
        const key = e.command ?? e.description;
        if (!scheduleEntries.has(key)) scheduleEntries.set(key, { key, expression: e.expression, editions: [] });
        scheduleEntries.get(key).editions.push(edition);
    }
const scheduleOwner = new Map();
for (const [key] of scheduleEntries) {
    const claimers = ALL.filter((d) => (d.schedule || []).includes(key)).map((d) => d.name);
    let owner = claimers[0] ?? null;
    if (!owner) {
        const name = key.replace(/^artisan\s+/, '').split(/\s+/)[0];
        owner = commandOwner.get(name) ?? null;
        if (name === 'model:prune') owner = null;
    }
    if (claimers.length > 1) problems.push(`schedule ${key} claimed twice`);
    scheduleOwner.set(key, owner);
}
const listenerOwner = new Map(eventsManifest.listener_classes.map((l) => [l.class, ownerOfPhp(fileOfClass(l.file))]));
const mailOwner = new Map([...mailManifest.mailables, ...mailManifest.notifications].map((m) => [m.class, ownerOfPhp(fileOfClass(m.file))]));

// Model gaps from port/stubs/models.md: the 29 public methods ("### Model" sections), the Machine deleting hook,
// and the hand-written gaps and seams above them (keyed by their backticked name).
const modelStubs = [];
{
    let model = null;
    let handWritten = false;
    for (const line of src('port/stubs/models.md').split('\n')) {
        if (line.startsWith('## ')) handWritten = /hand-written|Seams other ports bind/.test(line);
        const h = line.match(/^### (\w+)/);
        if (h) model = h[1];
        const m = line.match(/^- `(app\/Models\/[^`]+)` (.+?): (.*)$/);
        if (m && model) {
            const key = m[2].includes(' scope ') ? line.match(/^- `[^`]+` (.+? \(scope\w+\))/)[1] : m[2];
            modelStubs.push({ key, where: m[1], needs: m[3] });
        } else if (handWritten && !model) {
            const g = line.match(/^- `([^`]+)`(.*)$/);
            if (g && !HANDWRITTEN_NOT_WORK.includes(g[1])) modelStubs.push({ key: g[1], where: 'port/stubs/models.md', needs: g[2].replace(/^[:\s]+/, '').slice(0, 160) });
        }
    }
    modelStubs.push({ key: 'Machine deleting hook (machineLeaving)', where: 'next/src/server/models/hooks/Machine.ts', needs: 'App\\Support\\Deploys\\AppNodes::machineLeaving' });
}
const stubOwner = new Map();
for (const s of modelStubs) {
    const claimers = ALL.filter((d) => (d.modelStubs || []).includes(s.key)).map((d) => d.name);
    if (claimers.length > 1) problems.push(`model stub ${s.key} claimed by ${claimers.join(', ')}`);
    stubOwner.set(s.key, claimers[0] ?? null);
}
for (const d of ALL) for (const k of d.modelStubs || []) if (!modelStubs.some((s) => s.key === k)) problems.push(`model stub claim "${k}" in ${d.name} matches no stub in port/stubs/models.md`);

// =====================================================================================
// Tests: evidence scoring
// =====================================================================================
const testFiles = testsManifest.suites.map((s) => s.file);
const declaredCount = new Map(testsManifest.suites.map((s) => [s.file, s.count]));
const routeMatchers = routesManifest
    .filter((r) => r.name || r.uri)
    .map((r) => {
        const statics = r.uri.split('/').filter((seg) => seg && !seg.startsWith('{'));
        return { r, statics };
    });
const toolNames = new Set(mcpManifest.map((t) => t.name));
const commandNames = new Set(commandsManifest.map((c) => c.name));
function testEvidence(file) {
    const s = src(file);
    const ev = []; // [domain, weight, what]
    for (const f of phpRefs(file)) {
        const o = ownerOfPhp(f);
        if (o) ev.push([o, 1, f.replace(/^app\//, '')]);
    }
    for (const m of s.matchAll(/route\(\s*'([^']+)'/g)) {
        const r = routeByName.get(m[1]);
        if (r) ev.push([routeOwner.get(routeKey(r)), 2, `route ${m[1]}`]);
    }
    for (const m of s.matchAll(/mcpCall\([^,]+,\s*[^,]+,\s*'([a-z_]+)'/g)) if (toolNames.has(m[1])) ev.push([toolOwner.get(m[1]), 3, `tool ${m[1]}`]);
    for (const m of s.matchAll(/'name'\s*=>\s*'([a-z_]+)'/g)) if (toolNames.has(m[1])) ev.push([toolOwner.get(m[1]), 2, `tool ${m[1]}`]);
    for (const m of s.matchAll(/artisan\(\s*'([a-z:-]+)/g)) if (commandNames.has(m[1])) ev.push([commandOwner.get(m[1]), 3, `artisan ${m[1]}`]);
    for (const m of s.matchAll(/\b(Fake[A-Z][A-Za-z0-9]+)::/g)) if (FAKE_OWNERS[m[1]]) ev.push([FAKE_OWNERS[m[1]], 3, m[1]]);
    // URIs: any string literal that is a path ('/x/y', "{$url}/x/{$id}"); its static segments must be the tail of
    // exactly one domain's routes' static segments.
    for (const m of s.matchAll(/(["'])((?:\/|\{\$)[^"'\s]*\/[^"'\s]*|\/[a-z][^"'\s]*)\1/g)) {
        const lit = m[2].replace(/\{\$[^}]+\}/g, '*').replace(/\$[a-zA-Z_][\w>-]*/g, '*').split('?')[0];
        const segs = lit.split('/').filter((x) => x && !x.includes('*') && !/^\d+$/.test(x));
        if (!segs.length) continue;
        const pool = routeMatchers.filter(({ r }) => !r.uri.startsWith('api/') || lit.includes('api/'));
        const exact = pool.filter(({ statics }) => statics.join('/') === segs.join('/'));
        const hits = exact.length ? exact : pool.filter(({ statics }) => statics.length >= segs.length && segs.every((seg, i) => statics[statics.length - segs.length + i] === seg));
        const owners = new Set(hits.map(({ r }) => routeOwner.get(routeKey(r))).filter(Boolean));
        if (owners.size === 1) ev.push([[...owners][0], 1, `uri /${segs.join('/')}`]);
    }
    return ev.filter(([d]) => d);
}
const testOwner = new Map();
const testScores = new Map();
const testMoved = new Map();
for (const f of testFiles) {
    const ev = testEvidence(f);
    const score = new Map();
    for (const [d, w] of ev) score.set(d, (score.get(d) || 0) + w);
    const ranked = [...score].sort((a, b) => b[1] - a[1]);
    testScores.set(f, { ev, ranked });
    let owner = null;
    const prefixClaims = ALL.filter((d) => (d.tests || []).some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p))).map((d) => d.name);
    if (prefixClaims.length > 1) problems.push(`test ${f} claimed by ${prefixClaims.join(', ')}`);
    if (TEST_OVERRIDES[f]) owner = TEST_OVERRIDES[f];
    else if (prefixClaims.length) owner = prefixClaims[0];
    else {
        owner = ranked[0]?.[0] ?? null;
        // A test runs where all the code it uses exists: if it uses code of a later wave than its best domain,
        // it goes to the latest such domain (the best scored among them).
        const needs = [...phpRefs(f)].map((t) => !isPortedPhp(t) && ownerOfPhp(t)).filter((d) => d && d !== 'slice');
        const latest = Math.max(0, ...needs.map((d) => byName.get(d)?.wave ?? 0));
        if (owner && latest > (byName.get(owner)?.wave ?? 0)) {
            const candidates = [...new Set(needs.filter((d) => byName.get(d)?.wave === latest))];
            const score = new Map(ranked);
            candidates.sort((a, b) => (score.get(b) || 0) - (score.get(a) || 0) || a.localeCompare(b));
            testMoved.set(f, `${owner} -> ${candidates[0]} (uses ${candidates.join(', ')})`);
            owner = candidates[0];
        }
    }
    if (!owner) problems.push(`test ${f} has no evidence and no override`);
    testOwner.set(f, owner);
}
for (const [f, d] of Object.entries(TEST_OVERRIDES)) {
    if (!testFiles.includes(f)) problems.push(`TEST_OVERRIDES names unknown test ${f}`);
    if (!byName.has(d)) problems.push(`TEST_OVERRIDES ${f} -> unknown domain ${d}`);
}

// =====================================================================================
// UI
// =====================================================================================
const uiFiles = ['resources/js/components', 'resources/js/pages', 'resources/js/lib', 'resources/js/composables', 'resources/js/layouts', 'resources/js/types']
    .flatMap((d) => walk(d))
    .filter((f) => /\.(vue|ts|js)$/.test(f))
    .concat(['resources/js/app.ts', 'resources/js/ssr.ts'].filter((f) => fs.existsSync(at(f))));
const uiSet = new Set(uiFiles);
function resolveImport(from, spec) {
    let p;
    if (spec.startsWith('@/')) p = `resources/js/${spec.slice(2)}`;
    else if (spec.startsWith('.')) p = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
    else return null;
    for (const c of [p, `${p}.ts`, `${p}.js`, `${p}.vue`, `${p}/index.ts`]) if (uiSet.has(c)) return c;
    return null;
}
const uiDeps = new Map();
for (const f of uiFiles) {
    const out = new Set();
    for (const m of src(f).matchAll(/(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]|import\.meta\.glob\(\s*['"]([^'"]+)['"]/g)) {
        const r = resolveImport(f, m[1] || m[2] || m[3] || m[4] || '');
        if (r) out.add(r);
    }
    uiDeps.set(f, out);
}
const pageFiles = uiFiles.filter((f) => f.startsWith('resources/js/pages/'));
const matchesAny = (f, list) => (list || []).some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p));
const uiOwner = new Map();
const uiWhy = new Map();
// 1. pages by claim
for (const f of pageFiles) {
    const claimers = ALL.filter((d) => matchesAny(f, d.pages)).map((d) => d.name);
    if (claimers.length > 1) problems.push(`page ${f} claimed by ${claimers.join(', ')}`);
    if (claimers.length) {
        uiOwner.set(f, claimers[0]);
        uiWhy.set(f, 'page claim');
    }
}
// 2. explicit ui claims (prefixes) and overrides
for (const f of uiFiles) {
    if (uiOwner.has(f)) continue;
    if (UI_OVERRIDES[f]) {
        uiOwner.set(f, UI_OVERRIDES[f]);
        uiWhy.set(f, 'override');
        continue;
    }
    const claimers = ALL.filter((d) => matchesAny(f, d.ui)).map((d) => d.name);
    if (claimers.length > 1) problems.push(`ui file ${f} claimed by ${claimers.join(', ')}`);
    if (claimers.length) {
        uiOwner.set(f, claimers[0]);
        uiWhy.set(f, 'claim');
    }
}
// 3. slice closure: everything reachable from the slice roots and slice pages (except pageNotRoot)
const closure = (roots, stopAt = () => false) => {
    const seen = new Set();
    const stack = [...roots];
    while (stack.length) {
        const f = stack.pop();
        for (const d of uiDeps.get(f) || [])
            if (!seen.has(d) && !stopAt(d)) {
                seen.add(d);
                stack.push(d);
            }
    }
    return seen;
};
const sliceRoots = uiFiles.filter((f) => matchesAny(f, SLICE.uiRoots) || (uiOwner.get(f) === 'slice' && f.startsWith('resources/js/pages/') && !matchesAny(f, SLICE.pageNotRoot)));
for (const f of sliceRoots) if (!uiOwner.has(f)) (uiOwner.set(f, 'slice'), uiWhy.set(f, 'slice root'));
const isClaimedElsewhere = (f) => uiOwner.has(f) && uiOwner.get(f) !== 'slice';
for (const f of closure(sliceRoots, isClaimedElsewhere)) if (!uiOwner.has(f)) (uiOwner.set(f, 'slice'), uiWhy.set(f, 'imported by the slice'));
// 4. the rest by which ui domains' roots reach them
const uiDomains = DOMAINS.filter((d) => d.track === 'ui');
const reachers = new Map();
for (const d of uiDomains) {
    const roots = uiFiles.filter((f) => (uiOwner.get(f) === d.name && (f.startsWith('resources/js/pages/') || matchesAny(f, d.ui))) || matchesAny(f, d.uiRoots));
    for (const f of closure(roots, (x) => uiOwner.get(x) === 'slice')) {
        if (!reachers.has(f)) reachers.set(f, new Set());
        reachers.get(f).add(d.name);
    }
}
const SHARED = uiDomains.find((d) => d.shared)?.name;
for (const f of uiFiles) {
    if (uiOwner.has(f)) continue;
    const r = reachers.get(f);
    if (r && r.size === 1) (uiOwner.set(f, [...r][0]), uiWhy.set(f, 'used only by its pages'));
    else if (r && r.size > 1) (uiOwner.set(f, SHARED), uiWhy.set(f, `used by ${[...r].sort().join(', ')}`));
}
// shared files pull their imports into shared (anything a shared file imports is used by several domains)
if (SHARED) {
    let changed = true;
    while (changed) {
        changed = false;
        for (const f of uiFiles)
            if (uiOwner.get(f) === SHARED)
                for (const d of uiDeps.get(f) || [])
                    if (uiOwner.get(d) !== SHARED && uiOwner.get(d) !== 'slice' && uiWhy.get(d) !== 'claim' && uiWhy.get(d) !== 'override' && !d.startsWith('resources/js/pages/')) {
                        uiOwner.set(d, SHARED);
                        uiWhy.set(d, `imported by shared ${path.basename(f)}`);
                        changed = true;
                    }
    }
}
// files no page imports (dead or only used by extensions): the owner of most of their folder takes them
for (const f of uiFiles) {
    if (uiOwner.has(f)) continue;
    const dir = path.posix.dirname(f);
    const tally = new Map();
    for (const g of uiFiles) if (g !== f && path.posix.dirname(g) === dir && uiOwner.has(g)) tally.set(uiOwner.get(g), (tally.get(uiOwner.get(g)) || 0) + 1);
    const best = [...tally].sort((a, b) => b[1] - a[1])[0];
    if (best) (uiOwner.set(f, best[0]), uiWhy.set(f, `no page imports it; most of ${dir} is ${best[0]}`));
    else problems.push(`ui file ${f} is unreachable from any page: add it to UI_OVERRIDES`);
}
for (const f of Object.keys(UI_OVERRIDES)) if (!uiSet.has(f)) problems.push(`UI_OVERRIDES names unknown file ${f}`);
// a ui file must not import a file owned by a later-wave ui domain (except slice)
const jsTests = testsManifest.js_tests;
const jsTestOwner = new Map();
for (const t of jsTests) {
    // a node test goes with the ui file it imports
    const imported = [...src(t).matchAll(/from\s+'([^']+resources\/js\/[^']+)'/g)].map((m) => path.posix.normalize(path.posix.join(path.posix.dirname(t), m[1])));
    const owners = new Set(imported.map((f) => uiOwner.get(f) ?? uiOwner.get(`${f}.ts`)).filter(Boolean));
    if (owners.size !== 1) problems.push(`js test ${t} imports files of ${owners.size} domains`);
    jsTestOwner.set(t, [...owners][0] ?? null);
}

// =====================================================================================
// Dependencies and waves
// =====================================================================================
const waveOf = (name) => byName.get(name)?.wave ?? 0;
const deps = new Map(); // domain -> Map(dep -> Set("file -> file"))
const addDep = (from, to, why) => {
    if (!from || !to || from === to || to === 'slice') return;
    if (!deps.has(from)) deps.set(from, new Map());
    if (!deps.get(from).has(to)) deps.get(from).set(to, new Set());
    deps.get(from).get(to).add(why);
};
for (const f of phpUniverse) {
    const o = ownerOfPhp(f);
    if (!o || o === 'slice' || isPortedPhp(f)) continue;
    for (const t of phpRefs(f)) {
        const to = ownerOfPhp(t);
        if (to && !isPortedPhp(t)) addDep(o, to, `${f.replace(/^app\//, '')} -> ${t.replace(/^app\//, '')}`);
    }
}
for (const f of testFiles) {
    const o = testOwner.get(f);
    if (!o || o === 'slice') continue;
    for (const t of phpRefs(f)) {
        const to = ownerOfPhp(t);
        if (to && !isPortedPhp(t)) addDep(o, to, `${f.replace(/^tests\//, '')} -> ${t.replace(/^app\//, '')}`);
    }
}
// ui deps: a ui domain depends on the ui domain owning what it imports
for (const f of uiFiles) {
    const o = uiOwner.get(f);
    if (!o || o === 'slice') continue;
    for (const t of uiDeps.get(f) || []) addDep(o, uiOwner.get(t), `${f.replace(/^resources\/js\//, '')} -> ${t.replace(/^resources\/js\//, '')}`);
}
const waveViolations = [];
const sameWave = []; // links between domains of one wave: they code against the canonical module paths and meet at the wave's merge
const seamUse = new Map(); // from -> Map(to -> Set(target files))
const isTestPath = (p) => /^(Feature|Unit)\//.test(p);
for (const [from, m] of deps) {
    const d = byName.get(from);
    for (const [to, why] of m) {
        if (waveOf(to) < waveOf(from)) continue;
        const pairs = [...why].map((w) => w.split(' -> '));
        if (waveOf(to) === waveOf(from)) {
            sameWave.push({ from, to, refs: why.size });
            continue;
        }
        // a test can't pass on a stub: a test that needs later-wave code belongs to that later domain
        for (const [src] of pairs) if (isTestPath(src)) problems.push(`test tests/${src} (${from}, wave ${waveOf(from)}) uses code of ${to} (wave ${waveOf(to)}): move the test`);
        if (!d.seams?.[to]) {
            waveViolations.push({ from, to, n: why.size, sample: [...why].slice(0, 4) });
            continue;
        }
        if (!seamUse.has(from)) seamUse.set(from, new Map());
        if (!seamUse.get(from).has(to)) seamUse.get(from).set(to, new Set());
        for (const [src, target] of pairs) if (!isTestPath(src)) seamUse.get(from).get(to).add(`app/${target}`);
    }
}
for (const d of ALL) for (const to of Object.keys(d.seams || {})) if (!seamUse.get(d.name)?.has(to)) problems.push(`seam ${d.name} -> ${to} is not needed (no reference to a later wave): remove it`);
// Each later-wave file called across a seam gets exactly one stub creator (the earliest dependent wave, then name),
// so parallel agents never both write the same stub module. The owner replaces the stub when its wave comes.
const stubCreator = new Map();
for (const from of [...seamUse.keys()].sort((a, b) => waveOf(a) - waveOf(b) || a.localeCompare(b)))
    for (const files of seamUse.get(from).values()) for (const f of files) if (!stubCreator.has(f)) stubCreator.set(f, from);

// =====================================================================================
// Coverage
// =====================================================================================
const coverage = [];
const cover = (label, items, ownerOf) => {
    const missing = items.filter((i) => !ownerOf(i));
    const unknown = items.filter((i) => ownerOf(i) && !byName.has(ownerOf(i)));
    coverage.push({ label, total: items.length, missing: missing.length, unknown: unknown.length });
    for (const i of missing) problems.push(`${label}: ${i} has no owner`);
    for (const i of unknown) problems.push(`${label}: ${i} owner ${ownerOf(i)} is not a domain`);
};
cover('PHP files', phpUniverse, (f) => phpOwner.get(f));
cover('test files', testFiles, (f) => testOwner.get(f));
cover('JS tests', jsTests, (f) => jsTestOwner.get(f));
cover('routes', [...routeOwner.keys()], (k) => routeOwner.get(k));
cover('pages', pageFiles, (f) => uiOwner.get(f));
cover('components', uiFiles.filter((f) => f.startsWith('resources/js/components/')), (f) => uiOwner.get(f));
cover('lib/composables/layouts/types', uiFiles.filter((f) => !f.startsWith('resources/js/components/') && !f.startsWith('resources/js/pages/')), (f) => uiOwner.get(f));
cover('MCP tools', [...toolOwner.keys()], (k) => toolOwner.get(k));
cover('jobs', [...jobOwner.keys()], (k) => jobOwner.get(k));
cover('commands', [...commandOwner.keys()], (k) => commandOwner.get(k));
cover('schedule entries', [...scheduleOwner.keys()], (k) => scheduleOwner.get(k));
cover('listeners', [...listenerOwner.keys()], (k) => listenerOwner.get(k));
cover('mail/notifications', [...mailOwner.keys()], (k) => mailOwner.get(k));
cover('model stubs', modelStubs.map((s) => s.key), (k) => stubOwner.get(k));
// exactly-once is structural (one owner per item) except where claims overlap, which `problems` records.

// =====================================================================================
// Output
// =====================================================================================
const pick = (map, name) => [...map].filter(([, o]) => o === name).map(([k]) => k).sort();
const routeById = new Map(routesManifest.map((r) => [routeKey(r), r]));
const portedRoutes = new Set((registry.routes || []).filter((r) => r.ported).map((r) => `${r.method} ${r.uri}`));
const out = {
    generated_by: 'port/scripts/domains.mjs',
    note: 'Generated: edit port/scripts/domains.mjs, not this file. Run `node port/scripts/domains.mjs` to regenerate and check.',
    rules: {
        ownership: 'Every app/ PHP file, route, MCP tool, job, command, schedule entry, listener, mailable/notification, model stub, Pest file, page, component and lib/composable belongs to exactly one domain (or the slice). Agents edit only next/ files that mirror what their domain owns (PORTING_GUIDE naming), plus their own tests.',
        waves: 'A domain starts when every earlier wave is merged. depends_on lists every domain whose PHP the domain or its tests reference.',
        same_wave_links: 'Domains of one wave may reference each other: import the canonical next/ module path and the PHP names (PORTING_GUIDE "Same names"); the link resolves when the wave merges. Tests that need such code pass after the merge.',
        seams: 'A reference to a later wave is a seam: the earlier domain calls the later code through a stub module at its canonical path whose functions throw NotPortedError (or, for a small pure helper, ports that one function into the stub). creates_stubs names the single domain that writes each stub; the owner replaces it in its wave. A test never relies on a stub: tests that need later code belong to the later domain.',
        tests: 'A Pest file goes to the domain its evidence (App classes, route names, URIs, MCP tools, artisan commands, fakes) points to, then to the latest-wave domain whose code it uses, unless TEST_OVERRIDES in the script says otherwise.',
        ui: 'Pages are claimed by path. Components/lib/composables go to the one ui domain whose pages import them, ui-shared when several do, the slice when the slice roots (app.ts, layouts, slice pages) import them. ui domains depend only on ui-shared, so they run alongside the server waves.',
    },
    slice: null,
    domains: [],
    coverage: null,
    wave_violations: waveViolations,
};
const rows = [];
for (const d of ALL) {
    const php = pick(phpOwner, d.name);
    const phpLines = php.filter((f) => !isPortedPhp(f)).reduce((a, f) => a + lineCount(f), 0);
    const tests = pick(testOwner, d.name);
    const testLines = tests.reduce((a, f) => a + lineCount(f), 0);
    const ui = uiFiles.filter((f) => uiOwner.get(f) === d.name).sort();
    const uiLines = ui.reduce((a, f) => a + lineCount(f), 0);
    const jsT = pick(jsTestOwner, d.name);
    const ctrl = new Map();
    for (const [k, o] of routeOwner) {
        if (o !== d.name) continue;
        const r = routeById.get(k);
        const action = r.action;
        const file = action.startsWith('App\\') ? classFile.get(action.split('@')[0]) ?? action : action;
        const label = action.startsWith('App\\') ? file : routeWhy.get(k).startsWith('api/v1') ? 'api/v1 (generated from MCP tools)' : action === 'Closure' ? 'closures' : `${action.split('@')[0]} (vendor)`;
        if (!ctrl.has(label)) ctrl.set(label, []);
        ctrl.get(label).push({ route: k, name: r.name, method: action.includes('@') ? action.split('@')[1] : action.startsWith('App\\') ? '__invoke' : null, ...(routeWhy.get(k).startsWith('api/v1') ? { tool: routeWhy.get(k).slice(9) } : {}), ...(portedRoutes.has(`${r.method} ${r.uri}`) ? { ported: true } : {}) });
    }
    const entry = {
        name: d.name,
        track: d.track,
        wave: d.wave,
        lines: { source: d.track === 'ui' ? uiLines : phpLines + uiLines, tests: testLines + jsT.reduce((a, f) => a + lineCount(f), 0), ...(d.track === 'slice' ? { php: phpLines, ui: uiLines } : {}) },
        brief: d.brief,
        depends_on: [...(deps.get(d.name) || new Map())].map(([to, why]) => ({ domain: to, wave: waveOf(to), refs: why.size })).sort((a, b) => a.wave - b.wave || b.refs - a.refs),
        seams: Object.entries(d.seams || {}).map(([to, how]) => ({
            domain: to,
            wave: waveOf(to),
            how,
            calls: [...(seamUse.get(d.name)?.get(to) ?? [])].sort(),
        })),
        creates_stubs: [...stubCreator].filter(([, c]) => c === d.name).map(([f]) => `${f} (owner ${ownerOfPhp(f)})`).sort(),
        same_wave_links: sameWave.filter((l) => l.from === d.name).map((l) => ({ domain: l.to, refs: l.refs })),
        tests: tests.map((f) => ({ file: f, cases: declaredCount.get(f) ?? 0 })),
        js_tests: jsT,
        ...(d.track !== 'ui'
            ? {
                  routes_count: [...ctrl.values()].reduce((a, l) => a + l.length, 0),
                  controllers: Object.fromEntries([...ctrl].sort()),
                  support: php.filter((f) => f.startsWith('app/Support/')).map((f) => (isPortedPhp(f) ? `${f} (ported)` : f)),
                  mcp: php.filter((f) => f.startsWith('app/Mcp/') && !f.startsWith('app/Mcp/Tools/')),
                  mcp_tools: pick(toolOwner, d.name),
                  jobs: pick(jobOwner, d.name).map((c) => (isPortedPhp(classFile.get(c) ?? '') ? `${c} (ported)` : c)),
                  commands: pick(commandOwner, d.name).map((n) => {
                      const c = commandsManifest.find((x) => x.name === n);
                      return isPortedPhp(classFile.get(c.class) ?? '') ? `${n} (ported)` : c.dev_only ? `${n} (dev only)` : n;
                  }),
                  schedule: pick(scheduleOwner, d.name).map((k) => ({ entry: k, expression: scheduleEntries.get(k).expression, editions: scheduleEntries.get(k).editions })),
                  listeners: pick(listenerOwner, d.name),
                  mail_notifications: pick(mailOwner, d.name).map((c) => `${c} (ported)`),
                  model_stubs: modelStubs.filter((s) => stubOwner.get(s.key) === d.name).map((s) => `${s.key} (${s.where}): ${s.needs}`),
                  other_php: php.filter((f) => !f.startsWith('app/Support/') && !f.startsWith('app/Mcp/') && !f.startsWith('app/Http/Controllers/') && !f.startsWith('app/Console/') && !f.startsWith('app/Jobs/') && !f.startsWith('app/Listeners/') && !f.startsWith('app/Mail/') && !f.startsWith('app/Notifications/')),
              }
            : {}),
        ...(d.track !== 'server' ? { pages: ui.filter((f) => f.startsWith('resources/js/pages/')), components: ui.filter((f) => f.startsWith('resources/js/components/')), other_ui: ui.filter((f) => !f.startsWith('resources/js/pages/') && !f.startsWith('resources/js/components/')) } : {}),
    };
    if (d.track === 'slice') out.slice = entry;
    else out.domains.push(entry);
    rows.push(entry);
}
out.coverage = { ok: problems.length === 0 && waveViolations.length === 0, items: coverage, problems };
fs.writeFileSync(path.join(repo, 'port/domains.json'), `${JSON.stringify(out, null, 1)}\n`);

// ---------------------------------------------------------------- printing
if (args.has('--tests'))
    for (const f of testFiles) {
        const { ranked } = testScores.get(f);
        const margin = (ranked[0]?.[1] ?? 0) - (ranked[1]?.[1] ?? 0);
        const flag = TEST_OVERRIDES[f] ? 'override' : testMoved.has(f) ? 'moved' : margin <= 2 ? 'LOW' : '';
        console.log(`${flag.padEnd(8)} ${f.replace('tests/Feature/', '')} -> ${testOwner.get(f)}  [${ranked.slice(0, 4).map(([d, s]) => `${d}:${s}`).join(' ')}]${testMoved.has(f) ? `  moved ${testMoved.get(f)}` : ''}`);
    }
if (args.has('--deps'))
    for (const [from, m] of deps) for (const [to, why] of m) console.log(`${from}(w${waveOf(from)}) -> ${to}(w${waveOf(to)}) ${why.size}: ${[...why].slice(0, 6).join(' | ')}`);
if (args.has('--ui')) for (const f of uiFiles) console.log(`${uiOwner.get(f)}\t${lineCount(f)}\t${f}\t${uiWhy.get(f)}`);

const pad = (s, n) => String(s).padEnd(n);
const padl = (s, n) => String(s).padStart(n);
console.log(`${pad('domain', 28)}${pad('track', 7)}${padl('wave', 5)}${padl('source', 8)}${padl('tests', 7)}${padl('files', 7)}${padl('cases', 7)}${padl('routes', 7)}${padl('tools', 6)}`);
for (const r of rows.sort((a, b) => a.wave - b.wave || a.track.localeCompare(b.track) || a.name.localeCompare(b.name)))
    console.log(
        `${pad(r.name, 28)}${pad(r.track, 7)}${padl(r.wave, 5)}${padl(r.lines.source, 8)}${padl(r.lines.tests, 7)}${padl(r.tests.length + r.js_tests.length, 7)}${padl(r.tests.reduce((a, t) => a + t.cases, 0), 7)}${padl(r.routes_count ?? '', 7)}${padl(r.mcp_tools?.length ?? '', 6)}`,
    );
const tot = rows.filter((r) => r.track !== 'slice');
console.log(`${pad('total (excl. slice)', 40)}${padl(tot.reduce((a, r) => a + r.lines.source, 0), 8)}${padl(tot.reduce((a, r) => a + r.lines.tests, 0), 7)}`);
console.log('\nCoverage:');
for (const c of coverage) console.log(`  ${pad(c.label, 32)} ${padl(c.total, 5)} assigned ${padl(c.total - c.missing - c.unknown, 5)}${c.missing ? `  MISSING ${c.missing}` : ''}`);
if (waveViolations.length) {
    console.log(`\nWave order: ${waveViolations.length} dependencies on the same or a later wave without a seam:`);
    for (const v of waveViolations) console.log(`  ${v.from}(w${waveOf(v.from)}) -> ${v.to}(w${waveOf(v.to)}) ${v.n} refs: ${v.sample.join(' | ')}`);
} else console.log(`\nWave order: every dependency is on an earlier wave, the same wave (${sameWave.length} links) or a declared seam (${[...seamUse.values()].reduce((a, m) => a + m.size, 0)} seams, ${stubCreator.size} stub modules).`);
if (problems.length) {
    console.log(`\n${problems.length} problems:`);
    for (const p of problems.slice(0, args.has('--all') ? Infinity : 60)) console.log(`  ${p}`);
}
console.log(out.coverage.ok ? '\nOK: full coverage, disjoint, waves ordered.' : '\nFAILED');
process.exit(out.coverage.ok ? 0 : 1);
