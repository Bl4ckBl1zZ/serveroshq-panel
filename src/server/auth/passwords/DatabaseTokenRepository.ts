/**
 * Illuminate\Auth\Passwords\DatabaseTokenRepository: password reset tokens in the
 * `password_reset_tokens` table, one row per email. The plain token is
 * hash_hmac('sha256', Str::random(40), <APP_KEY decoded>) and the row keeps its bcrypt
 * hash, so tokens PHP issued still work here and the other way round.
 */
import type { Authenticatable } from '@/server/auth/UserProvider';
import { db } from '@/server/db';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Hash } from '@/server/laravel/hash';
import { hashHmac } from '@/server/laravel/hmac';
import { Str } from '@/server/laravel/str';

/** Illuminate\Contracts\Auth\CanResetPassword. */
export interface CanResetPassword extends Authenticatable {
    getEmailForPasswordReset(): string;
}

interface TokenRow {
    email: string;
    token: string;
    created_at: unknown;
}

export class DatabaseTokenRepository {
    static phpClass = 'Illuminate\\Auth\\Passwords\\DatabaseTokenRepository';

    constructor(
        protected readonly table: string,
        protected readonly hashKey: string | Buffer,
        /** Seconds a token lasts. */
        protected readonly expires = 3600,
        /** Seconds before another token can be made. */
        protected readonly throttle = 60,
    ) {}

    /** Deletes the user's old token, stores a new one and returns it in plain. */
    async create(user: CanResetPassword): Promise<string> {
        const email = user.getEmailForPasswordReset();

        await this.deleteExisting(user);

        const token = this.createNewToken();

        await this.query().insertInto(this.table).values(await this.getPayload(email, token)).execute();

        return token;
    }

    protected async deleteExisting(user: CanResetPassword): Promise<void> {
        await this.query().deleteFrom(this.table).where('email', '=', user.getEmailForPasswordReset()).execute();
    }

    protected async getPayload(email: string, token: string): Promise<Record<string, unknown>> {
        return { email, token: await Hash.make(token), created_at: now() };
    }

    async exists(user: CanResetPassword, token: string): Promise<boolean> {
        const record = await this.record(user);

        return record !== null && !this.tokenExpired(record.created_at) && (await Hash.check(String(token), record.token));
    }

    protected tokenExpired(createdAt: unknown): boolean {
        return Carbon.parse(createdAt as string).addSeconds(this.expires).isPast();
    }

    async recentlyCreatedToken(user: CanResetPassword): Promise<boolean> {
        const record = await this.record(user);

        return record !== null && this.tokenRecentlyCreated(record.created_at);
    }

    protected tokenRecentlyCreated(createdAt: unknown): boolean {
        if (this.throttle <= 0) return false;

        return Carbon.parse(createdAt as string).addSeconds(this.throttle).isFuture();
    }

    async delete(user: CanResetPassword): Promise<void> {
        await this.deleteExisting(user);
    }

    async deleteExpired(): Promise<void> {
        const expiredAt = now().subSeconds(this.expires);

        await this.query().deleteFrom(this.table).where('created_at', '<', expiredAt).execute();
    }

    createNewToken(): string {
        return hashHmac('sha256', Str.random(40), this.hashKey);
    }

    protected async record(user: CanResetPassword): Promise<TokenRow | null> {
        const row = await this.query().selectFrom(this.table).selectAll().where('email', '=', user.getEmailForPasswordReset()).executeTakeFirst();
        return (row as TokenRow | undefined) ?? null;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    protected query(): any {
        return db();
    }
}
