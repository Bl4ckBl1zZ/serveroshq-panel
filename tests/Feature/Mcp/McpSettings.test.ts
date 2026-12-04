/** tests/Feature/Mcp/McpSettingsTest.php */
import { beforeEach, expect, test } from 'vitest';
import { TWO_FACTOR_PROVIDER, type TwoFactorAuthenticationProviderContract } from '@/server/fortify/TwoFactorAuthenticationProvider';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { encrypt } from '@/server/laravel/encrypter';
import { Scopes } from '@/server/mcp/Scopes';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { Activity } from '@/server/models/Activity';
import { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpRequest, travel } from '@tests/harness';

beforeEach(() => config({ 'mcp.groups': ['App\\Mcp\\Tools\\WorkspaceTools'] }));

function mcpSettings(workspace: Workspace, path = ''): string {
    return `${workspace.url()}/settings/mcp${path}`;
}

/** Mockery::mock(TwoFactorAuthenticationProvider::class): verify() accepts only 123456. */
function codesAccept123456(): void {
    app.instance<TwoFactorAuthenticationProviderContract>(TWO_FACTOR_PROVIDER, {
        verify: (_secret: string, code: string) => code === '123456',
    } as unknown as TwoFactorAuthenticationProviderContract);
}

async function ownerWithTwoFactor(workspace: Workspace): Promise<User> {
    const owner = (await workspace.owner()) as User;
    await owner.forceFill({ mcp_terms_accepted_at: now(), two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    return owner;
}

test('keys need the experimental terms accepted first, and are shown once', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = (await workspace.owner()) as User;

    (await actingAs(owner).postJson(mcpSettings(workspace, '/keys'), { name: 'Laptop', access: 'write' })).assertStatus(422);

    await owner.forceFill({ mcp_terms_accepted_at: now() }).save();
    const secret = String((await actingAs(owner).postJson(mcpSettings(workspace, '/keys'), { name: 'Laptop', access: 'write' })).assertCreated().json('secret'));

    expect(secret.startsWith(McpToken.KEY_PREFIX)).toBe(true);
    const token = await McpToken.query().sole();
    expect(token.scopes).toEqual([Scopes.READ, Scopes.WRITE]);
    expect(token.token_hash).not.toBe(secret);
    expect(await Activity.query().where('action', 'mcp.key_create').exists()).toBe(true);
    (await mcpRequest(workspace, secret, 'ping')).assertOk();

    (await actingAs(owner).postJson(mcpSettings(workspace, '/keys'), { name: 'Shell', access: 'commands' })).assertStatus(422).assertJsonValidationErrors('access');

    (await actingAs(owner).get(mcpSettings(workspace))).assertInertia((page) =>
        page
            .component('workspace/settings/Mcp')
            .where('mcpUrl', workspace.url() + '/mcp')
            .where('connections.0.name', 'Laptop')
            .where('connections.0.prefix', secret.slice(0, 12))
            .missing('connections.0.secret'),
    );
});

test('an MCP key that runs commands needs a fresh two-factor code, like the console', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerWithTwoFactor(workspace);
    codesAccept123456();

    (await actingAs(owner).postJson(mcpSettings(workspace, '/keys'), { name: 'Shell', access: 'commands' }))
        .assertUnprocessable()
        .assertJsonValidationErrors('code')
        .assertJson({ code: 'console_locked' });
    (await actingAs(owner).postJson(mcpSettings(workspace, '/keys'), { name: 'Shell', access: 'commands', code: '000000' })).assertUnprocessable().assertJsonValidationErrors('code');
    expect(await McpToken.query().count()).toBe(0);

    (await actingAs(owner).postJson(mcpSettings(workspace, '/keys'), { name: 'Shell', access: 'commands', code: '123456' })).assertCreated().assertJsonPath('scopes', [...Scopes.ALL]);
    (await actingAs(owner).get(mcpSettings(workspace))).assertInertia((page) => page.where('consoleUnlocked', true));
});

test('a wrong code for a command key can’t be tried over and over', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerWithTwoFactor(workspace);
    codesAccept123456();

    for (let attempt = 1; attempt <= 5; attempt++) {
        (await actingAs(owner).postJson(mcpSettings(workspace, '/keys'), { name: 'Shell', access: 'commands', code: '000000' })).assertUnprocessable();
    }
    (await actingAs(owner).postJson(mcpSettings(workspace, '/keys'), { name: 'Shell', access: 'commands', code: '123456' }))
        .assertUnprocessable()
        .assertJsonPath('errors.code.0', 'Too many tries. Wait a minute, then use a fresh code.');
    expect(await McpToken.query().count()).toBe(0);
});

test('people see their own connections; those who manage members see and revoke everyone’s', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = (await workspace.owner()) as User;
    const member = await UserFactory.new().create({ mcp_terms_accepted_at: now() });
    await workspace.members().attach(member, { role: WorkspaceRole.Member });
    const [ownersKey] = await McpToken.issueKey(workspace, owner, 'Owner key', [...Scopes.ALL]);
    const [membersKey, secret] = await McpToken.issueKey(workspace, member, 'Member key', [Scopes.READ]);

    (await actingAs(member).get(mcpSettings(workspace))).assertInertia((page) => page.has('connections', 1).where('connections.0.name', 'Member key'));
    (await actingAs(member).delete(mcpSettings(workspace, `/connections/${ownersKey.id}`))).assertForbidden();

    (await actingAs(owner).get(mcpSettings(workspace))).assertInertia((page) => page.has('connections', 2).where('seesAll', true));
    (await actingAs(owner).delete(mcpSettings(workspace, `/connections/${membersKey.id}`))).assertRedirect();
    (await mcpRequest(workspace, secret, 'ping')).assertUnauthorized();
});

test('another workspace’s connection can’t be touched from here', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const other = await WorkspaceFactory.new().create();
    const [key] = await McpToken.issueKey(other, (await other.owner()) as User, 'Theirs', [...Scopes.ALL]);

    (await actingAs((await workspace.owner()) as User).delete(mcpSettings(workspace, `/connections/${key.id}`))).assertNotFound();
    expect((await key.fresh())!.revoked_at).toBeNull();
});

test('a key that can run commands needs a fresh two-factor code, for MCP and the API alike', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerWithTwoFactor(workspace);
    codesAccept123456();

    for (const path of ['/settings/mcp/keys', '/settings/api/keys']) {
        const url = workspace.url() + path;
        (await actingAs(owner).postJson(url, { name: 'Shell', access: 'commands' })).assertStatus(422).assertJsonValidationErrors('code');
        (await actingAs(owner).postJson(url, { name: 'Shell', access: 'commands', code: '000000' })).assertStatus(422).assertJsonValidationErrors('code');
        (await actingAs(owner).postJson(url, { name: 'Laptop', access: 'write' })).assertCreated();
    }
    expect((await McpToken.query().get()).every((t) => !t.allows(Scopes.COMMANDS))).toBe(true);

    (await actingAs(owner).postJson(mcpSettings(workspace, '/keys'), { name: 'Shell', access: 'commands', code: '123456' })).assertCreated().assertJsonPath('scopes', [...Scopes.ALL]);
});

test('wrong two-factor codes share one limit across the console and the key forms', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerWithTwoFactor(workspace);
    codesAccept123456();
    const host = workspace.url();

    for (const path of ['/settings/mcp/keys', '/settings/api/keys', '/settings/mcp/keys', '/settings/api/keys', '/settings/mcp/keys']) {
        (await actingAs(owner).postJson(host + path, { name: 'Shell', access: 'commands', code: '000000' })).assertJsonValidationErrors('code');
    }

    (await actingAs(owner).postJson(`${host}/settings/api/keys`, { name: 'Shell', access: 'commands', code: '123456' })).assertJsonValidationErrors('code');
    (await actingAs(owner).postJson(`${host}/console/unlock`, { code: '123456' })).assertJsonValidationErrors('code');
    expect(await McpToken.query().exists()).toBe(false);

    travel(61).seconds();
    (await actingAs(owner).postJson(`${host}/settings/api/keys`, { name: 'Shell', access: 'commands', code: '123456' })).assertCreated();
});

