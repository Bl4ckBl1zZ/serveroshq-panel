/**
 * database/migrations/2027_01_09_000000_widen_legacy_tag_names.php: room for a whole legacy
 * label (a 40-character key, a colon and a 100-character value) in tags.name and tags.key.
 */
import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { compileColumn, wrap } from './blueprint';
import { dialectOf } from './dialect';

export const widenLegacyTagNames: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        // SQLite does not enforce varchar lengths. Rebuilding this table would cascade-delete its attachments.
        const dialect = dialectOf(db);
        if (dialect === 'sqlite') return;

        for (const name of ['name', 'key']) {
            const change = dialect === 'pgsql' ? `alter column ${wrap(name, dialect)} type varchar(141)` : `modify ${compileColumn({ name, type: 'string', length: 141 }, dialect)}`;
            await sql.raw(`alter table ${wrap('tags', dialect)} ${change}`).execute(db);
        }
    },

    async down(): Promise<void> {
        // Keep enough room for full legacy values when rolling back this schema change.
    },
};
