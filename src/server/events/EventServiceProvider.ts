/**
 * Every event -> listener binding the app registers (port/manifest/events.json
 * `registered_listeners`, in order), and the boot wiring.
 *
 *   registerEventBindings(dispatcher);   // done by the Event facade's factory
 *
 * Sources: EventServiceProvider discovery (DeployQueued, SignOutOtherSessions),
 * AppServiceProvider::boot (the closures, Event::subscribe(RecordAccountEvents)) and
 * Laravel's own (Registered -> SendEmailVerificationNotification). Pulse's Logout
 * closure is left out: Pulse isn't ported.
 */
import { sql } from 'kysely';
import { scoped } from '@/server/context';
import { Impersonation } from '@/server/http/impersonation';
import { LOCALE_COOKIE } from '@/server/http/middleware/app/SetLocale';
import type { Request } from '@/server/http/Request';
import { config } from '@/server/laravel/config';
import { Cache } from '@/server/laravel/cache';
import { time } from '@/server/laravel/clock';
import type { Dispatcher, Listener } from './Dispatcher';
import type { EmailUnsubscribed } from './EmailUnsubscribed';

/** MailHealth::sent(): Event::listen(MessageSent::class, fn () => MailHealth::sent()). */
export const MAIL_HEALTH_LAST_SENT = 'mail-health:last-sent';
const mailHealthSent: Listener = async () => {
    await Cache.forever(MAIL_HEALTH_LAST_SENT, time());
};

/** AppServiceProvider.php:103: a sign-in keeps the language picked while signed out (the locale cookie) on the account. */
const rememberLocaleOnLogin: Listener = async (event: unknown) => {
    const req = scoped<Request>('request');
    if (!req) return;
    const { RecordAccountEvents } = await import('@/server/listeners/RecordAccountEvents');
    if (RecordAccountEvents.signInMethod(req.routeName()) === null) return;
    const locale = req.cookie(LOCALE_COOKIE);
    const { User } = await import('@/server/models/User');
    const user = (event as { user?: unknown }).user;
    if (user instanceof User && typeof locale === 'string' && locale !== user.locale && locale in (config<Record<string, string>>('app.locales') ?? {})) {
        await user.forceFill({ locale }).save();
    }
};

/** AppServiceProvider.php:119: signing out ends a View as session. */
const endImpersonationOnLogout: Listener = async () => {
    const req = scoped<Request>('request');
    if (req?.hasSession()) await Impersonation.end(req, 'signed_out');
};

/** AppServiceProvider.php: unsubscribing from every email ends a yes to ServerOS's updates and offers too. */
const endMarketingEmailsOnUnsubscribe: Listener = async (event: unknown) => {
    const { User } = await import('@/server/models/User');
    const { MarketingEmails } = await import('@/server/mail/MarketingEmails');
    const users = await User.query().whereRaw(sql`lower(email) = ${(event as EmailUnsubscribed).email}`).whereNotNull('marketing_emails_at').get();
    for (const user of users) await MarketingEmails.set(user, false, 'unsubscribe');
};

export interface EventBinding {
    event: string;
    listeners: Listener[];
}

const R = 'App\\Listeners\\RecordAccountEvents';

export const eventBindings: EventBinding[] = [
    { event: 'App\\Events\\DeployQueued', listeners: ['App\\Listeners\\PointDomainsAtCloudflare@handle'] },
    { event: 'App\\Events\\EmailUnsubscribed', listeners: [endMarketingEmailsOnUnsubscribe] },
    { event: 'Illuminate\\Auth\\Events\\CurrentDeviceLogout', listeners: [`${R}@logout`, endImpersonationOnLogout] },
    { event: 'Illuminate\\Auth\\Events\\Failed', listeners: [`${R}@failed`] },
    { event: 'Illuminate\\Auth\\Events\\Login', listeners: [rememberLocaleOnLogin, `${R}@login`] },
    { event: 'Illuminate\\Auth\\Events\\Logout', listeners: [`${R}@logout`, endImpersonationOnLogout] },
    { event: 'Illuminate\\Auth\\Events\\PasswordReset', listeners: [`${R}@passwordReset`] },
    { event: 'Illuminate\\Auth\\Events\\PasswordResetLinkSent', listeners: [`${R}@resetLinkSent`] },
    { event: 'Illuminate\\Auth\\Events\\Registered', listeners: ['Illuminate\\Auth\\Listeners\\SendEmailVerificationNotification'] },
    { event: 'Illuminate\\Auth\\Events\\Verified', listeners: [`${R}@verified`] },
    { event: 'Illuminate\\Mail\\Events\\MessageSent', listeners: [mailHealthSent] },
    { event: 'Laravel\\Fortify\\Events\\RecoveryCodesGenerated', listeners: [`${R}@recoveryCodes`] },
    { event: 'Laravel\\Fortify\\Events\\TwoFactorAuthenticationChallenged', listeners: [`${R}@challenged`] },
    { event: 'Laravel\\Fortify\\Events\\TwoFactorAuthenticationConfirmed', listeners: [`${R}@twoFactorOn`, 'App\\Listeners\\SignOutOtherSessions@handle'] },
    { event: 'Laravel\\Fortify\\Events\\TwoFactorAuthenticationDisabled', listeners: [`${R}@twoFactorOff`] },
    { event: 'Laravel\\Fortify\\Events\\TwoFactorAuthenticationFailed', listeners: [`${R}@wrongCode`] },
    { event: 'Laravel\\Passkeys\\Events\\PasskeyDeleted', listeners: [`${R}@passkeyRemoved`] },
    { event: 'Laravel\\Passkeys\\Events\\PasskeyRegistered', listeners: [`${R}@passkeyAdded`] },
    { event: 'Laravel\\Passkeys\\Events\\PasskeyVerified', listeners: [`${R}@passkeyVerified`] },
];

export function registerEventBindings(dispatcher: Dispatcher): void {
    for (const binding of eventBindings) {
        for (const listener of binding.listeners) dispatcher.listen(binding.event, listener);
    }
}
