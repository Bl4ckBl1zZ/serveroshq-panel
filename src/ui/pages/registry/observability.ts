/** Ported pages of the ui-observability domain (one line each). */
import type { PageLoaders } from './types';

export const observabilityPages: PageLoaders = {
    'workspace/Home': () => import('../workspace/Home'),
    'workspace/Monitors': () => import('../workspace/Monitors'),
    'workspace/MonitorShow': () => import('../workspace/MonitorShow'),
    'workspace/Logs': () => import('../workspace/Logs'),
    'workspace/Activity': () => import('../workspace/Activity'),
    'workspace/ImportShow': () => import('../workspace/ImportShow'),
    'workspace/Updates': () => import('../workspace/Updates'),
    'workspace/Backups': () => import('../workspace/Backups'),
    'status/Show': () => import('../status/Show'),
    'status/Embed': () => import('../status/Embed'),
};
