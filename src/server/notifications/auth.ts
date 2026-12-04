/**
 * Illuminate\Auth\Notifications\VerifyEmail and ResetPassword, with the app's
 * AppServiceProvider::configureAccountEmails() content as the default toMail.
 *
 *   await notify(user, new VerifyEmail());                 // $user->sendEmailVerificationNotification()
 *   await notify(user, new ResetPassword(token));          // $user->sendPasswordResetNotification($token)
 *   VerifyEmail.createUrlUsing((user) => ...);             // same hooks as Laravel
 */
import crypto from 'node:crypto';
import { runScoped } from '@/server/context';
import { route } from '@/server/http/router';
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { temporarySignedRoute } from '@/server/laravel/url';
import { BrandMail } from '@/server/mail/BrandMail';
import { MailMessage } from './MailMessage';
import { Notification, type Notifiable } from './Notification';

/* eslint-disable @typescript-eslint/no-explicit-any */
type User = any;

/** AppServiceProvider::minutes(). */
export function minutesInWords(minutes: number): string {
    if (minutes === 60) return 'an hour';
    if (minutes % 60 === 0) return `${minutes / 60} hours`;
    return `${minutes} minutes`;
}

export class VerifyEmail extends Notification {
    static override phpClass = 'Illuminate\\Auth\\Notifications\\VerifyEmail';
    static createUrlCallback: ((notifiable: User) => string) | null = null;
    static toMailCallback: ((notifiable: User, url: string) => MailMessage) | null = null;

    static createUrlUsing(callback: ((notifiable: User) => string) | null): void {
        VerifyEmail.createUrlCallback = callback;
    }
    static toMailUsing(callback: ((notifiable: User, url: string) => MailMessage) | null): void {
        VerifyEmail.toMailCallback = callback;
    }

    override via(): string[] {
        return ['mail'];
    }

    /** AppServiceProvider's createUrlUsing: a signed verification.verify link on config('app.url'). */
    verificationUrl(notifiable: User): string {
        if (VerifyEmail.createUrlCallback) return VerifyEmail.createUrlCallback(notifiable);
        const expires = now().addMinutes(Number(config('auth.verification.expire', 60)));
        const email = typeof notifiable.getEmailForVerification === 'function' ? notifiable.getEmailForVerification() : notifiable.email;
        // A fresh scope has no request, so the URL is built on config('app.url') (forceRootUrl).
        return runScoped(() =>
            temporarySignedRoute('verification.verify', expires, { id: notifiable.getKey(), hash: crypto.createHash('sha1').update(String(email)).digest('hex') }),
        );
    }

    override toMail(notifiable: Notifiable): MailMessage {
        const url = this.verificationUrl(notifiable);
        if (VerifyEmail.toMailCallback) return VerifyEmail.toMailCallback(notifiable, url);
        const expire = minutesInWords(Number(config('auth.verification.expire', 60)));
        return BrandMail.apply(new MailMessage().subject('Confirm your email for ServerOS').line('One click and your workspace is ready.').action('Confirm email', url), {
            image: 'verify',
            heading: 'Confirm your email',
            paragraphs: ['One click and your workspace is ready. Then connect a server you already run, and ServerOS finds everything on it.'],
            button: { label: 'Confirm email', url },
            note: `The link works for ${expire}. If you didn’t sign up for ServerOS, ignore this email and nothing else will arrive.`,
        });
    }
}

export class ResetPassword extends Notification {
    static override phpClass = 'Illuminate\\Auth\\Notifications\\ResetPassword';
    static toMailCallback: ((notifiable: User, token: string) => MailMessage) | null = null;

    static toMailUsing(callback: ((notifiable: User, token: string) => MailMessage) | null): void {
        ResetPassword.toMailCallback = callback;
    }

    constructor(public token: string) {
        super();
    }

    override via(): string[] {
        return ['mail'];
    }

    override toMail(notifiable: Notifiable): MailMessage {
        if (ResetPassword.toMailCallback) return ResetPassword.toMailCallback(notifiable, this.token);
        const n = notifiable as User;
        const email = typeof n.getEmailForPasswordReset === 'function' ? n.getEmailForPasswordReset() : '';
        const url = String(config('app.url') ?? '').replace(/\/+$/, '') + route('password.reset', { token: this.token, email }, false);
        const broker = String(config('auth.defaults.passwords') ?? 'users');
        const expires = minutesInWords(Number(config(`auth.passwords.${broker}.expire`, 60)));
        return BrandMail.apply(
            new MailMessage().subject('Reset your ServerOS password').line('Someone asked to reset the password for your ServerOS account.').action('Choose a new password', url),
            {
                image: 'reset',
                heading: 'Reset your password',
                paragraphs: ['Someone asked to reset the password for your ServerOS account. If it was you, choose a new one and you’re back in.'],
                button: { label: 'Choose a new password', url },
                note: `The link works for ${expires}. If you didn’t ask for this, ignore this email and your password stays as it is.`,
            },
        );
    }
}
