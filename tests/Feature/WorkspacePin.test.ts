/** tests/Feature/WorkspacePinTest.php */
import { expect, test } from 'vitest';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

test('members can pin their workspaces to the sidebar and unpin them', async () => {
    const user = await UserFactory.new().create();
    const current = await WorkspaceFactory.new().create({ owner_id: user.id });
    const other = await WorkspaceFactory.new().create();
    await other.members().attach(user.id, { role: 'member' });
    const base = current.url() + '/pins/';

    (await actingAs(user).post(base + other.slug)).assertRedirect();

    const pinned = async () => {
        const rows = (await actingAs(user).get(current.url() + '/')).inertiaProps('workspaces') as { slug: string; pinnedAt: unknown }[];
        return Object.fromEntries(rows.map((row) => [row.slug, row.pinnedAt]));
    };

    expect((await pinned())[other.slug]).not.toBeNull();
    expect((await pinned())[current.slug]).toBeNull();

    (await actingAs(user).delete(base + other.slug)).assertRedirect();

    expect((await pinned())[other.slug]).toBeNull();
});

test('a workspace you are not in cannot be pinned', async () => {
    const user = await UserFactory.new().create();
    const current = await WorkspaceFactory.new().create({ owner_id: user.id });
    const stranger = await WorkspaceFactory.new().create();

    (await actingAs(user).post(current.url() + '/pins/' + stranger.slug)).assertNotFound();
    expect(await stranger.members().whereKey(user.id).exists()).toBe(false);
});
