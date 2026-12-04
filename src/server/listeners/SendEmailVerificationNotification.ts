/**
 * Illuminate\Auth\Listeners\SendEmailVerificationNotification (on Registered): a new
 * user who must verify their email gets the VerifyEmail notification.
 *
 *   if ($event->user instanceof MustVerifyEmail && ! $event->user->hasVerifiedEmail())
 *       $event->user->sendEmailVerificationNotification();   // $this->notify(new VerifyEmail)
 */
import type { Registered } from '@/server/events/framework';

export class SendEmailVerificationNotification {
    static phpClass = 'Illuminate\\Auth\\Listeners\\SendEmailVerificationNotification';

    async handle(event: Registered): Promise<void> {
        const user = event.user as { hasVerifiedEmail?: () => boolean } | null;
        if (!user || typeof user.hasVerifiedEmail !== 'function' || user.hasVerifiedEmail()) return;
        const { notify } = await import('@/server/notifications');
        const { VerifyEmail } = await import('@/server/notifications/auth');
        await notify(user as object, new VerifyEmail());
    }
}
