import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { buildSchemaDatabase, openTestDatabase, schemaImage, type TestDatabase } from '@/server/db/testing';
import { run } from '@/server/db/cli';
import { migrations } from '@/server/db/migrations';

const opened: TestDatabase[] = [];
afterEach(() => {
    while (opened.length) opened.pop()!.handle.close();
});

function openCopy(image: Buffer): TestDatabase {
    const t = openTestDatabase(image);
    opened.push(t);
    return t;
}

describe('test database images', () => {
    it('serialises a migrated database and opens independent copies of it', async () => {
        const image = await buildSchemaDatabase();
        expect(image.subarray(0, 15).toString()).toBe('SQLite format 3');

        const a = openCopy(image);
        const b = openCopy(image);
        await a.kysely.insertInto('users').values({ name: 'Ada', email: 'ada@example.com', password: 'x' }).execute();

        expect(await a.kysely.selectFrom('users').select('email').execute()).toEqual([{ email: 'ada@example.com' }]);
        expect(await b.kysely.selectFrom('users').select('email').execute()).toEqual([]);
        const tables = await sql<{ n: number }>`select count(*) as n from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like 'kysely_%'`.execute(b.kysely);
        expect(tables.rows[0].n).toBe(115);
        const ran = await b.kysely.selectFrom('migrations').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow();
        expect(ran.n).toBeGreaterThan(100);
    });

    it('turns foreign keys on and normalises values like the app connection', async () => {
        const { kysely, handle } = openCopy(await schemaImage());
        expect(handle.pragma('foreign_keys', { simple: true })).toBe(1);

        await kysely
            .insertInto('users')
            .values({ name: 'Ada', email: 'ada@example.com', password: 'x', is_admin: true, email_verified_at: new Date(Date.UTC(2026, 0, 2, 3, 4, 5)) })
            .execute();
        const user = await kysely.selectFrom('users').select(['is_admin', 'email_verified_at']).executeTakeFirstOrThrow();
        expect(user).toEqual({ is_admin: 1, email_verified_at: '2026-01-02 03:04:05' });

        await expect(kysely.insertInto('passkeys').values({ user_id: 42, name: 'k', credential_id: 'c', credential: '{}' }).execute()).rejects.toThrow(/FOREIGN KEY/);
    });

    it('builds the image once per worker', async () => {
        expect(await schemaImage()).toBe(await schemaImage());
    });
});

describe('migrate command', () => {
    it('refuses migrate:fresh on a server database without --force', async () => {
        const saved = { ...process.env };
        Object.assign(process.env, { DB_CONNECTION: 'pgsql', DB_HOST: '127.0.0.1', DB_PORT: '1', DB_DATABASE: 'nothing', DB_USERNAME: 'u', DB_URL: '' });
        const lines: string[] = [];
        try {
            expect(await run(['migrate:fresh'], (l) => lines.push(l))).toBe(1);
        } finally {
            process.env = saved;
        }
        expect(lines.join('\n')).toContain('Run it again with --force');
    });

    it('runs migrate:fresh on a SQLite file without --force outside production', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-fresh-'));
        const saved = { ...process.env };
        Object.assign(process.env, { DB_CONNECTION: 'sqlite', DB_DATABASE: path.join(dir, 'db.sqlite'), APP_ENV: 'testing' });
        const lines: string[] = [];
        try {
            expect(await run(['migrate:fresh'], (l) => lines.push(l))).toBe(0);
            expect(await run(['migrate:fresh'], (l) => lines.push(l))).toBe(0);
            process.env.APP_ENV = 'production';
            expect(await run(['migrate:fresh'], (l) => lines.push(l))).toBe(1);
            expect(await run(['migrate'], (l) => lines.push(l))).toBe(0);
        } finally {
            process.env = saved;
            fs.rmSync(dir, { recursive: true, force: true });
        }
        // Two fresh runs, each migrating every migration (the baseline and the ones made after it).
        expect(lines.filter((l) => l.startsWith('Migrated'))).toHaveLength(2 * Object.keys(migrations).length);
        expect(lines).toContain('Nothing to migrate.');
    });
});
