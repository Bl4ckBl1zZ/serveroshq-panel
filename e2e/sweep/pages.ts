/**
 * Every page route of port/manifest/pages.json, as the sweep visits it (e2e/specs/sweep.spec.ts):
 * the URL, who looks at it, the edition it belongs to, and the main dialog to open.
 */
import { SWEEP } from '../sweepData';

export type SweepUser = 'guest' | 'owner' | 'admin' | 'member' | 'staff' | 'unverified' | 'joiner' | 'google' | 'invitee' | 'newbie' | 'twoFactor' | 'sso';
export type Edition = 'self-hosted' | 'cloud';

export interface Visit {
    /** File-safe name: the screenshots are <slug>-<theme>.png. */
    slug: string;
    /** The Inertia component the page renders (what the sweep checks). */
    component: string;
    url: string;
    as: SweepUser;
    /** Editions the visit runs on (default: both). */
    editions?: Edition[];
    /** A button that opens the page's main dialog. */
    dialog?: string | RegExp;
    /** Text the page shows once loaded (checked on Next): proof the seeded rows are on it. */
    text?: string | RegExp;
    /** The page has no dark mode (it ignores the system setting). */
    lightOnly?: boolean;
    /** Served by the pair of apps on an empty database (SWEEP_FRESH_URL, SWEEP_FRESH_ORACLE_URL). */
    fresh?: boolean;
    /** The page sits behind password confirmation: confirm when asked. */
    confirm?: boolean;
    /** Problems that are the test setup's, not the page's (they are noted, not failed on). */
    allow?: RegExp;
    /**
     * Server settings the visit needs (the sweep's servers run with both): `agents` is
     * SERVEROS_AGENTS=true, `install` is DAEMON_INSTALL_READY=true. Without them the page answers
     * as Laravel does then (agents: 404; install: the connect dialog's request answers 503).
     */
    needs?: 'agents' | 'install';
    /** The answer the page comes with when it isn't 200 (its own console line for that is expected). */
    status?: number;
    /** Values put in the signed-in user's session just before the visit (Next only), for a page that is reached partway through a flow. */
    session?: () => Record<string, unknown>;
}

const w = `/${SWEEP.workspace}`;
const m = SWEEP.machines.online;
const service = 'docker:aaa';
const machineTabs = ['overview', 'readme', 'services', 'system-updates', 'backups', 'firewall', 'access', 'terminal', 'scheduled', 'usage', 'ports', 'files', 'specs', 'deployments'];
const machineTabText: Record<string, string> = { 'system-updates': 'openssl', backups: 'serveros-pg-postgres-1', scheduled: 'certbot', services: 'nginx', ports: '443' };
const serviceTabs = ['overview', 'deploys', 'settings', 'scaling', 'traffic', 'logs', 'console', 'files', 'database', 'details'];

function oauthQuery(): string {
    const q = new URLSearchParams({
        client_id: SWEEP.oauthClient,
        redirect_uri: SWEEP.oauthRedirect,
        response_type: 'code',
        code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
        code_challenge_method: 'S256',
        state: 'sweep',
    });
    return `/oauth/authorize?${q.toString()}`;
}

/** SsoLinkController's pending link (SsoLinkController.begin): Okta signed in Sam, who has a password, ten minutes to link. */
function ssoLink(): Record<string, unknown> {
    return {
        sso: {
            link: {
                connection: SWEEP.ssoConnection,
                user: SWEEP.ssoUser,
                profile: { subject: 'sweep-okta-sam', email: SWEEP.sso.email, name: 'Sam Single', groups: [] },
                ids: {},
                at: Math.floor(Date.now() / 1000),
                stage: 'password',
            },
        },
    };
}

export function visits(): Visit[] {
    return [
        // Guests.
        { slug: 'auth-login', component: 'auth/Login', url: '/login', as: 'guest', text: 'Sign in' },
        { slug: 'auth-register', component: 'auth/Register', url: '/register', as: 'guest' },
        { slug: 'auth-forgot-password', component: 'auth/ForgotPassword', url: '/forgot-password', as: 'guest' },
        { slug: 'auth-reset-password', component: 'auth/ResetPassword', url: '/reset-password/sweep-reset-token?email=test%40example.com', as: 'guest' },
        { slug: 'auth-accept-invitation', component: 'auth/AcceptInvitation', url: `/invitations/${SWEEP.invitationToken}`, as: 'invitee', text: 'Acme' },
        { slug: 'auth-two-factor-challenge', component: 'auth/TwoFactorChallenge', url: '/two-factor-challenge', as: 'twoFactor' },
        { slug: 'auth-verify-email', component: 'auth/VerifyEmail', url: '/email/verify', as: 'unverified' },
        { slug: 'auth-join-requested', component: 'auth/JoinRequested', url: '/join-requests', as: 'joiner', text: 'Acme' },
        { slug: 'auth-sso-chooser', component: 'auth/SsoChooser', url: `/sso/${SWEEP.ssoWorkspace}`, as: 'guest', text: 'Microsoft Entra ID' },
        { slug: 'auth-sso-required', component: 'auth/SsoRequired', url: `/${SWEEP.ssoWorkspace}`, as: 'sso', text: 'Initech' },
        // Partway through an SSO sign-in for an account that has a password: it signs in to that account once to link it.
        { slug: 'auth-sso-link', component: 'auth/SsoLink', url: '/sso/link', as: 'sso', text: 'Okta', session: ssoLink },
        { slug: 'auth-google-sign-in-required', component: 'auth/GoogleSignInRequired', url: `/${SWEEP.googleWorkspace}`, as: 'google' },
        { slug: 'auth-confirm-password', component: 'auth/ConfirmPassword', url: '/user/confirm-password', as: 'owner' },
        { slug: 'auth-oauth-authorize', component: 'auth/OAuthAuthorize', url: oauthQuery(), as: 'owner', text: 'Claude Code' },
        { slug: 'auth-oauth-authorize-problem', component: 'auth/OAuthAuthorize', url: '/oauth/authorize?client_id=unknown', as: 'owner' },
        { slug: 'install', component: 'install/Install', url: '/install', as: 'guest', editions: ['self-hosted'], fresh: true },
        { slug: 'errors-404', component: 'errors/Error', url: `${w}/no-such-page`, as: 'owner', status: 404 },
        { slug: 'errors-404-machine', component: 'errors/Error', url: `${w}/machines/999999`, as: 'owner', status: 404 },
        { slug: 'errors-other-workspace', component: 'errors/Error', url: `/${SWEEP.staffWorkspace}/machines`, as: 'owner', status: 403 },
        { slug: 'errors-other-workspace-machine', component: 'errors/Error', url: `${w}/machines/${SWEEP.machines.online}`, as: 'staff', status: 403 },
        { slug: 'status-show', component: 'status/Show', url: `/status/${SWEEP.statusSlug}`, as: 'guest', text: 'Worker status' },
        { slug: 'status-embed', component: 'status/Embed', url: `/status/${SWEEP.statusSlug}/embed`, as: 'guest', lightOnly: true },
        { slug: 'themes-show', component: 'themes/Show', url: `/themes/${SWEEP.themeToken}`, as: 'owner', text: 'Harbour' },

        // Account settings.
        { slug: 'settings-profile', component: 'settings/Profile', url: '/settings/profile', as: 'owner' },
        { slug: 'settings-appearance', component: 'settings/Appearance', url: '/settings/appearance', as: 'owner' },
        { slug: 'settings-security', component: 'settings/Security', url: '/settings/security', as: 'owner', confirm: true },

        // Workspaces.
        { slug: 'workspaces-index', component: 'workspaces/Index', url: '/workspaces', as: 'owner', text: 'Acme' },
        { slug: 'workspaces-index-staff', component: 'workspaces/Index', url: '/workspaces', as: 'staff' },
        { slug: 'welcome', component: 'welcome/Welcome', url: `/${SWEEP.welcomeWorkspace}/welcome`, as: 'newbie', lightOnly: true },
        { slug: 'home', component: 'workspace/Home', url: w, as: 'owner' },
        { slug: 'home-member', component: 'workspace/Home', url: w, as: 'member' },
        { slug: 'setup-guide', component: 'workspace/SetupGuide', url: `${w}/setup`, as: 'owner' },
        { slug: 'help', component: 'workspace/Help', url: `${w}/help`, as: 'owner' },
        { slug: 'activity', component: 'workspace/Activity', url: `${w}/activity`, as: 'owner', text: 'edge-01' },

        // Machines.
        { slug: 'machines', component: 'workspace/Machines', url: `${w}/machines`, as: 'owner', dialog: /^Connect machine$/, text: 'app-01', needs: 'install' },
        { slug: 'machines-member', component: 'workspace/Machines', url: `${w}/machines`, as: 'member' },
        { slug: 'machine-show', component: 'workspace/MachineShow', url: `${w}/machines/${m}`, as: 'owner', text: 'app-01' },
        ...machineTabs.map((tab) => ({ slug: `machine-show-${tab}`, component: 'workspace/MachineShow', url: `${w}/machines/${m}/${tab}`, as: 'owner' as const, text: machineTabText[tab] })),
        { slug: 'machine-show-offline', component: 'workspace/MachineShow', url: `${w}/machines/${SWEEP.machines.offline}`, as: 'owner', text: 'edge-01' },
        { slug: 'machine-show-maintenance', component: 'workspace/MachineShow', url: `${w}/machines/${SWEEP.machines.maintenance}`, as: 'owner', text: 'staging-01' },
        { slug: 'machine-show-pending', component: 'workspace/MachineShow', url: `${w}/machines/${SWEEP.machines.pending}`, as: 'owner', text: 'dev-01' },
        { slug: 'machine-show-member', component: 'workspace/MachineShow', url: `${w}/machines/${m}`, as: 'member' },
        { slug: 'machine-settings', component: 'workspace/MachineSettings', url: `${w}/machines/${m}/settings`, as: 'owner' },
        { slug: 'machine-settings-status', component: 'workspace/MachineSettings', url: `${w}/machines/${m}/settings/status`, as: 'owner' },
        { slug: 'ssh-access-approval', component: 'workspace/SshAccessApproval', url: `${w}/machines/${m}/access/${SWEEP.sshAccess}`, as: 'owner', text: 'max@laptop' },

        // Services.
        { slug: 'services', component: 'workspace/Services', url: `${w}/services`, as: 'owner', text: 'nginx' },
        { slug: 'deployments', component: 'workspace/Deployments', url: `${w}/deployments`, as: 'owner' },
        { slug: 'service-show', component: 'workspace/ServiceShow', url: `${w}/machines/${m}/services/${service}`, as: 'owner', text: 'serveros-shop' },
        ...serviceTabs.map((tab) => ({ slug: `service-show-${tab}`, component: 'workspace/ServiceShow', url: `${w}/machines/${m}/services/${service}/${tab}`, as: 'owner' as const })),

        // Projects, code, agents, workflows.
        { slug: 'projects', component: 'workspace/Projects', url: `${w}/projects`, as: 'owner', dialog: /^New project$/, text: 'Blog' },
        { slug: 'project-show', component: 'workspace/ProjectShow', url: `${w}/projects/${SWEEP.project}`, as: 'owner', text: 'Shop' },
        { slug: 'code', component: 'workspace/code/WorkspaceCode', url: `${w}/code`, as: 'owner' },
        { slug: 'code-setup', component: 'workspace/code/SetUpCode', url: `${w}/code/setup`, as: 'owner' },
        { slug: 'code-changes', component: 'workspace/code/ReviewChanges', url: `${w}/code/changes`, as: 'owner' },
        { slug: 'agent-task-show', component: 'workspace/AgentTaskShow', url: `${w}/agents/${SWEEP.agentTask}`, as: 'owner', text: 'applied twice', needs: 'agents' },
        { slug: 'agents', component: 'workspace/Agents', url: `${w}/agents`, as: 'owner', text: 'Fix the coupon total', needs: 'agents' },
        { slug: 'workflows', component: 'workspace/Workflows', url: `${w}/workflows`, as: 'owner', text: 'Restart shop', dialog: /^New workflow$/ },
        { slug: 'workflow-editor', component: 'workspace/WorkflowEditor', url: `${w}/workflows/${SWEEP.workflow}`, as: 'owner', text: 'Restart shop' },

        // Observability.
        { slug: 'monitors', component: 'workspace/Monitors', url: `${w}/monitors`, as: 'owner', dialog: /^(New|Add) monitor$/, text: 'obs-shop' },
        { slug: 'monitor-show', component: 'workspace/MonitorShow', url: `${w}/monitors/${SWEEP.monitor}`, as: 'owner', text: 'obs-shop' },
        { slug: 'monitor-show-down', component: 'workspace/MonitorShow', url: `${w}/monitors/9002`, as: 'owner', text: 'obs-db' },
        { slug: 'logs', component: 'workspace/Logs', url: `${w}/logs`, as: 'owner', text: 'order placed' },
        { slug: 'updates', component: 'workspace/Updates', url: `${w}/updates`, as: 'owner', text: 'openssl' },
        { slug: 'fixes', component: 'workspace/Fixes', url: `${w}/fixes`, as: 'owner', text: 'Shop runs out of memory' },
        { slug: 'fixes-selected', component: 'workspace/Fixes', url: `${w}/fixes?fix=${SWEEP.fix}`, as: 'owner', text: 'Shop runs out of memory' },
        { slug: 'backups', component: 'workspace/Backups', url: `${w}/backups`, as: 'owner' },
        { slug: 'backups-machines', component: 'workspace/Backups', url: `${w}/backups/machines`, as: 'owner' },
        { slug: 'backups-destinations', component: 'workspace/Backups', url: `${w}/backups/destinations`, as: 'owner', text: 'Storage Box', dialog: /^Add destination$/ },
        { slug: 'backups-history', component: 'workspace/Backups', url: `${w}/backups/history`, as: 'owner', text: 'serveros-pg-postgres-1' },
        { slug: 'external-service-show', component: 'workspace/ExternalServiceShow', url: `${w}/external-services/${SWEEP.externalService}`, as: 'owner', text: 'Main database' },
        { slug: 'import-show', component: 'workspace/ImportShow', url: `${w}/imports/${SWEEP.import}`, as: 'owner' },

        // Integrations.
        { slug: 'integrations', component: 'workspace/Integrations', url: `${w}/integrations`, as: 'owner', text: 'Acme Slack' },
        { slug: 'integration-show-slack', component: 'workspace/IntegrationShow', url: `${w}/integrations/${SWEEP.integration.slack}`, as: 'owner', text: 'Acme Slack' },
        { slug: 'integration-show-hetzner', component: 'workspace/IntegrationShow', url: `${w}/integrations/${SWEEP.integration.hetzner}`, as: 'owner', text: 'Hetzner Cloud' },
        { slug: 'slack-link', component: 'workspace/SlackLink', url: `${w}/integrations/${SWEEP.integration.slack}/slack/link/sweepslacklinktoken000000000000000000000`, as: 'owner' },

        // Workspace settings.
        { slug: 'ws-settings-general', component: 'workspace/settings/General', url: `${w}/settings/general`, as: 'owner' },
        { slug: 'ws-settings-profile', component: 'workspace/settings/Profile', url: `${w}/settings/profile`, as: 'owner' },
        { slug: 'ws-settings-appearance', component: 'workspace/settings/Appearance', url: `${w}/settings/appearance`, as: 'owner' },
        { slug: 'ws-settings-members', component: 'workspace/settings/Members', url: `${w}/settings/members`, as: 'owner', text: 'Max Member' },
        { slug: 'ws-settings-members-admin', component: 'workspace/settings/Members', url: `${w}/settings/members`, as: 'admin', text: 'Max Member' },
        { slug: 'ws-settings-members-member', component: 'workspace/settings/Members', url: `${w}/settings/members`, as: 'member' },
        { slug: 'ws-settings-security', component: 'workspace/settings/Security', url: `${w}/settings/security`, as: 'owner', confirm: true },
        { slug: 'ws-settings-api', component: 'workspace/settings/Api', url: `${w}/settings/api`, as: 'owner', text: 'Deploy script', dialog: /^New API key$/ },
        { slug: 'ws-settings-mcp', component: 'workspace/settings/Mcp', url: `${w}/settings/mcp`, as: 'owner' },
        { slug: 'ws-settings-tags', component: 'workspace/settings/Tags', url: `${w}/settings/tags`, as: 'owner', text: 'Customer facing', dialog: /^New tag$/ },
        { slug: 'ws-settings-machine-policies', component: 'workspace/settings/MachinePolicies', url: `${w}/settings/machine-policies`, as: 'owner', text: 'Staging', dialog: /^New policy$/ },
        { slug: 'ws-settings-status-page', component: 'workspace/settings/StatusPage', url: `${w}/settings/status-page`, as: 'owner', allow: /https:\/\/localhost\/status\// },
        { slug: 'ws-settings-log-storage', component: 'workspace/settings/LogStorage', url: `${w}/settings/log-storage`, as: 'owner' },
        { slug: 'ws-settings-domains', component: 'workspace/settings/Domains', url: `${w}/settings/domains`, as: 'owner' },
        { slug: 'ws-settings-theme', component: 'workspace/settings/Theme', url: `${w}/settings/theme`, as: 'owner' },
        // Self-hosted only: the cloud answers 404, like Laravel.
        { slug: 'ws-settings-github-app', component: 'workspace/settings/GitHubApp', url: `${w}/settings/github/app`, as: 'owner', editions: ['self-hosted'] },
        { slug: 'ws-settings-license', component: 'workspace/settings/CommunityLicense', url: `${w}/settings/license`, as: 'owner', editions: ['self-hosted'] },
        { slug: 'ws-settings-github-app-cloud', component: 'errors/Error', url: `${w}/settings/github/app`, as: 'owner', editions: ['cloud'], status: 404 },
        { slug: 'ws-settings-license-cloud', component: 'errors/Error', url: `${w}/settings/license`, as: 'owner', editions: ['cloud'], status: 404 },
    ];
}
