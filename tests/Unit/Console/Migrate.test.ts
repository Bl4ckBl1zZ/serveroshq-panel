/**
 * migrate and migrate:rollback over Laravel's `migrations` table (console/framework.ts,
 * db/laravelMigrations): a ported migration rolls back and runs again to the same schema,
 * as a new batch; one without a ported down() is refused before anything changes.
 * The data side of 2027_01_01_000000_create_tags is tests/Feature/Tags.test.ts.
 */
import { expect, it } from 'vitest';
import { sql, type Kysely } from 'kysely';
import { db } from '@/server/db';
import { artisan } from '@/server/console/kernel';
import { setConfig } from '@/server/laravel/config';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const raw = () => db() as unknown as Kysely<any>;

/** Every table's columns, foreign keys and indexes. */
async function schema(): Promise<Record<string, unknown>> {
    const k = raw();
    const tables = (await sql<{ name: string }>`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`.execute(k)).rows.map((r) => r.name);
    const out: Record<string, unknown> = {};
    for (const t of tables) {
        out[t] = {
            columns: (await sql`select name, type, "notnull", dflt_value, pk from pragma_table_info(${t}) order by name`.execute(k)).rows,
            foreign: (await sql`select "table", "from", "to", on_delete from pragma_foreign_key_list(${t}) order by "from"`.execute(k)).rows,
            indexes: (await sql`select name, "unique" from pragma_index_list(${t}) order by name`.execute(k)).rows,
        };
    }
    return out;
}

const tagsRows = () => raw().selectFrom('migrations').where('migration', '=', '2027_01_01_000000_create_tags').select('batch').execute();

it('rolls the tags migration back and runs it again to the same schema, as a new batch', async () => {
    const before = await schema();
    const count = (await raw().selectFrom('migrations').select('id').execute()).length;

    await artisan('migrate:rollback', { '--step': 1 }).expectsOutputToContain('Rolling back migrations.').expectsOutputToContain('2027_01_01_000000_create_tags').assertSuccessful();
    const rolledBack = await schema();
    expect(Object.keys(rolledBack)).toContain('machine_groups');
    expect(Object.keys(rolledBack)).not.toContain('tags');
    expect(await tagsRows()).toEqual([]);

    const { output } = await artisan('migrate').assertSuccessful();
    expect(output).toMatch(/2027_01_01_000000_create_tags \.+ DONE/);
    expect(await schema()).toEqual(before);
    expect(await tagsRows()).toEqual([{ batch: 2 }]);
    expect((await raw().selectFrom('migrations').select('id').execute()).length).toBe(count);
    expect(Number((await sql<{ foreign_keys: number }>`pragma foreign_keys`.execute(raw())).rows[0].foreign_keys)).toBe(1);

    await artisan('migrate').expectsOutputToContain('Nothing to migrate.').assertSuccessful();
    // Without --step, the last batch: the tags migration alone now.
    await artisan('migrate:rollback').assertSuccessful();
    expect(Object.keys(await schema())).not.toContain('tags');
});

it('refuses to roll back a migration that is not ported, and changes nothing', async () => {
    const before = await schema();
    await artisan('migrate:rollback', { '--step': 2 }).expectsOutputToContain("is not ported, so it can't be rolled back").assertFailed();
    // Without --step: all of batch 1, which holds every Laravel migration.
    await artisan('migrate:rollback').assertFailed();
    expect(await schema()).toEqual(before);
    expect(await tagsRows()).toEqual([{ batch: 1 }]);
});

it('asks for --force in production', async () => {
    setConfig({ 'app.env': 'production' });
    await artisan('migrate:rollback', { '--step': 1 }).expectsOutputToContain('--force').assertFailed();
    await artisan('migrate').expectsOutputToContain('--force').assertFailed();
    expect(await tagsRows()).toEqual([{ batch: 1 }]);
    await artisan('migrate:rollback', { '--step': 1, '--force': true }).assertSuccessful();
    await artisan('migrate', { '--force': true }).assertSuccessful();
});
