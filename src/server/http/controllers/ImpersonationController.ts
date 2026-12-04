/**
 * App\Http\Controllers\ImpersonationController (`impersonation.stop`, POST admin/return):
 * leave View as, back to the person's page in the admin area, or signed out when
 * the admin lost their access meanwhile.
 */
import { Auth } from '@/server/auth';
import { config } from '@/server/laravel/config';
import type { User } from '@/server/models/User';
import { Audited } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Impersonation } from '../impersonation';
import { Inertia } from '../inertia';
import type { Handler } from '../types';

export const audit = { __invoke: Audited };

export const __invoke: Handler = async (req) => {
    const viewed = req.user<User>()!;
    const admin = await Impersonation.stop(req);
    const appUrl = String(config('app.url') ?? '').replace(/\/+$/, '');

    if (admin === null) {
        AuditContext.nothingChanged();
        await Auth.guard('web').logout();
        await req.session().invalidate();
        req.session().regenerateToken();

        return Inertia.location(`${appUrl}/login`);
    }

    return Inertia.location(`${appUrl}/admin/users/${viewed.id}`);
};
