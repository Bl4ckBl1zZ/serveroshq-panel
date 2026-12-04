/** Ported pages under resources/js/pages/workspace/settings (one line each). */
import type { PageLoaders } from './types';

export const workspaceSettingsPages: PageLoaders = {
    'workspace/settings/Api': () => import('../workspace/settings/Api'),
    'workspace/settings/Appearance': () => import('../workspace/settings/Appearance'),
    'workspace/settings/CommunityLicense': () => import('../workspace/settings/CommunityLicense'),
    'workspace/settings/Domains': () => import('../workspace/settings/Domains'),
    'workspace/settings/General': () => import('../workspace/settings/General'),
    'workspace/settings/GitHubApp': () => import('../workspace/settings/GitHubApp'),
    'workspace/settings/LogStorage': () => import('../workspace/settings/LogStorage'),
    'workspace/settings/MachinePolicies': () => import('../workspace/settings/MachinePolicies'),
    'workspace/settings/Mcp': () => import('../workspace/settings/Mcp'),
    'workspace/settings/Members': () => import('../workspace/settings/Members'),
    'workspace/settings/Profile': () => import('../workspace/settings/Profile'),
    'workspace/settings/Security': () => import('../workspace/settings/Security'),
    'workspace/settings/StatusPage': () => import('../workspace/settings/StatusPage'),
    'workspace/settings/Tags': () => import('../workspace/settings/Tags'),
    'workspace/settings/Theme': () => import('../workspace/settings/Theme'),
};
