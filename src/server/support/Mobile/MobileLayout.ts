/** App\Support\Mobile\MobileLayout (app/Support/Mobile/MobileLayout.php). */
import { config } from '@/server/laravel/config';
import { User } from '@/server/models/User';

/**
 * The new dashboard's phone layout: a tab bar, a phone header with a back link, pull to refresh
 * and an offline bar, below 768px. It's built for the new dashboard only, so people on the
 * classic one keep the layout they have.
 */
export class MobileLayout {
    /** Whether this person gets it (SERVEROS_MOBILE): on, off, or "staff" for the panel's admins only. */
    static enabled(user: User | null): boolean {
        if (user === null || user.dashboard_design !== User.NEW_ACCOUNT_DASHBOARD) return false;

        const setting = config('serveros.mobile');
        if (setting === 'staff') return user.is_admin === true;

        return setting === true || ['1', 'true', 'on', 'yes'].includes(String(setting).trim().toLowerCase());
    }
}
