/**
 * RefreshDatabase for Vitest: the schema is built once (migrations on an
 * in-memory SQLite, serialised to a cache file keyed by the migrations'
 * content) and every test gets a fresh deserialised copy.
 *
 * Assertions: assertDatabaseHas/Missing/Count/Empty, assertModelExists/Missing.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect } from 'vitest';
import { sql } from 'kysely';
import { setDb, type Database } from '@/server/db';
import { rawDb as db } from '@/server/orm/db';
import type { Model } from '@/server/orm/Model';
import { normaliseWriteValue } from '@/server/orm/Builder';

let template: Buffer | null = null;
let current: { close(): void } | null = null;

function migrationsHash(): string {
    const dir = path.resolve(import.meta.dirname, '../../src/server/db/migrations');
    const h = crypto.createHash('sha1');
    if (fs.existsSync(dir)) {
        for (const f of fs.readdirSync(dir).sort()) h.update(f).update(fs.readFileSync(path.join(dir, f)));
    }
    return h.digest('hex').slice(0, 16);
}

async function loadTemplate(): Promise<Buffer> {
    if (template) return template;
    const cacheDir = path.join(os.tmpdir(), 'serveros-next-tests');
    const file = path.join(cacheDir, `schema-${migrationsHash()}.sqlite`);
    if (fs.existsSync(file)) {
        template = fs.readFileSync(file);
        return template;
    }
    const { buildSchemaDatabase } = await import('@/server/db/testing');
    template = await buildSchemaDatabase();
    fs.mkdirSync(cacheDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, template);
    fs.renameSync(tmp, file);
    return template;
}

/** A fresh, migrated in-memory database for the current test. */
export async function refreshDatabase(): Promise<Database> {
    const buffer = await loadTemplate();
    const { openTestDatabase } = await import('@/server/db/testing');
    current?.close();
    const { handle, kysely } = await openTestDatabase(buffer);
    current = handle as { close(): void };
    setDb(kysely, 'sqlite');
    return kysely;
}

type TableRef = string | (abstract new (...args: never[]) => Model) | { table: string };

function tableName(ref: TableRef): string {
    return typeof ref === 'string' ? ref : (ref as { table: string }).table;
}

async function countWhere(table: string, data: Record<string, unknown>): Promise<number> {
    let q = db().selectFrom(table).select(sql`count(*)`.as('n'));
    for (const [k, v] of Object.entries(data)) {
        const value = normaliseWriteValue(v instanceof Date ? v : v);
        q = value === null ? q.where(sql.ref(k), 'is', null) : q.where(sql.ref(k), '=', value as never);
    }
    const row = (await q.executeTakeFirst()) as { n: unknown } | undefined;
    return Number(row?.n ?? 0);
}

async function sampleRows(table: string): Promise<string> {
    const rows = await db().selectFrom(table).selectAll().limit(3).execute();
    return rows.length ? `Found similar results: ${JSON.stringify(rows, null, 2)}` : 'The table is empty.';
}

export async function assertDatabaseHas(table: TableRef, data: Record<string, unknown>): Promise<void> {
    const t = tableName(table);
    const n = await countWhere(t, data);
    expect(n > 0, `Failed asserting that a row in the table [${t}] matches the attributes ${JSON.stringify(data)}.\n\n${n === 0 ? await sampleRows(t) : ''}`).toBe(true);
}

export async function assertDatabaseMissing(table: TableRef, data: Record<string, unknown>): Promise<void> {
    const t = tableName(table);
    const n = await countWhere(t, data);
    expect(n, `Failed asserting that no row in the table [${t}] matches the attributes ${JSON.stringify(data)}.`).toBe(0);
}

export async function assertDatabaseCount(table: TableRef, count: number): Promise<void> {
    const t = tableName(table);
    expect(await countWhere(t, {}), `Failed asserting that table [${t}] matches expected entries count of ${count}.`).toBe(count);
}

export async function assertDatabaseEmpty(table: TableRef): Promise<void> {
    return assertDatabaseCount(table, 0);
}

export async function assertModelExists(model: Model): Promise<void> {
    await assertDatabaseHas(model.getTable(), { [model.getKeyName()]: model.getKey() });
}

export async function assertModelMissing(model: Model): Promise<void> {
    await assertDatabaseMissing(model.getTable(), { [model.getKeyName()]: model.getKey() });
}
