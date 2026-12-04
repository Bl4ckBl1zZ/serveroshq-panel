/**
 * App\Support\Licensing\SupportAsk (app/Support/Licensing/SupportAsk.php).
 *
 * A self-hosted install asks the people who run it, once they've had a week with
 * it and connected a machine, to donate or get a Scale license. Never on
 * serveros.com, never once the workspace is licensed, and never for members who
 * can't act on it. Dismissing it is the browser's to remember, for a few months.
 */
import { can } from '@/server/auth/gate';
import { Feature } from '@/server/enums/Feature';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Edition } from '@/server/support/Edition';
import { CommunityLicense } from './CommunityLicense';

function licensed(workspace: Workspace): boolean {
    for (const feature of CommunityLicense.paidFeatures()) {
        if (workspace.hasFeature(Feature.from(feature))) {
            return true;
        }
    }

    return false;
}

export const SupportAsk = {
    AFTER_DAYS: 7,

    async for(workspace: Workspace, user: User | null, machines: number): Promise<{ donateUrl: string; licenseUrl: string } | null> {
        if (
            !Edition.selfHosted() ||
            !config('serveros.support_ask.enabled', true) ||
            user === null ||
            !(await can(user, 'manageSettings', workspace)) ||
            machines === 0 ||
            workspace.created_at == null ||
            workspace.created_at.gt(now().subDays(SupportAsk.AFTER_DAYS)) ||
            licensed(workspace)
        ) {
            return null;
        }

        return {
            donateUrl: String(config('serveros.support_ask.donate_url') ?? ''),
            licenseUrl: String(config('serveros.support_ask.license_url') ?? ''),
        };
    },
};
