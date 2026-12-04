/**
 * Laravel Pulse's dashboard route (`GET admin/pulse`, name `pulse`, the `pulse` middleware group:
 * Sentinel, web, auth, verified, StaffTwoFactor, Gate viewPulse). PHP renders the Livewire
 * dashboard (resources/views/vendor/pulse/dashboard.blade.php); here it is the `admin/Pulse`
 * page with the same cards (support/Pulse/Dashboard.ts).
 */
import { dashboardProps } from '@/server/support/Pulse/Dashboard';
import { inertia } from '../inertia';
import type { Handler } from '../types';

export const routeKey = 'pulse';

export const handler: Handler = (req) => {
    const query = (name: string): string | null => {
        const value = req.queryParam<unknown>(name, null);
        return typeof value === 'string' && value !== '' ? value : null;
    };
    return inertia('admin/Pulse', dashboardProps(query));
};
