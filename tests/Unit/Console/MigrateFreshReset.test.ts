/**
 * migrate:status, migrate:fresh and migrate:reset (console/framework.ts) on the test database,
 * and the commands the self-hosted entrypoint runs (optimize, config:clear, cache:clear,
 * storage:link). Each case leaves the schema as it found it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sql, type Kysely } from 'kysely';
import { expect, it } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { db } from '@/server/db';
import { Cache } from '@/server/laravel/cache';
import { setConfig } from '@/server/laravel/config';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const raw = () => db() as unknown as Kysely<any>;
const tables = async () => (await sql<{ name: string }>`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`.execute(raw())).rows.map((r) => r.name);
const columns = async (t: string) => (await sql`select name, type, "notnull", pk from pragma_table_info(${t}) order by name`.execute(raw())).rows;

it('migrate:status lists what ran, by batch', async () => {
    const { output } = await artisan('migrate:status').assertSuccessful();
    expect(output).toMatch(/2027_01_01_000000_create_tags \.+ \[1\] Ran/);
    expect(output).toMatch(/0001_01_01_000000_create_users_table \.+ \[1\] Ran/);
    expect(output).toMatch(/\(port\) \.+ Ran/);
});

it('migrate:reset leaves an empty migrations table; migrate builds the same schema again', async () => {
    const before = await tables();
    const users = await columns('users');
    setConfig({ 'app.env': 'production' });
    await artisan('migrate:reset').expectsOutputToContain('Run it again with --force').assertFailed();
    await artisan('migrate:reset', { '--force': true }).expectsOutputToContain('Rolling back migrations.').assertSuccessful();
    expect(await tables()).toEqual(['migrations']);
    expect(await raw().selectFrom('migrations').selectAll().execute()).toEqual([]);
    await artisan('migrate', { '--force': true }).assertSuccessful();
    expect(await tables()).toEqual(before);
    expect(await columns('users')).toEqual(users);
});

it('migrate:fresh drops every table and migrates again', async () => {
    const before = await tables();
    await raw().schema.createTable('stray_table').addColumn('id', 'integer').execute();
    await artisan('migrate:fresh').expectsOutputToContain('Dropping all tables').assertSuccessful();
    expect(await tables()).toEqual(before);
});

it('optimize and config:clear succeed (nothing is cached), cache:clear flushes the store', async () => {
    await artisan('optimize').expectsOutputToContain('Caching framework bootstrap').assertSuccessful();
    await artisan('config:clear').expectsOutputToContain('Configuration cache cleared successfully.').assertSuccessful();
    await Cache.put('k', 'v', 60);
    await artisan('optimize:clear').assertSuccessful();
    expect(await Cache.get('k')).toBeNull();
    await Cache.put('k', 'v', 60);
    await artisan('cache:clear').expectsOutputToContain('Application cache cleared successfully.').assertSuccessful();
    expect(await Cache.get('k')).toBeNull();
});

it('storage:link makes the configured links, once', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-link-'));
    const link = path.join(dir, 'public', 'storage');
    const target = path.join(dir, 'storage', 'app', 'public');
    fs.mkdirSync(target, { recursive: true });
    setConfig({ 'filesystems.links': { [link]: target } });
    try {
        await artisan('storage:link').expectsOutputToContain('link has been connected to').assertSuccessful();
        expect(fs.realpathSync(link)).toBe(fs.realpathSync(target));
        await artisan('storage:link').expectsOutputToContain('link already exists.').assertSuccessful();
        await artisan('storage:link', { '--force': true, '--relative': true }).assertSuccessful();
        expect(fs.readlinkSync(link)).toBe(path.join('..', 'storage', 'app', 'public'));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
