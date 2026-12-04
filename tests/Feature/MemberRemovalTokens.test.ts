/** tests/Feature/MemberRemovalTokensTest.php */
import { expect, test } from 'vitest';
import { Scopes } from '@/server/mcp/Scopes';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceJoinRequest } from '@/server/models/WorkspaceJoinRequest';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, withHeaders } from '@tests/harness';

async function removalJoin(workspace: Workspace, role = 'admin'): Promise<User> {
    const user = await UserFactory.new().create();
    await workspace.members().attach(user.id, { role });

    return user;
}

test('removing someone revokes their keys and app connections for that workspace only', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const other = await WorkspaceFactory.new().create();
    const sam = await removalJoin(workspace);
    await other.members().attach(sam.id, { role: 'admin' });
    const owner = (await workspace.related<User>('owner'))!;
    const [mcpToken] = await McpToken.issueKey(workspace, sam, 'Shell', [...Scopes.ALL]);
    const [apiKey, apiSecret] = await McpToken.issueKey(workspace, sam, 'Bot', [...Scopes.ALL], McpToken.API);
    const [elsewhere] = await McpToken.issueKey(other, sam, 'Elsewhere', [...Scopes.ALL]);
    const [owners] = await McpToken.issueKey(workspace, owner, 'Owner', [...Scopes.ALL]);

    (await actingAs(owner).delete(workspace.url() + `/settings/members/${sam.id}`)).assertSessionHasNoErrors();

    expect((await mcpToken.fresh())!.revoked_at).not.toBeNull();
    expect((await apiKey.fresh())!.revoked_at).not.toBeNull();
    expect((await elsewhere.fresh())!.revoked_at).toBeNull();
    expect((await owners.fresh())!.revoked_at).toBeNull();

    await workspace.members().attach(sam.id, { role: 'admin' });
    (await withHeaders({ Authorization: `Bearer ${apiSecret}` }).getJson('/api/v1/machines')).assertUnauthorized();
});

test('remove_member over MCP revokes their access and keeps them from walking back in', async () => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\TeamTools'] });
    const workspace = await WorkspaceFactory.new().create();
    const sam = await removalJoin(workspace);
    const [token] = await McpToken.issueKey(workspace, sam, 'Shell', [...Scopes.ALL]);

    const result = await mcpCall(workspace, await mcpKey(workspace), 'remove_member', { member: sam.email, confirm: sam.email });

    expect(result.error).toBe(false);
    expect((await token.fresh())!.revoked_at).not.toBeNull();
    expect(await workspace.joinRequests().where('user_id', sam.id).where('state', WorkspaceJoinRequest.DENIED).exists()).toBe(true);
});
