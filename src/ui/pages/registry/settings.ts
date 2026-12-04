/** Ported pages under resources/js/pages/settings (one line each). */
import type { PageLoaders } from './types';

export const settingsPages: PageLoaders = {
    'settings/Appearance': () => import('../settings/Appearance'),
    'settings/Profile': () => import('../settings/Profile'),
    'settings/Security': () => import('../settings/Security'),
};
