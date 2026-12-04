/**
 * App\Listeners\SignOutOtherSessions: turning two-factor on signs you out everywhere
 * else, as changing the password does: a session someone else already has shouldn't
 * outlive the new protection.
 *
 * PHP: SessionController::signOutOthers(request(), $event->user);
 */
import { scoped } from '@/server/context';
import type { TwoFactorAuthenticationConfirmed } from '@/server/events/framework';
import { signOutOthers } from '@/server/http/controllers/Settings/SessionController';
import type { Request } from '@/server/http/Request';

export class SignOutOtherSessions {
    static phpClass = 'App\\Listeners\\SignOutOtherSessions';

    async handle(event: TwoFactorAuthenticationConfirmed): Promise<void> {
        const req = scoped<Request>('request');
        if (!req) throw new Error('App\\Listeners\\SignOutOtherSessions needs the current request (request()).');
        await signOutOthers(req, event.user);
    }
}
