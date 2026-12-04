/**
 * Illuminate\Auth\EloquentUserProvider for config auth.providers.users
 * (App\Models\User). The model class is resolved by its PHP class name from the
 * ORM registry (the models port registers it), so this layer has no static
 * dependency on the models.
 *
 *   const user = await userProvider().retrieveByCredentials({ email });
 *   await userProvider().validateCredentials(user, { password });
 */
import crypto from 'node:crypto';
import type { Kysely } from 'kysely';
import { db as appDb } from '@/server/db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => appDb() as unknown as Kysely<Record<string, any>>;
import { config } from '@/server/laravel/config';
import { Hash } from '@/server/laravel/hash';
import { resolveMorph, type Model, type ModelClass } from '@/server/orm/Model';

/** What the guard needs from a user model (App\Models\User). */
export type Authenticatable = Model;

export const USER_CLASS = 'App\\Models\\User';

export function userModel(): ModelClass {
    const cls = resolveMorph(config<string>('auth.providers.users.model', USER_CLASS) ?? USER_CLASS) ?? resolveMorph(USER_CLASS);
    if (!cls) throw new Error(`No model registered for ${USER_CLASS}; import '@/server/models' before using auth.`);
    return cls;
}

/** hash_equals. */
export function hashEquals(known: string, user: string): boolean {
    const a = Buffer.from(known);
    const b = Buffer.from(user);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export class EloquentUserProvider {
    async retrieveById(id: unknown): Promise<Authenticatable | null> {
        if (id === null || id === undefined || id === '') return null;
        return userModel().query().whereKey(id).first();
    }

    async retrieveByToken(id: unknown, token: string): Promise<Authenticatable | null> {
        const user = await this.retrieveById(id);
        if (!user) return null;
        const remember = user.getAttribute('remember_token');
        return typeof remember === 'string' && remember !== '' && hashEquals(remember, token) ? user : null;
    }

    async updateRememberToken(user: Authenticatable, token: string): Promise<void> {
        // Eloquent saves with timestamps off: updated_at is left alone.
        const cls = user.constructor as ModelClass;
        await db()
            .updateTable(cls.table)
            .set({ remember_token: token })
            .where(cls.primaryKey, '=', user.getKey() as number)
            .execute();
        user.setRawAttributes({ ...user.getAttributes(), remember_token: token });
        user.syncOriginal();
    }

    /** Every non-password credential becomes a where (arrays a whereIn). */
    async retrieveByCredentials(credentials: Record<string, unknown>): Promise<Authenticatable | null> {
        const entries = Object.entries(credentials).filter(([k]) => !k.includes('password'));
        if (!entries.length) return null;
        let query = userModel().query();
        for (const [k, v] of entries) {
            if (Array.isArray(v)) query = query.whereIn(k, v);
            else if (typeof v === 'function') (v as (q: typeof query) => void)(query);
            else query = query.where(k, v);
        }
        return query.first();
    }

    async validateCredentials(user: Authenticatable, credentials: Record<string, unknown>): Promise<boolean> {
        const plain = credentials.password;
        if (typeof plain !== 'string') return false;
        const hash = user.getAttribute('password');
        if (typeof hash !== 'string' || hash === '') return false;
        return Hash.check(plain, hash);
    }

    /** Rehash with the current cost when it changed (hashing.rehash_on_login). */
    async rehashPasswordIfRequired(user: Authenticatable, credentials: Record<string, unknown>, force = false): Promise<void> {
        const hash = user.getAttribute('password');
        const plain = credentials.password;
        if (typeof plain !== 'string' || typeof hash !== 'string') return;
        if (!force && !Hash.needsRehash(hash)) return;
        user.forceFill({ password: await Hash.make(plain) });
        await user.save();
    }
}

let provider: EloquentUserProvider | null = null;

export function userProvider(): EloquentUserProvider {
    return (provider ??= new EloquentUserProvider());
}
