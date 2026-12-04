/**
 * App\Rules\UniqueEmail: no other user has this email, compared trimmed and
 * case-insensitively (`lower(email) = ?`), optionally ignoring one user id.
 */
import { sql } from 'kysely';
import { db } from '@/server/db';
import type { FailFn, ValidationRule } from '@/server/laravel/validation/CustomRules';
import { lower, phpTrim } from '@/server/laravel/validation/support';

export class UniqueEmail implements ValidationRule {
    readonly ruleClass = 'App\\Rules\\UniqueEmail';

    constructor(private readonly ignoreUserId: number | null = null) {}

    async validate(_attribute: string, value: unknown, fail: FailFn): Promise<void> {
        if (typeof value !== 'string') return;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let query = (db() as any).selectFrom('users').select(sql`1`.as('hit')).where(sql`lower(email)`, '=', lower(phpTrim(value)));
        if (this.ignoreUserId !== null) query = query.where('id', '!=', this.ignoreUserId);
        const taken = await query.limit(1).executeTakeFirst();
        if (taken) fail('validation.unique').translate();
    }
}
