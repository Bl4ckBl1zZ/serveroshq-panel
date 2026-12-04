/**
 * Illuminate\Auth\Passwords\PasswordBroker: sends reset links and resets passwords
 * with a token from the repository. Both run in a timebox (auth.timebox_duration,
 * 200 ms by default) so the time taken doesn't tell whether the email has an account.
 */
import { userProvider, type EloquentUserProvider } from '@/server/auth/UserProvider';
import { Event } from '@/server/events';
import { PasswordResetLinkSent } from '@/server/events/framework';
import { timebox } from '@/server/fortify/Fortify';
import type { CanResetPassword, DatabaseTokenRepository } from './DatabaseTokenRepository';

/** The broker's statuses (Illuminate\Contracts\Auth\PasswordBroker), also translation keys. */
export const RESET_LINK_SENT = 'passwords.sent';
export const PASSWORD_RESET = 'passwords.reset';
export const INVALID_USER = 'passwords.user';
export const INVALID_TOKEN = 'passwords.token';
export const RESET_THROTTLED = 'passwords.throttled';

type Credentials = Record<string, unknown>;

export class PasswordBroker {
    static phpClass = 'Illuminate\\Auth\\Passwords\\PasswordBroker';

    constructor(
        protected readonly tokens: DatabaseTokenRepository,
        protected readonly users: EloquentUserProvider = userProvider(),
        protected readonly timeboxDuration = 200000,
    ) {}

    /** Sends a reset link to the user with these credentials; returns a status. */
    async sendResetLink(credentials: Credentials, callback: ((user: CanResetPassword, token: string) => unknown) | null = null): Promise<string> {
        return timebox(this.timeboxDuration, async () => {
            const user = await this.getUser(credentials);

            if (user === null) return INVALID_USER;

            if (await this.tokens.recentlyCreatedToken(user)) return RESET_THROTTLED;

            const token = await this.tokens.create(user);

            if (callback) {
                const result = await callback(user, token);
                return (result as string | null | undefined) ?? RESET_LINK_SENT;
            }

            // $user->sendPasswordResetNotification($token)
            const { notify } = await import('@/server/notifications');
            const { ResetPassword } = await import('@/server/notifications/auth');
            await notify(user, new ResetPassword(token));

            await Event.dispatch(new PasswordResetLinkSent(user));

            return RESET_LINK_SENT;
        });
    }

    /** Resets the password when the token is good; the callback stores the new password. */
    async reset(credentials: Credentials, callback: (user: CanResetPassword, password: unknown) => unknown): Promise<string> {
        return timebox(this.timeboxDuration, async (box) => {
            const user = await this.validateReset(credentials);

            if (typeof user === 'string') return user;

            const password = credentials.password;

            await callback(user, password);

            await this.tokens.delete(user);

            box.returnEarly();

            return PASSWORD_RESET;
        });
    }

    protected async validateReset(credentials: Credentials): Promise<CanResetPassword | string> {
        const user = await this.getUser(credentials);
        if (user === null) return INVALID_USER;

        if (!(await this.tokens.exists(user, String(credentials.token ?? '')))) return INVALID_TOKEN;

        return user;
    }

    async getUser(credentials: Credentials): Promise<CanResetPassword | null> {
        const { token: _token, ...rest } = credentials;
        const user = await this.users.retrieveByCredentials(rest);

        if (user && typeof (user as unknown as Partial<CanResetPassword>).getEmailForPasswordReset !== 'function') {
            throw new Error('User must implement CanResetPassword interface.');
        }

        return (user as unknown as CanResetPassword | null) ?? null;
    }

    createToken(user: CanResetPassword): Promise<string> {
        return this.tokens.create(user);
    }

    deleteToken(user: CanResetPassword): Promise<void> {
        return this.tokens.delete(user);
    }

    tokenExists(user: CanResetPassword, token: string): Promise<boolean> {
        return this.tokens.exists(user, token);
    }

    getRepository(): DatabaseTokenRepository {
        return this.tokens;
    }
}
