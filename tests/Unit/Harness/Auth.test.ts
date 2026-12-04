import { describe, expect, it } from 'vitest';
import { json } from '@/server/http';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, assertGuest, get, getJson, mcpKey, testRoute } from '@tests/harness';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';

describe('acting as a user', () => {
    it('signs requests in and keeps guests out', async () => {
        testRoute('get', 'test/me', (req) => json({ id: req.user<User>()?.getKey() ?? null }), { middleware: ['web', 'auth'] });
        (await get('/test/me')).assertRedirect('/login');
        await assertGuest();

        const user = await UserFactory.new().create();
        (await actingAs(user).getJson('/test/me')).assertOk().assertJson({ id: user.id });
        (await getJson('/test/me')).assertOk().assertJson({ id: user.id });
        await assertAuthenticatedAs(user);
    });

    it('checks current_password against the signed-in user', async () => {
        testRoute('post', 'test/confirm', async (req) => json(await req.validate({ password: ['required', 'current_password'] })), { middleware: ['web', 'auth'] });
        const user = await UserFactory.new().create();
        (await actingAs(user).postJson('/test/confirm', { password: 'nope' })).assertUnprocessable().assertJsonValidationErrors({ password: 'The password is incorrect.' });
        (await actingAs(user).postJson('/test/confirm', { password: 'password' })).assertOk().assertJson({ password: 'password' });
    });

    it('issues MCP keys like tests/Pest.php', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const key = await mcpKey(workspace);
        expect(key).toMatch(/\S{20,}/);
        expect(await McpToken.query().where('workspace_id', workspace.id).count()).toBe(1);
    });
});
