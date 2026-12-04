/**
 * Inertia component name -> React page module (same relative path and name as
 * resources/js/pages). Add one line per ported page to the registry file of
 * its folder (registry/<folder>.ts), or here for other folders:
 *   'auth/Login': () => import('../auth/Login'),
 */
import { authPages } from './registry/auth';
import { machineShowPages } from './registry/machineShow';
import { observabilityPages } from './registry/observability';
import { settingsPages } from './registry/settings';
import type { PageLoaders } from './registry/types';
import { workspacePages } from './registry/workspace';
import { workspaceSettingsPages } from './registry/workspaceSettings';

export const pages: PageLoaders = {
    Dashboard: () => import('./Dashboard'),
    'errors/Error': () => import('./errors/Error'),
    // Laravel Pulse's dashboard (a Livewire page in PHP; GET admin/pulse).
    'admin/Pulse': () => import('./admin/Pulse'),
    'install/Install': () => import('./install/Install'),
    'themes/Show': () => import('./themes/Show'),
    'workspaces/Index': () => import('./workspaces/Index'),
    'welcome/Welcome': () => import('./welcome/Welcome'),
    ...authPages,
    ...settingsPages,
    ...workspacePages,
    ...machineShowPages,
    ...workspaceSettingsPages,
    ...observabilityPages,
};
