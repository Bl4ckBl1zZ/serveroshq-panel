/**
 * App\Support\Auth\SignUps (app/Support/Auth/SignUps.php): who may make an account.
 * Cloud is open; a self-hosted panel is invite only once it has an owner, unless
 * config('serveros.sign_ups') is 'open'.
 */
import { sql } from 'kysely';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { phpTrim } from '@/server/laravel/validation/support';
import { User } from '@/server/models/User';
import { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { WorkspaceInvitation } from '@/server/models/WorkspaceInvitation';
import type { Workspace } from '@/server/models/Workspace';
import { Edition } from '@/server/support/Edition';

export const SignUps = {
    CLOSED: 'This panel is invite only. Ask its owner to invite you, then sign up with the email the invite went to.',

    async open(): Promise<boolean> {
        return !Edition.selfHosted() || config('serveros.sign_ups') === 'open' || (await User.query().doesntExist());
    },

    async allows(email: string, googleDomain: string | null = null): Promise<boolean> {
        if (await SignUps.open()) return true;

        if (
            await WorkspaceInvitation.query()
                .whereRaw(sql`lower(email) = ${Str.lower(phpTrim(email))}`)
                .where('expires_at', '>', now())
                .exists()
        ) {
            return true;
        }

        const domain =
            googleDomain === null
                ? null
                : await WorkspaceEmailDomain.query().where('domain', Str.lower(googleDomain)).whereNotNull('verified_at').first();
        const workspace = domain === null ? null : await domain.related<Workspace>('workspace');

        return workspace !== null && workspace !== undefined && workspace.domain_join !== 'off' && workspace.hasGoogleTeamAccess();
    },
};
