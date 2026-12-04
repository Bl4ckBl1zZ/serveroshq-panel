/**
 * The pages the upgrade simulation renders on both apps, with the seeded data (seed.php):
 * who looks, and the Inertia component the page must come back as.
 */
import type { Manifest } from './client';

export type Viewer = 'guest' | 'owner' | 'member' | 'custom' | 'invitee';

export interface PageVisit {
    key: string;
    url: string;
    as: Viewer;
    component: string;
    status?: number;
    /** Text that proves the old data is on the page. */
    text?: string;
}

export function pages(m: Manifest): PageVisit[] {
    const w = `/${m.old.workspace.slug}`;
    const web = m.new.machines.web;
    const enrolled = m.daemon?.machine_id;
    const machineTabs = ['overview', 'readme', 'services', 'system-updates', 'backups', 'firewall', 'access', 'terminal', 'scheduled', 'usage', 'ports', 'files', 'specs', 'deployments'];
    return [
        { key: 'login', url: '/login', as: 'guest', component: 'auth/Login' },
        { key: 'forgot-password', url: '/forgot-password', as: 'guest', component: 'auth/ForgotPassword' },
        { key: 'status', url: `/status/${m.new.status_page.slug}`, as: 'guest', component: 'status/Show', text: 'Web status' },
        { key: 'status-embed', url: `/status/${m.new.status_page.slug}/embed`, as: 'guest', component: 'status/Embed' },
        { key: 'invitation', url: `/invitations/${m.new.invitation.token}`, as: 'invitee', component: 'auth/AcceptInvitation', text: 'Acme' },
        { key: 'workspaces', url: '/workspaces', as: 'owner', component: 'workspaces/Index', text: 'Acme' },
        { key: 'settings-profile', url: '/settings/profile', as: 'owner', component: 'settings/Profile', text: 'Olivia Owner' },
        { key: 'settings-appearance', url: '/settings/appearance', as: 'owner', component: 'settings/Appearance' },
        { key: 'settings-security', url: '/settings/security', as: 'owner', component: 'settings/Security', text: '"provider":"github"' },
        { key: 'home', url: w, as: 'owner', component: 'workspace/Home' },
        { key: 'home-member', url: w, as: 'member', component: 'workspace/Home' },
        { key: 'setup', url: `${w}/setup`, as: 'owner', component: 'workspace/SetupGuide' },
        { key: 'help', url: `${w}/help`, as: 'owner', component: 'workspace/Help' },
        { key: 'activity', url: `${w}/activity`, as: 'owner', component: 'workspace/Activity' },
        { key: 'machines', url: `${w}/machines`, as: 'owner', component: 'workspace/Machines', text: 'web-1' },
        { key: 'machines-custom', url: `${w}/machines`, as: 'custom', component: 'workspace/Machines', text: 'web-1' },
        { key: 'machine', url: `${w}/machines/${web}`, as: 'owner', component: 'workspace/MachineShow', text: 'web-1' },
        ...machineTabs.map((tab) => ({ key: `machine-${tab}`, url: `${w}/machines/${web}/${tab}`, as: 'owner' as const, component: 'workspace/MachineShow' })),
        ...(enrolled ? [{ key: 'machine-enrolled', url: `${w}/machines/${enrolled}`, as: 'owner' as const, component: 'workspace/MachineShow', text: 'daemon-host' }] : []),
        { key: 'machine-settings', url: `${w}/machines/${web}/settings`, as: 'owner', component: 'workspace/MachineSettings' },
        { key: 'services', url: `${w}/services`, as: 'owner', component: 'workspace/Services' },
        { key: 'projects', url: `${w}/projects`, as: 'owner', component: 'workspace/Projects' },
        { key: 'code', url: `${w}/code`, as: 'owner', component: 'workspace/code/WorkspaceCode' },
        { key: 'workflows', url: `${w}/workflows`, as: 'owner', component: 'workspace/Workflows', text: 'Old key flow' },
        { key: 'workflow', url: `${w}/workflows/${m.old.workflow.id}`, as: 'owner', component: 'workspace/WorkflowEditor', text: 'OLDSECRET' },
        { key: 'monitors', url: `${w}/monitors`, as: 'owner', component: 'workspace/Monitors', text: 'Homepage' },
        { key: 'monitor', url: `${w}/monitors/${m.new.monitor}`, as: 'owner', component: 'workspace/MonitorShow', text: 'Homepage' },
        { key: 'logs', url: `${w}/logs`, as: 'owner', component: 'workspace/Logs' },
        { key: 'updates', url: `${w}/updates`, as: 'owner', component: 'workspace/Updates' },
        { key: 'fixes', url: `${w}/fixes`, as: 'owner', component: 'workspace/Fixes' },
        { key: 'backups', url: `${w}/backups`, as: 'owner', component: 'workspace/Backups' },
        { key: 'backups-machines', url: `${w}/backups/machines`, as: 'owner', component: 'workspace/Backups' },
        { key: 'backups-destinations', url: `${w}/backups/destinations`, as: 'owner', component: 'workspace/Backups', text: 's3://acme-backups' },
        { key: 'backups-history', url: `${w}/backups/history`, as: 'owner', component: 'workspace/Backups' },
        { key: 'integrations', url: `${w}/integrations`, as: 'owner', component: 'workspace/Integrations', text: 'n8n (old key)' },
        { key: 'integration', url: `${w}/integrations/${m.old.n8n.id}`, as: 'owner', component: 'workspace/IntegrationShow', text: 'n8n (old key)' },
        { key: 'ws-general', url: `${w}/settings/general`, as: 'owner', component: 'workspace/settings/General' },
        { key: 'ws-profile', url: `${w}/settings/profile`, as: 'owner', component: 'workspace/settings/Profile' },
        { key: 'ws-appearance', url: `${w}/settings/appearance`, as: 'owner', component: 'workspace/settings/Appearance' },
        { key: 'ws-members', url: `${w}/settings/members`, as: 'owner', component: 'workspace/settings/Members', text: 'Deployers' },
        { key: 'ws-members-member', url: `${w}/settings/members`, as: 'member', component: 'workspace/settings/Members' },
        { key: 'ws-security', url: `${w}/settings/security`, as: 'owner', component: 'workspace/settings/Security' },
        { key: 'ws-api', url: `${w}/settings/api`, as: 'owner', component: 'workspace/settings/Api', text: 'CI key' },
        { key: 'ws-mcp', url: `${w}/settings/mcp`, as: 'owner', component: 'workspace/settings/Mcp', text: 'Claude desktop' },
        { key: 'ws-tags', url: `${w}/settings/tags`, as: 'owner', component: 'workspace/settings/Tags' },
        { key: 'ws-policies', url: `${w}/settings/machine-policies`, as: 'owner', component: 'workspace/settings/MachinePolicies' },
        { key: 'ws-status-page', url: `${w}/settings/status-page`, as: 'owner', component: 'workspace/settings/StatusPage', text: 'Acme status' },
        { key: 'ws-log-storage', url: `${w}/settings/log-storage`, as: 'owner', component: 'workspace/settings/LogStorage' },
        { key: 'ws-domains', url: `${w}/settings/domains`, as: 'owner', component: 'workspace/settings/Domains', text: 'status.acme.test' },
        { key: 'ws-theme', url: `${w}/settings/theme`, as: 'owner', component: 'workspace/settings/Theme' },
        { key: 'ws-github-app', url: `${w}/settings/github/app`, as: 'owner', component: 'workspace/settings/GitHubApp' },
        { key: 'ws-license', url: `${w}/settings/license`, as: 'owner', component: 'workspace/settings/CommunityLicense' },
        { key: 'not-found', url: `${w}/machines/999999`, as: 'owner', component: 'errors/Error', status: 404 },
    ];
}
