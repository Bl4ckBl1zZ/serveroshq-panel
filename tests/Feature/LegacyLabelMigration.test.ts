/** tests/Feature/LegacyLabelMigrationTest.php */
import type { Kysely } from 'kysely';
import { expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { db } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { Tag } from '@/server/models/Tag';
import type { User } from '@/server/models/User';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

test('the tags migration preserves distinct full legacy labels and their references', async () => {
    // Tables and columns the generated schema types don't have (they're rolled back).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raw = () => db() as unknown as Kysely<any>;
    const insertGetId = async (table: string, values: Record<string, unknown>) =>
        Number(((await raw().insertInto(table).values({ ...values, created_at: at, updated_at: at }).returning('id').executeTakeFirstOrThrow()) as { id: unknown }).id);
    const json = async (table: string, id: number, column: string) =>
        JSON.parse(String(((await raw().selectFrom(table).where('id', '=', id).select(column).executeTakeFirstOrThrow()) as Record<string, unknown>)[column])) as unknown;
    const at = now().toDateTimeString();

    // The tags migration is the last of the ported ones; the panel's own later ones aren't rolled back.
    await artisan('migrate:rollback', { '--step': 1 }).assertSuccessful();

    const workspace = await WorkspaceFactory.new().create();
    const key = 'k'.repeat(40);
    const values = ['v'.repeat(99) + 'a', 'v'.repeat(99) + 'b'];
    const machines: number[] = [];
    const policies: number[] = [];
    const enrolments: number[] = [];
    for (const [i, value] of values.entries()) {
        machines.push(
            await insertGetId('machines', {
                workspace_id: workspace.id,
                name: 'legacy-' + i,
                ip_address: '203.0.113.' + (i + 1),
                provider: 'Other',
                environment: 'production',
                labels: JSON.stringify({ [key]: value }),
            }),
        );
        policies.push(await insertGetId('machine_policies', { workspace_id: workspace.id, name: 'Legacy ' + i, is_default: 0, applies_to: JSON.stringify([{ field: 'label:' + key, value }]) }));
        enrolments.push(
            await insertGetId('daemon_enrolments', {
                workspace_id: workspace.id,
                token_hash: String(i).repeat(64),
                expires_at: now().addHours(1).toDateTimeString(),
                metadata: JSON.stringify({ labels: { [key]: value } }),
            }),
        );
    }

    await artisan('migrate').assertSuccessful();
    expect(await Tag.query().where('workspace_id', workspace.id).count()).toBe(2);
    for (const [i, value] of values.entries()) {
        const name = `${key}:${value}`;
        const tag = (await Tag.query().where('workspace_id', workspace.id).where('key', name).first()) as Tag | null;
        expect(tag?.name).toBe(name);
        const tagged = (await raw().selectFrom('taggables').where('taggable_type', '=', 'machine').where('taggable_id', '=', machines[i]).select('tag_id').execute()) as { tag_id: unknown }[];
        expect(tagged.map((row) => Number(row.tag_id))).toEqual([tag!.id]);
        expect(await json('machine_policies', policies[i], 'applies_to')).toEqual([{ field: 'tag', value: String(tag!.id) }]);
        expect(await json('daemon_enrolments', enrolments[i], 'metadata')).toEqual({ tags: [tag!.id] });
    }

    // Rollback must also retain each complete value, including its distinct suffix.
    await artisan('migrate:rollback', { '--step': 1 }).assertSuccessful();
    for (const [i, value] of values.entries()) {
        expect(await json('machines', machines[i], 'labels')).toEqual({ [key]: value });
        expect(await json('machine_policies', policies[i], 'applies_to')).toEqual([{ field: 'label:' + key, value }]);
        expect(await json('daemon_enrolments', enrolments[i], 'metadata')).toEqual({ labels: { [key]: value } });
    }
    await artisan('migrate').assertSuccessful();
});

test('a migrated long tag can keep its name while changing color and description', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = (await workspace.related<User>('owner'))!;
    const name = 'k'.repeat(40) + ':' + 'v'.repeat(100);
    const tag = (await Tag.query().forceCreate({ workspace_id: workspace.id, name, key: name, color: 'gray' })) as Tag;
    const patch = async (fields: Record<string, unknown>) => (await actingAs(owner)).patch(`${workspace.url()}/tags/${tag.id}`, fields);

    (await patch({ name, color: 'blue', description: 'Preserved legacy label' })).assertSessionHasNoErrors();
    const changed = (await tag.fresh())!;
    expect([changed.name, changed.color, changed.description]).toEqual([name, 'blue', 'Preserved legacy label']);
    (await patch({ name: 'x'.repeat(101) })).assertSessionHasErrors('name');
    (await patch({ name: 'k'.repeat(40) + ':' + 'v'.repeat(99) + 'b' })).assertSessionHasErrors('name');
    (await patch({ name: 'Shorter name' })).assertSessionHasNoErrors();
    expect((await tag.fresh())!.name).toBe('Shorter name');
});
