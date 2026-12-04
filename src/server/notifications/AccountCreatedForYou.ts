/**
 * App\Notifications\AccountCreatedForYou: staff made an account for someone; they
 * choose a password through a reset link.
 *
 * The reset token comes from Password::broker()->createToken($user) (auth/passwords),
 * or from a creator set with `setPasswordTokenCreator()`.
 */
import { route } from '@/server/http/router';
import { config } from '@/server/laravel/config';
import { MailMessage } from './MailMessage';
import { Notification, type Notifiable } from './Notification';

/* eslint-disable @typescript-eslint/no-explicit-any */
type PasswordTokenCreator = (user: any) => Promise<string> | string;
let createToken: PasswordTokenCreator | null = null;

/** Replaces Password::broker()->createToken($user) (null: back to the broker). */
export function setPasswordTokenCreator(creator: PasswordTokenCreator | null): void {
    createToken = creator;
}

export class AccountCreatedForYou extends Notification {
    static override phpClass = 'App\\Notifications\\AccountCreatedForYou';

    constructor(public workspace: { name: string } & object) {
        super();
    }

    override via(): string[] {
        return ['mail'];
    }

    override async toMail(notifiable: Notifiable): Promise<MailMessage> {
        const user = notifiable as any;
        // Password::broker()->createToken($user), unless something set another creator.
        const token = createToken ? await createToken(user) : await (await import('@/server/auth/passwords')).Password.broker().createToken(user);
        const url = String(config('app.url') ?? '').replace(/\/+$/, '') + route('password.reset', { token, email: user.getEmailForPasswordReset() }, false);
        return new MailMessage()
            .subject('Your ServerOS account is ready')
            .greeting(`Hi ${user.name},`)
            .line(`You’re in early. We’ve set up a ServerOS account for you, with the ${this.workspace.name} workspace and a 14-day Pro trial.`)
            .action('Choose your password', url)
            .line(`The link works for ${String(config('auth.passwords.users.expire', 60))} minutes. After that, use “Forgot your password?” on the sign-in page to get a new one.`);
    }
}
