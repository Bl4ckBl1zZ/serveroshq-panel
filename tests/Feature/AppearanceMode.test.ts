import { expect, test } from 'vitest';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, get, mcpCall, mcpKey, put, viewAsUrl } from '@tests/harness';
import { Scopes } from '@/server/mcp/Scopes';
import { savedAppearance } from '@/ui/lib/savedAppearance';

test('a viewer can change only their own appearance and each save advances the version', async () => {
    const workspace = await WorkspaceFactory.new().create({ mcp_call_limit_override: -1 });
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    const key = await mcpKey(workspace, viewer);
    expect((await mcpCall(workspace, key, 'get_appearance_mode')).data).toMatchObject({ mode: 'system', saved: false, forced: null });
    let previous: string | null = null;
    for (const mode of ['dark', 'light', 'system', 'system']) {
        expect((await mcpCall(workspace, key, 'set_appearance_mode', { mode })).data).toMatchObject({ previous, mode });
        previous = mode;
    }
    expect((await viewer.refresh()).appearance).toBe('system');
    expect(viewer.appearance_version).toBe(4);
    expect((await workspace.owner())!.appearance).toBeNull();
    expect((await workspace.refresh()).theme_css).toBeNull();
});

test('invalid input and read-only connections cannot change the mode', async () => {
    const workspace = await WorkspaceFactory.new().create({ mcp_call_limit_override: -1 });
    const key = await mcpKey(workspace);
    for (const args of [{ mode: 'blue' }, { mode: 'Dark' }, {}]) {
        expect((await mcpCall(workspace, key, 'set_appearance_mode', args)).error).toBe(true);
    }
    const readOnly = await mcpKey(workspace, null, [Scopes.READ]);
    expect((await mcpCall(workspace, readOnly, 'set_appearance_mode', { mode: 'dark' })).error).toBe(true);
    expect((await mcpCall(workspace, readOnly, 'get_appearance_mode')).data).toMatchObject({ mode: 'system', saved: false });
    expect((await workspace.owner())!.appearance_version).toBe(0);
});

test('tools explain when a published or draft theme overrides a personal choice', async () => {
    const workspace = await WorkspaceFactory.new().create({ mcp_call_limit_override: -1, theme_css: 'html { --theme-appearance: dark; }' });
    const key = await mcpKey(workspace);
    expect((await mcpCall(workspace, key, 'set_appearance_mode', { mode: 'light' })).data).toMatchObject({
        mode: 'light', forced: 'dark', forcedBy: 'published', summary: 'Appearance set to Light, but the theme keeps it dark',
    });
    await workspace.forceFill({ theme_draft_css: 'html { --theme-appearance: LIGHT; }', theme_draft_user_id: workspace.owner_id }).save();
    expect((await mcpCall(workspace, key, 'get_appearance_mode')).data).toMatchObject({ mode: 'light', saved: true, forced: 'light', forcedBy: 'draft' });
});

test('the appearance switch validates, saves and supplies the mode for the first paint, except in View as', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = (await workspace.owner())!;
    const url = '/settings/appearance/mode';
    const page = workspace.url('/settings/appearance');
    (await actingAs(owner).put(url, { mode: 'purple' })).assertSessionHasErrors('mode');
    (await actingAs(owner).put(url, { mode: 'dark' })).assertSessionHasNoErrors();
    const response = (await actingAs(await owner.refresh()).get(page)).assertOk();
    expect(savedAppearance(response.inertiaProps() as Record<string, unknown>)).toBe('dark');
    expect(response.inertiaProps('auth.user.appearance_version')).toBe(1);

    await actingAs(await UserFactory.new().admin().create()).post(viewAsUrl(owner), { reason: 'Helping with a theme' });
    (await put(url, { mode: 'light' })).assertRedirect();
    expect((await owner.refresh()).appearance).toBe('dark');
    expect(owner.appearance_version).toBe(1);
    const viewed = (await get(page)).assertOk();
    expect(viewed.inertiaProps('viewingAs.name')).toBe(owner.name);
    expect(savedAppearance(viewed.inertiaProps() as Record<string, unknown>)).toBeNull();
});
