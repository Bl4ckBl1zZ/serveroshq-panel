/**
 * App\Support\Tags\Tags (app/Support/Tags/Tags.php): a workspace's tags on its machines
 * and projects. A name like "team:infra" is scoped: something has one tag per scope.
 *
 *   const tag = await Tags.create(workspace, 'EU');
 *   const add = await Tags.resolve(workspace, ['EU', 12], true, 'add');
 *   await Tags.change(workspace, 'machine', [machine.id], null, add);   // how many changed
 *   await Tags.merge(old, into);  await Tags.delete(tag);
 */
import { sql } from 'kysely';
import { driver, transaction } from '@/server/db';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { DaemonEnrolment } from '@/server/models/DaemonEnrolment';
import { Machine } from '@/server/models/Machine';
import { MachinePolicy } from '@/server/models/MachinePolicy';
import { Project } from '@/server/models/Project';
import { Tag } from '@/server/models/Tag';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import type { Model } from '@/server/orm/Model';
import { rawDb } from '@/server/orm/db';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';

export type TagPageProps = ReturnType<Tag['toPageProps']>;
export type TagType = 'machine' | 'project';

const COLORS = ['gray', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink'] as const;

const CRC_TABLE = (() => {
    const table: number[] = [];
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table.push(c >>> 0);
    }
    return table;
})();

/** PHP crc32() of the UTF-8 bytes (unsigned). */
function crc32(text: string): number {
    let crc = 0xffffffff;
    for (const byte of Buffer.from(text, 'utf8')) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

const len = (text: string) => Array.from(text).length;
const lower = (text: string | null) => (text ?? '').toLowerCase();

/** A reference is an id when it is an integer or all digits (ctype_digit). */
function digits(reference: unknown): reference is string {
    return typeof reference === 'string' && /^\d+$/.test(reference);
}

function fail(key: string, message: string): never {
    throw ValidationException.withMessages({ [key]: message });
}

function description(value: unknown): string | null {
    const text = typeof value === 'string' ? value.trim() : '';
    return text === '' ? null : Array.from(text).slice(0, Tags.MAX_DESCRIPTION).join('');
}

/** insertOrIgnore into taggables, per driver. */
async function insertTaggable(row: { tag_id: number; taggable_type: string; taggable_id: number }): Promise<void> {
    const q = rawDb().insertInto('taggables').values(row);
    await (driver() === 'pgsql' ? q.onConflict((oc) => oc.doNothing()) : driver() === 'sqlite' ? q.orIgnore() : q.ignore()).execute();
}

export const Tags = {
    COLORS: COLORS as readonly string[],
    TYPES: { machine: Machine, project: Project } as const,
    MAX_NAME: 100,
    MAX_DESCRIPTION: 200,
    MAX_PER_RESOURCE: 30,

    clean(name: string): string {
        return name.replace(/\s+/gu, ' ').trim();
    },

    key(name: string): string {
        return Tags.clean(name).toLowerCase();
    },

    /** "team" for "team:infra"; null when there's nothing on one side of the colon. */
    scopeOf(name: string): string | null {
        return Tag.scopeOf(name);
    },

    colorFor(name: string): string {
        return COLORS[crc32(Tags.key(name)) % COLORS.length];
    },

    validName(name: string, errorKey = 'name'): string {
        const clean = Tags.clean(name);
        if (clean === '') fail(errorKey, __('Give the tag a name.'));
        if (len(clean) > Tags.MAX_NAME) fail(errorKey, __('Tag names can be up to :max characters.', { max: Tags.MAX_NAME }));
        if (/[\p{Cc},]/u.test(clean)) fail(errorKey, __('Tag names can’t have commas or control characters.'));
        return clean;
    },

    async create(workspace: Workspace, name: string, color: string | null = null, desc: string | null = null, errorKey = 'name'): Promise<Tag> {
        const clean = Tags.validName(name, errorKey);
        if (await workspace.tags().where('key', Tags.key(clean)).exists()) {
            fail(errorKey, __('There’s already a tag called “:name”.', { name: clean }));
        }

        return workspace.tags().create({
            name: clean,
            key: Tags.key(clean),
            color: color !== null && COLORS.includes(color as (typeof COLORS)[number]) ? color : Tags.colorFor(clean),
            description: description(desc),
        });
    },

    async findOrCreate(workspace: Workspace, name: string, errorKey = 'tags'): Promise<Tag> {
        const clean = Tags.validName(name, errorKey);
        return (await workspace.tags().where('key', Tags.key(clean)).first()) ?? (await Tags.create(workspace, clean, null, null, errorKey));
    },

    /** A tag by its id or its name (any case). */
    async find(workspace: Workspace, reference: number | string): Promise<Tag | null> {
        if (typeof reference === 'number' || digits(reference)) {
            const byId = await workspace.tags().whereKey(Math.trunc(Number(reference))).first();
            if (byId !== null || typeof reference === 'number') return byId;
        }
        return workspace.tags().where('key', Tags.key(String(reference))).first();
    },

    /** Tags by id or name. Names that aren't tags yet are made when `create`, else they're an error. */
    async resolve(workspace: Workspace, references: Iterable<unknown>, create = false, errorKey = 'tags'): Promise<Tag[]> {
        const list = [...references];
        if (create) {
            // Checked before any new tag is made, so a refused change leaves none behind.
            const names: string[] = [];
            const keys = new Set<string>();
            for (const reference of list) {
                let name: string | null = null;
                if (reference instanceof Tag) name = reference.name;
                else if (typeof reference === 'number' || typeof reference === 'string') {
                    name = (await Tags.find(workspace, reference))?.name ?? (typeof reference === 'string' ? Tags.clean(reference) : null);
                }
                if (!name) continue;
                if (keys.has(Tags.key(name))) continue;
                keys.add(Tags.key(name));
                names.push(name);
            }
            Tags.oneEachScope(names, errorKey);
        }
        const tags = new Map<number, Tag>();
        for (const reference of list) {
            let tag: Tag | null = null;
            if (reference instanceof Tag) {
                tag = reference.workspace_id === workspace.id ? reference : null;
            } else if (typeof reference === 'number' || typeof reference === 'string') {
                tag = await Tags.find(workspace, reference);
                if (tag === null && create && typeof reference === 'string' && !digits(reference)) {
                    tag = await Tags.findOrCreate(workspace, reference, errorKey);
                }
            }
            if (tag === null) {
                const shown = typeof reference === 'string' || typeof reference === 'number' ? String(reference) : typeof reference === 'boolean' ? (reference ? '1' : '') : '?';
                fail(errorKey, __('There’s no tag “:name” here.', { name: shown }));
            }
            tags.set(tag.id, tag); // Collection::put keeps a key's first place
        }
        return [...tags.values()];
    },

    /**
     * Changes the tags on some machines or projects. `set` replaces what each has; `add` and
     * `remove` change it a few at a time. A tag added in a scope ("team:…") takes the place of
     * the one in that scope already. Returns how many of them changed.
     */
    async change(
        workspace: Workspace,
        type: TagType,
        ids: Iterable<number | string>,
        set: Tag[] | null = null,
        add: Tag[] | null = null,
        remove: Tag[] | null = null,
        errorKey = 'tags',
    ): Promise<number> {
        const unique = [...new Set([...ids].map((id) => Math.trunc(Number(id))))];
        const adding = add ?? [];
        const removing = remove ?? [];
        if (set !== null) Tags.oneEachScope(set, errorKey);
        Tags.oneEachScope(adding, errorKey);

        const apply = () =>
            transaction(async () => {
                let changed = 0;
                for (const model of await Tags.models(workspace, type, unique)) {
                    const before = (await model.related<Tag[]>('tags')) ?? [];
                    let after = new Map<number, Tag>((set ?? before).map((tag) => [tag.id, tag]));
                    for (const tag of removing) after.delete(tag.id);
                    for (const tag of adding) {
                        const scope = tag.scope();
                        if (scope !== null) {
                            after = new Map([...after].filter(([, other]) => !(other.id !== tag.id && other.scope() !== null && lower(other.scope()) === lower(scope))));
                        }
                        after.set(tag.id, tag);
                    }
                    if (after.size > Tags.MAX_PER_RESOURCE) {
                        fail(errorKey, __('Something can have up to :max tags.', { max: Tags.MAX_PER_RESOURCE }));
                    }
                    const wanted = [...after.keys()].map(Number).sort((a, b) => a - b);
                    const had = before.map((tag) => Number(tag.id)).sort((a, b) => a - b);
                    if (wanted.join(',') !== had.join(',')) {
                        await (model as Machine).tags().sync(wanted);
                        model.unsetRelation('tags');
                        changed++;
                    }
                }
                return changed;
            });

        return type === 'machine' ? MachinePolicies.whileChanging(workspace, unique, apply) : apply();
    },

    /** Returns what changed: name, color, description. */
    async update(tag: Tag, changes: { name?: unknown; color?: unknown; description?: unknown }): Promise<string[]> {
        const fields: string[] = [];
        if ('name' in changes) {
            const name = Tags.validName(String(changes.name ?? ''));
            const clash = await Tag.query().where('workspace_id', tag.workspace_id).where('key', Tags.key(name)).whereKeyNot(tag.id).exists();
            if (clash) fail('name', __('There’s already a tag called “:name”. Merge them instead.', { name }));
            await Tags.scopeFree(tag, Tags.scopeOf(name), [tag.id], 'name');
            tag.forceFill({ name, key: Tags.key(name) });
        }
        if ('color' in changes && COLORS.includes(changes.color as (typeof COLORS)[number])) {
            tag.forceFill({ color: changes.color });
        }
        if ('description' in changes) {
            tag.forceFill({ description: description(changes.description) });
        }
        for (const field of ['name', 'color', 'description']) {
            if (tag.isDirty(field)) fields.push(field);
        }
        await tag.save();

        return fields;
    },

    /** Puts everything tagged `from` under `into`, then deletes `from`. */
    async merge(from: Tag, into: Tag): Promise<void> {
        if (from.id === into.id || from.workspace_id !== into.workspace_id) {
            fail('into', __('Pick another tag in this workspace.'));
        }
        const workspace = (await from.related<Workspace>('workspace'))!;
        // Repointed rules change the policy of machines that only had `into`, too.
        const rows = await rawDb().selectFrom('taggables').select('taggable_id').where('tag_id', 'in', [from.id, into.id]).where('taggable_type', '=', 'machine').execute();
        const machines = [...new Set(rows.map((row) => Number(row.taggable_id)))];

        await MachinePolicies.whileChanging(workspace, machines, () =>
            transaction(async () => {
                // Like adding a scoped tag: `into` takes the place of the one in its scope.
                const intoScope = into.scope();
                const sameScope =
                    intoScope === null
                        ? []
                        : (await Tag.query().where('workspace_id', into.workspace_id).whereKeyNot([from.id, into.id]).get())
                              .filter((tag) => tag.scope() !== null && lower(tag.scope()) === lower(intoScope))
                              .map((tag) => tag.id);
                const tagged = await rawDb().selectFrom('taggables').selectAll().where('tag_id', '=', from.id).execute();
                for (const row of tagged) {
                    if (sameScope.length > 0) {
                        await rawDb()
                            .deleteFrom('taggables')
                            .where('tag_id', 'in', sameScope)
                            .where('taggable_type', '=', row.taggable_type)
                            .where('taggable_id', '=', row.taggable_id)
                            .execute();
                    }
                    await insertTaggable({ tag_id: into.id, taggable_type: String(row.taggable_type), taggable_id: Number(row.taggable_id) });
                }
                await Tags.repoint(from, into);
                await from.delete();
            }),
        );
    },

    async delete(tag: Tag): Promise<void> {
        const workspace = (await tag.related<Workspace>('workspace'))!;
        const machines = (await tag.machines().pluck<number>('machines.id')).map(Number);

        await MachinePolicies.whileChanging(workspace, machines, () =>
            transaction(async () => {
                await Tags.repoint(tag, null);
                await tag.delete();
            }),
        );
    },

    /** How many machines and projects carry each of the workspace's tags. */
    async usage(workspace: Workspace): Promise<Record<number, { machines: number; projects: number }>> {
        const counts: Record<number, { machines: number; projects: number }> = {};
        const rows = await rawDb()
            .selectFrom('taggables')
            .innerJoin('tags', 'tags.id', 'taggables.tag_id')
            .where('tags.workspace_id', '=', workspace.id)
            .groupBy(['taggables.tag_id', 'taggables.taggable_type'])
            .select([sql<number>`taggables.tag_id`.as('tag'), sql<string>`taggables.taggable_type`.as('type'), sql<number>`count(*)`.as('total')])
            .execute();
        for (const row of rows) {
            const id = Number(row.tag);
            counts[id] ??= { machines: 0, projects: 0 };
            counts[id][row.type === 'machine' ? 'machines' : 'projects'] = Number(row.total);
        }
        return counts;
    },

    /** Tags::forPage(): the workspace's tags, by key. */
    async forPage(workspace: Workspace): Promise<TagPageProps[]> {
        return (await workspace.tags().get()).map((tag) => tag.toPageProps());
    },

    /** Tags::of(): the tags on a model, for a page (loads them when they aren't, like getRelationValue). */
    async of(model: Model): Promise<TagPageProps[]> {
        const tags = (await model.related<Tag[] | null>('tags')) ?? [];
        return tags.map((tag) => tag.toPageProps());
    },

    async models(workspace: Workspace, type: TagType, ids: number[]): Promise<(Machine | Project)[]> {
        const query = type === 'machine' ? workspace.machines() : workspace.projects();
        return (await query.whereIn('id', ids).with('tags').lockForUpdate().get()) as (Machine | Project)[];
    },

    oneEachScope(tags: Iterable<Tag | string>, errorKey: string): void {
        const seen = new Map<string, string>();
        for (const tag of tags) {
            const name = tag instanceof Tag ? tag.name : tag;
            const found = Tags.scopeOf(name);
            if (found === null) continue;
            const scope = found.toLowerCase();
            const first = seen.get(scope);
            if (first !== undefined) {
                fail(errorKey, __('“:first” and “:second” are both :scope tags. Something can have one of them.', { first, second: name, scope }));
            }
            seen.set(scope, name);
        }
    },

    /** Refuses a rename into `scope` when something with `tag` also has another tag in that scope. */
    async scopeFree(tag: Tag, scope: string | null, ignore: number[], errorKey: string): Promise<void> {
        if (scope === null || lower(tag.scope()) === scope.toLowerCase()) return;
        const siblings = (await Tag.query().where('workspace_id', tag.workspace_id).whereKeyNot(ignore).get()).filter(
            (other) => other.scope() !== null && lower(other.scope()) === scope.toLowerCase(),
        );
        if (siblings.length === 0) return;
        const mine = await rawDb().selectFrom('taggables').select(['taggable_type', 'taggable_id']).where('tag_id', '=', tag.id).execute();
        for (const row of mine) {
            const clash = await rawDb()
                .selectFrom('taggables')
                .select('tag_id')
                .where(
                    'tag_id',
                    'in',
                    siblings.map((s) => s.id),
                )
                .where('taggable_type', '=', row.taggable_type)
                .where('taggable_id', '=', row.taggable_id)
                .executeTakeFirst();
            if (clash !== undefined) {
                const other = siblings.find((s) => s.id === Number(clash.tag_id))?.name ?? '';
                fail(errorKey, __('Something with this tag already has :other, and can have one :scope tag. Merge them instead.', { other, scope }));
            }
        }
    },

    /** Policy rules, status pages and join commands that point at `from` now point at `into`, or at nothing. */
    async repoint(from: Tag, into: Tag | null): Promise<void> {
        const workspaceId = from.workspace_id;

        for (const policy of await MachinePolicy.query().where('workspace_id', workspaceId).whereNotNull('applies_to').get()) {
            const rules = (policy.applies_to ?? []) as { field: string; value: string }[];
            const next: { field: string; value: string }[] = [];
            for (let rule of rules) {
                if (rule.field === 'tag' && Math.trunc(Number(rule.value)) === from.id) {
                    if (into === null) continue;
                    rule = { field: 'tag', value: String(into.id) };
                }
                if (!next.some((r) => r.field === rule.field && r.value === rule.value && Object.keys(r).length === Object.keys(rule).length)) next.push(rule);
            }
            if (JSON.stringify(next) !== JSON.stringify(rules)) {
                await policy.forceFill({ applies_to: next.length === 0 ? null : next }).save();
            }
        }

        const swap = (ids: number[]) => [...new Set(ids.map((id) => (id === from.id ? (into?.id ?? null) : id)).filter((id): id is number => Boolean(id)))];

        for (const page of await WorkspaceStatusPage.query().where('workspace_id', workspaceId).whereNotNull('tags').get()) {
            const ids = (page.tags ?? []) as number[];
            if (!ids.includes(from.id)) continue;
            const next = swap(ids);
            await page.forceFill({ tags: next.length === 0 ? null : next }).save();
        }

        for (const enrolment of await DaemonEnrolment.query().where('workspace_id', workspaceId).whereNull('used_at').whereNotNull('metadata').get()) {
            const metadata = { ...((enrolment.metadata ?? {}) as Record<string, unknown>) };
            const ids = (metadata.tags ?? []) as number[];
            if (!ids.includes(from.id)) continue;
            metadata.tags = swap(ids);
            await enrolment.forceFill({ metadata }).save();
        }
    },
};
