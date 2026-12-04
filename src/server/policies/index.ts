/**
 * Policy and ability registration (AuthServiceProvider auto-discovery plus the
 * Gate::define calls in AppServiceProvider::boot).
 *
 *   import '@/server/policies';   // once at boot; the HTTP layer imports it
 */
import { Gate } from '@/server/auth/gate';
import { WorkspacePolicy } from './WorkspacePolicy';

export { WorkspacePolicy };

/** Register the app's policies and abilities (idempotent). */
export function registerPolicies(): void {
    Gate.policy('App\\Models\\Workspace', WorkspacePolicy);

    // AppServiceProvider.php:125-126
    Gate.define('viewAdmin', (user) => Boolean(user.is_admin) && user.email_verified_at != null && user.two_factor_confirmed_at != null);
    Gate.define('viewPulse', (user) => Gate.forUser(user).allows('viewAdmin'));
}

registerPolicies();
