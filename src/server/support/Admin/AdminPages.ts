/** App\Support\Admin\AdminPages: the admin pages the panel serves itself. */
import { AdminNavItem } from '@/server/support/Extensions/AdminNavItem';
import type { Extensions } from '@/server/support/Extensions/Extensions';

export const AdminPages = {
    register(extensions: Extensions): void {
        extensions.addAdminNavItem(
            new AdminNavItem({ key: 'pulse', label: 'Pulse', icon: 'heart-pulse', path: '/admin/pulse', group: 'platform', after: 'system', external: true }),
        );
    },
};
