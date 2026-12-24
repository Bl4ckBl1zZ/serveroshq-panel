/**
 * database/migrations/2027_01_01_000000_create_tags.php, with its down().
 *
 * Tags replace machine groups and machine labels. A group becomes a tag with the same name,
 * a label becomes a scoped tag "key:value", a group's policy becomes a "tag" rule on that
 * policy, and status pages and pending join commands point at the new tags.
 *
 * The baseline already has the schema after this migration, so it only runs after
 * `migrate:rollback` took it back (laravelMigrations/index.ts, console `migrate` / `migrate:rollback`).
 */
import { crc32 } from 'node:zlib';
import type { Kysely } from 'kysely';
import { now } from '@/server/laravel/clock';
import { phpJsonEncode } from '@/server/httpClient/php';
import { baselineTables } from '../migrations/baseline.tables';
import type { TableSpec } from '../migrations/blueprint';
import { dialectOf } from '../migrations/dialect';
import { addColumns, createTable, dropColumns, dropConstrainedForeignId, dropTableIfExists, withoutForeignKeys } from '../migrations/alter';
import type { LaravelMigration } from './index';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;
type Row = Record<string, unknown>;

const COLORS = ['gray', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink'];
// A legacy label allows a 40-character key, a colon, and a 100-character value.
const MAX_NAME = 141;

function table(name: string): TableSpec {
    const spec = baselineTables.find((t) => t.name === name);
    if (!spec) throw new Error(`The baseline has no ${name} table.`);
    return spec;
}

const MACHINE_GROUPS: TableSpec = {
    name: 'machine_groups',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'workspace_id', type: 'bigInteger', unsigned: true },
        { name: 'name', type: 'string', length: 60 },
        { name: 'machine_policy_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [],
    foreign: [
        { name: 'machine_groups_workspace_id_foreign', columns: ['workspace_id'], on: 'workspaces', references: ['id'], onDelete: 'cascade' },
        { name: 'machine_groups_machine_policy_id_foreign', columns: ['machine_policy_id'], on: 'machine_policies', references: ['id'], onDelete: 'set null' },
    ],
};

/** PHP json_decode($json, true): null for null, empty or invalid JSON. */
function decode(json: unknown): unknown {
    if (json === null || json === undefined || json === '') return null;
    try {
        return JSON.parse(String(json));
    } catch {
        return null;
    }
}

/** PHP truthiness of a decoded value (`?: []`): null, [], {} (an empty array), '', 0, '0' and false are falsy. */
function phpTruthy(value: unknown): boolean {
    if (value === null || value === undefined || value === false || value === 0 || value === '' || value === '0') return false;
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === 'object') return Object.keys(value).length > 0;
    return true;
}

/** `json_decode(...) ?: []` as entries (a JSON list keeps its indexes as keys, like a PHP array). */
function entries(json: unknown): [string, unknown][] {
    const value = decode(json);
    if (!phpTruthy(value) || typeof value !== 'object' || value === null) return [];
    return Array.isArray(value) ? value.map((v, i) => [String(i), v]) : Object.entries(value);
}

function isAssoc(value: unknown): value is Row {
    return typeof value === 'object' && value !== null;
}

/** PHP trim()'s default characters. */
function phpTrim(text: string): string {
    return text.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}

function mbSubstr(text: string, length: number): string {
    return Array.from(text).slice(0, length).join('');
}

/** array_pad(explode(':', $name, 2), 2, ''). */
function splitPair(name: string): [string, string] {
    const at = name.indexOf(':');
    return at === -1 ? [name, ''] : [name.slice(0, at), name.slice(at + 1)];
}

/** array_values(array_unique($ids)) for ints: the first of each stays. */
function unique(ids: number[]): number[] {
    return [...new Set(ids)];
}

function timestamp(): string {
    return now().toDateTimeString();
}

async function insertGetId(db: AnyDb, into: string, values: Row): Promise<number> {
    if (dialectOf(db) === 'mysql') {
        const result = await db.insertInto(into).values(values).executeTakeFirstOrThrow();
        return Number(result.insertId);
    }
    const row = (await db.insertInto(into).values(values).returning('id').executeTakeFirstOrThrow()) as Row;
    return Number(row.id);
}

class CreateTags {
    /** tag ids by "workspace|key" */
    private readonly tags = new Map<string, number>();

    constructor(private readonly db: AnyDb) {}

    async up(): Promise<void> {
        const db = this.db;
        // The baseline's columns are 100 long; 2027_01_16_000000_widen_legacy_tag_names has run by now.
        const tags = table('tags');
        await createTable(db, { ...tags, columns: tags.columns.map((column) => (column.name === 'name' || column.name === 'key' ? { ...column, length: MAX_NAME } : column)) });
        await createTable(db, table('taggables'));
        await addColumns(db, 'machine_policies', [{ name: 'position', type: 'integer', unsigned: true, default: '0' }]);
        await addColumns(db, 'workspace_status_pages', [{ name: 'tags', type: 'json', nullable: true }]);

        await this.moveGroupsAndLabels();

        await withoutForeignKeys(db, async () => {
            await dropConstrainedForeignId(db, 'machines', 'machine_group_id', { ...table('machines'), columns: [...table('machines').columns, { name: 'labels', type: 'json', nullable: true }] });
            await dropColumns(db, 'machines', ['labels']);
            await dropConstrainedForeignId(db, 'daemon_enrolments', 'machine_group_id', table('daemon_enrolments'));
            await dropColumns(db, 'workspace_status_pages', ['machine_groups']);
            await dropTableIfExists(db, 'machine_groups');
        });
    }

    async down(): Promise<void> {
        const db = this.db;
        await createTable(db, MACHINE_GROUPS);
        await addColumns(
            db,
            'machines',
            [
                { name: 'machine_group_id', type: 'bigInteger', unsigned: true, nullable: true },
                { name: 'labels', type: 'json', nullable: true },
            ],
            [{ name: 'machines_machine_group_id_foreign', columns: ['machine_group_id'], on: 'machine_groups', references: ['id'], onDelete: 'set null' }],
        );
        await addColumns(
            db,
            'daemon_enrolments',
            [{ name: 'machine_group_id', type: 'bigInteger', unsigned: true, nullable: true }],
            [{ name: 'daemon_enrolments_machine_group_id_foreign', columns: ['machine_group_id'], on: 'machine_groups', references: ['id'], onDelete: 'set null' }],
        );
        await addColumns(db, 'workspace_status_pages', [{ name: 'machine_groups', type: 'json', nullable: true }]);

        // Scoped tags on machines go back to labels; the rest is not restored.
        const tagged = (await db
            .selectFrom('taggables')
            .innerJoin('tags', 'tags.id', 'taggables.tag_id')
            .where('taggable_type', '=', 'machine')
            .orderBy('taggables.taggable_id')
            .select(['taggables.taggable_id', 'tags.name'])
            .execute()) as Row[];
        for (const row of tagged) {
            const [key, value] = splitPair(String(row.name ?? ''));
            if (key === '' || value === '') continue;
            const current = await db.selectFrom('machines').where('id', '=', row.taggable_id).select('labels').executeTakeFirst();
            const labels = Object.fromEntries(entries(current?.labels));
            labels[mbSubstr(key, 40)] = value;
            await db.updateTable('machines').set({ labels: phpJsonEncode(labels) }).where('id', '=', row.taggable_id).execute();
        }

        // Policy rules and pending join commands can't keep tag ids that
        // won't exist after this: scoped tags go back to labels, the rest go.
        const names = new Map<number, string>();
        for (const tag of (await db.selectFrom('tags').select(['id', 'name']).execute()) as Row[]) names.set(Number(tag.id), String(tag.name));
        const label = (id: unknown): [string, string] | null => {
            const [key, value] = splitPair(names.get(Math.trunc(Number(id)) || 0) ?? '');
            return phpTrim(key) === '' || phpTrim(value) === '' ? null : [mbSubstr(phpTrim(key), 40), phpTrim(value)];
        };
        for (const policy of (await db.selectFrom('machine_policies').where('applies_to', 'is not', null).select(['id', 'applies_to']).execute()) as Row[]) {
            const rules = entries(policy.applies_to);
            const next: unknown[] = [];
            let changed = rules.some(([index], i) => index !== String(i));
            for (const [, original] of rules) {
                let rule = original;
                if (isAssoc(rule) && rule.field === 'tag') {
                    changed = true;
                    const pair = label(rule.value ?? null);
                    if (pair === null) continue;
                    rule = { field: `label:${pair[0]}`, value: pair[1] };
                }
                next.push(rule);
            }
            if (changed) {
                await db
                    .updateTable('machine_policies')
                    .set({ applies_to: next.length === 0 ? null : phpJsonEncode(next) })
                    .where('id', '=', policy.id)
                    .execute();
            }
        }
        for (const enrolment of (await db
            .selectFrom('daemon_enrolments')
            .where('used_at', 'is', null)
            .where('metadata', 'is not', null)
            .select(['id', 'metadata'])
            .execute()) as Row[]) {
            const metadata: Row = Object.fromEntries(entries(enrolment.metadata));
            if (!('tags' in metadata)) continue;
            const ids = metadata.tags;
            for (const [, id] of isAssoc(ids) ? Object.entries(ids) : []) {
                const pair = label(id);
                if (pair !== null) {
                    // $metadata['labels'][$key] = $value: a PHP array, so a list gets string keys too.
                    const labels: Row = isAssoc(metadata.labels) ? { ...metadata.labels } : {};
                    labels[pair[0]] = pair[1];
                    metadata.labels = labels;
                }
            }
            delete metadata.tags;
            await db
                .updateTable('daemon_enrolments')
                .set({ metadata: Object.keys(metadata).length === 0 ? null : phpJsonEncode(metadata) })
                .where('id', '=', enrolment.id)
                .execute();
        }

        await dropColumns(db, 'workspace_status_pages', ['tags']);
        await dropColumns(db, 'machine_policies', ['position']);
        await dropTableIfExists(db, 'taggables');
        await dropTableIfExists(db, 'tags');
    }

    private async moveGroupsAndLabels(): Promise<void> {
        const db = this.db;
        /** tag id by group id */
        const groupTags = new Map<number, number>();
        /** policies a group pointed at */
        const grouped = new Set<number>();
        /** the policy its groups' tag rules go on, by policy id: itself or a copy */
        const copies = new Map<number, number>();

        for (const group of (await db.selectFrom('machine_groups').selectAll().orderBy('id').execute()) as Row[]) {
            const tag = await this.tag(Number(group.workspace_id), String(group.name));
            groupTags.set(Number(group.id), tag);

            const machineIds = ((await db.selectFrom('machines').where('machine_group_id', '=', group.id).select('id').execute()) as Row[]).map((m) => Number(m.id));
            await this.attach(tag, machineIds);

            if (group.machine_policy_id !== null && group.machine_policy_id !== undefined) {
                const policy = (await db.selectFrom('machine_policies').where('id', '=', group.machine_policy_id).selectAll().executeTakeFirst()) as Row | undefined;
                if (policy !== undefined && !policy.is_default) {
                    const target = await this.groupPolicy(policy, copies);
                    const current = await db.selectFrom('machine_policies').where('id', '=', target).select('applies_to').executeTakeFirst();
                    const rules = entries(current?.applies_to).map(([, rule]) => rule);
                    rules.push({ field: 'tag', value: String(tag) });
                    await db.updateTable('machine_policies').set({ applies_to: phpJsonEncode(rules) }).where('id', '=', target).execute();
                    grouped.add(target);
                }
            }
        }

        for (const machine of (await db.selectFrom('machines').where('labels', 'is not', null).orderBy('id').select(['id', 'workspace_id', 'labels']).execute()) as Row[]) {
            const labels = decode(machine.labels);
            for (const [key, value] of isAssoc(labels) ? Object.entries(labels) : []) {
                if (typeof value !== 'string' || phpTrim(value) === '' || phpTrim(key) === '') continue;
                await this.attach(await this.tag(Number(machine.workspace_id), `${phpTrim(key)}:${phpTrim(value)}`), [Number(machine.id)]);
            }
        }

        for (const policy of (await db.selectFrom('machine_policies').where('applies_to', 'is not', null).orderBy('id').selectAll().execute()) as Row[]) {
            const rules = entries(policy.applies_to).map(([, rule]) => rule);
            let changed = false;
            for (const [i, rule] of rules.entries()) {
                const field = isAssoc(rule) ? String(rule.field ?? '') : '';
                if (field.startsWith('label:')) {
                    const value = isAssoc(rule) ? String(rule.value ?? '') : '';
                    rules[i] = { field: 'tag', value: String(await this.tag(Number(policy.workspace_id), `${field.slice(6)}:${phpTrim(value)}`)) };
                    changed = true;
                }
            }
            if (changed) await db.updateTable('machine_policies').set({ applies_to: phpJsonEncode(rules) }).where('id', '=', policy.id).execute();
        }

        // A group's policy used to win over policies matched by a rule, so
        // those policies go first.
        for (const { workspace_id: workspaceId } of (await db.selectFrom('machine_policies').select('workspace_id').distinct().execute()) as Row[]) {
            const ids = ((await db.selectFrom('machine_policies').where('workspace_id', '=', workspaceId).orderBy('id').select('id').execute()) as Row[]).map((p) => Number(p.id));
            const ordered = [...ids.filter((id) => grouped.has(id)), ...ids.filter((id) => !grouped.has(id))];
            for (const [position, id] of ordered.entries()) {
                await db.updateTable('machine_policies').set({ position: position + 1 }).where('id', '=', id).execute();
            }
        }

        for (const page of (await db.selectFrom('workspace_status_pages').where('machine_groups', 'is not', null).select(['id', 'machine_groups']).execute()) as Row[]) {
            const ids = unique(entries(page.machine_groups).map(([, id]) => groupTags.get(Math.trunc(Number(id)) || 0) ?? 0).filter((id) => id !== 0));
            await db
                .updateTable('workspace_status_pages')
                .set({ tags: ids.length === 0 ? null : phpJsonEncode(ids) })
                .where('id', '=', page.id)
                .execute();
        }

        for (const enrolment of (await db
            .selectFrom('daemon_enrolments')
            .where('used_at', 'is', null)
            .where((eb) => eb.or([eb('machine_group_id', 'is not', null), eb('metadata', 'is not', null)]))
            .selectAll()
            .execute()) as Row[]) {
            const metadata: Row = Object.fromEntries(entries(enrolment.metadata));
            const tags: number[] = [];
            const groupTag = enrolment.machine_group_id === null ? undefined : groupTags.get(Number(enrolment.machine_group_id));
            if (groupTag !== undefined) tags.push(groupTag);
            for (const [key, value] of isAssoc(metadata.labels) ? Object.entries(metadata.labels) : []) {
                if (typeof value === 'string' && phpTrim(value) !== '') {
                    tags.push(await this.tag(Number(enrolment.workspace_id), `${phpTrim(key)}:${phpTrim(value)}`));
                }
            }
            delete metadata.labels;
            if (tags.length > 0) metadata.tags = unique(tags);
            await db
                .updateTable('daemon_enrolments')
                .set({ metadata: Object.keys(metadata).length === 0 ? null : phpJsonEncode(metadata) })
                .where('id', '=', enrolment.id)
                .execute();
        }
    }

    /**
     * The policy a group's tag rule goes on. A group's policy goes first, so
     * one that also has rules of its own (provider, region, tier, labels)
     * gets a copy for its groups: its own rules keep their place, and no
     * machine changes policy.
     */
    private async groupPolicy(policy: Row, copies: Map<number, number>): Promise<number> {
        const db = this.db;
        // Decided once per policy, before any group's rule is on it.
        const id = Number(policy.id);
        const decided = copies.get(id);
        if (decided !== undefined) return decided;
        if (entries(policy.applies_to).length === 0) {
            copies.set(id, id);
            return id;
        }

        const base = `${mbSubstr(String(policy.name), 48)} (groups)`;
        let name = base;
        for (let n = 2; ; n++) {
            const taken = await db.selectFrom('machine_policies').where('workspace_id', '=', policy.workspace_id).where('name', '=', name).select('id').executeTakeFirst();
            if (taken === undefined) break;
            name = `${mbSubstr(base, 56)} ${n}`;
        }
        const row: Row = { ...policy };
        delete row.id;
        const copy = await insertGetId(db, 'machine_policies', { ...row, name, applies_to: null, created_at: timestamp(), updated_at: timestamp() });
        copies.set(id, copy);
        return copy;
    }

    private async tag(workspaceId: number, raw: string): Promise<number> {
        const name = mbSubstr(phpTrim(raw.replace(/\s+/gu, ' ')), MAX_NAME);
        const key = name.toLowerCase();
        const cached = this.tags.get(`${workspaceId}|${key}`);
        if (cached !== undefined) return cached;

        const found = await this.db.selectFrom('tags').where('workspace_id', '=', workspaceId).where('key', '=', key).select('id').executeTakeFirst();
        const id =
            found !== undefined
                ? Number(found.id)
                : await insertGetId(this.db, 'tags', {
                      workspace_id: workspaceId,
                      name,
                      key,
                      color: COLORS[crc32(key) % COLORS.length],
                      created_at: timestamp(),
                      updated_at: timestamp(),
                  });
        this.tags.set(`${workspaceId}|${key}`, id);
        return id;
    }

    private async attach(tag: number, machineIds: number[]): Promise<void> {
        const dialect = dialectOf(this.db);
        for (const id of machineIds) {
            const insert = this.db.insertInto('taggables').values({ tag_id: tag, taggable_type: 'machine', taggable_id: id });
            await (dialect === 'pgsql' ? insert.onConflict((oc) => oc.doNothing()) : dialect === 'sqlite' ? insert.orIgnore() : insert.ignore()).execute();
        }
    }
}

export const createTags: LaravelMigration = {
    up: (db) => new CreateTags(db).up(),
    down: (db) => new CreateTags(db).down(),
};
