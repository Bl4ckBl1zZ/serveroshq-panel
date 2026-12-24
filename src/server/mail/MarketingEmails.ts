/**
 * App\Support\Mail\MarketingEmails: whether someone said yes to ServerOS's own emails
 * about updates, new features, community events and offers. Off until they tick it at
 * sign-up or turn it on in their profile; `marketing_emails_at` is when they did.
 */
import { now } from '@/server/laravel/clock';
import { AccountEvent } from '@/server/models/AccountEvent';
import type { User } from '@/server/models/User';
import { Edition } from '@/server/support/Edition';

export const MarketingEmails = {
    /** Only ServerOS's hosted panel asks: a self-hosted panel isn't run by ServerOS. */
    offered(): boolean {
        return !Edition.selfHosted();
    },

    /** Records the change in the account's history. False when it was already so. */
    async set(user: User, on: boolean, from: 'signup' | 'settings' | 'unsubscribe'): Promise<boolean> {
        if (on === (user.marketing_emails_at != null)) return false;

        await user.forceFill({ marketing_emails_at: on ? now() : null }).save();
        await AccountEvent.record(user, on ? 'marketing_emails.on' : 'marketing_emails.off', { from });

        return true;
    },
};
