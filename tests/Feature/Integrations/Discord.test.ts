/** tests/Feature/Integrations/DiscordTest.php */
import { generateKeyPairSync, sign as edSign } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { ChatIdentity } from '@/server/models/ChatIdentity';
import { ChatPost } from '@/server/models/ChatPost';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import { Monitor } from '@/server/models/Monitor';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications/NotificationManager';
import { JobAlerts } from '@/server/support/Health/JobAlerts';
import { ChatLinks } from '@/server/support/Integrations/Chat/ChatLinks';
import { DiscordClient } from '@/server/support/Integrations/Discord/DiscordClient';
import { DiscordProvider } from '@/server/support/Integrations/Discord/DiscordProvider';
import { DiscordSignature } from '@/server/support/Integrations/Discord/DiscordSignature';
import { WorkspaceIntegrations } from '@/server/support/Integrations/WorkspaceIntegrations';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';
import { MonitorRunner } from '@/server/support/Monitors/MonitorRunner';
import { ProbeResult } from '@/server/support/Monitors/ProbeResult';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, call, config, postJson, route, type TestResponse, testSession } from '@tests/harness';
import { FakeDiscord } from '@tests/Support/FakeDiscord';
import { deferredOnly } from './devnet.helpers';

type Row = Record<string, unknown>;

beforeEach(() => {
    Notification.fake();
    config({ 'app.url': 'https://panel.serveros-test.com' });
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const session = (key: string): string => String(testSession().get(key, null) ?? '');

async function dcWorkspace(): Promise<Workspace> {
    return WorkspaceFactory.new()
        .onPlan(Plan.Pro)
        .for(await UserFactory.new().create({ name: 'Dana' }), 'owner')
        .create({ name: 'Acme' });
}

async function dcAccount(workspace: Workspace, settings: Row = { alerts: FakeDiscord.ALERTS, alerts_name: 'alerts' }): Promise<Integration> {
    const credentials = { guild_id: FakeDiscord.GUILD };

    return workspace.integrations().create({
        provider: 'discord',
        label: 'Acme ops',
        credentials,
        fingerprint: Integration.fingerprintOf('discord', credentials),
        meta: { guild: 'Acme ops', commands: 6 },
        settings,
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

function dcInteract(discord: FakeDiscord, interaction: Row): Promise<TestResponse> {
    const body = JSON.stringify({ id: Str.uuid(), application_id: FakeDiscord.APP, token: 'fake-interaction-token', version: 1, ...interaction });
    const headers: Record<string, string> = { ...discord.sign(body), CONTENT_TYPE: 'application/json' };

    return call('POST', '/api/discord/interactions', {}, {}, {}, Object.fromEntries(Object.entries(headers).map(([k, v]) => [k === 'CONTENT_TYPE' ? k : 'HTTP_' + k.replace(/-/g, '_').toUpperCase(), v])), body);
}

function dcCommand(name: string, options: Record<string, string | number> = {}, user = '9001', channel: string = FakeDiscord.ALERTS): Row {
    return {
        type: 2,
        guild_id: FakeDiscord.GUILD,
        channel_id: channel,
        member: { user: { id: user, username: 'dana', global_name: 'Dana L' } },
        data: { name, type: 1, options: Object.entries(options).map(([k, v]) => ({ name: k, value: v, type: Number.isInteger(v) ? 4 : 3 })) },
    };
}

function dcButton(customId: string, user = '9001'): Row {
    return {
        type: 3,
        guild_id: FakeDiscord.GUILD,
        channel_id: FakeDiscord.ALERTS,
        member: { user: { id: user, username: 'dana' } },
        data: { custom_id: customId, component_type: 2 },
        message: { id: '1' },
    };
}

const byKey = (rows: Row[]): Record<string, Row> => Object.fromEntries(rows.map((row) => [String(row.key), row]));

test('without a Discord app on this panel the row keeps webhook alerts and says so', async () => {
    config({ 'services.discord.application_id': null });
    const workspace = await dcWorkspace();
    await workspace.forceFill({ alert_webhook_url: 'https://discord.com/api/webhooks/1/x' }).save();
    const owner = await ownerOf(workspace);

    const items = byKey((await new WorkspaceIntegrations().props(workspace, owner)).integrations);
    expect(items.discord.connected).toBe(true);
    expect(items.discord.action).toStrictEqual({ label: 'Manage', alerts: true });
    expect(items.discord.note).toBe('Alerts go through a Discord webhook here. Buttons and commands need a Discord app set up on this ServerOS install.');

    (await actingAs(owner).get(workspace.url('/integrations/discord/install'))).assertNotFound();
    (await postJson('/api/discord/interactions', { type: 1 })).assertNotFound();
});

test('connecting adds the bot through Discord’s invite, proves the server with the code, and registers its commands', async () => {
    const discord = FakeDiscord.install();
    const workspace = await dcWorkspace();
    const owner = await ownerOf(workspace);

    const items = byKey((await new WorkspaceIntegrations().props(workspace, owner)).integrations);
    expect(items.discord.action).toStrictEqual({ label: 'Connect', href: '/integrations/discord/install' });
    expect(items.discord.note).toBeNull();

    const go = await actingAs(owner).get(workspace.url('/integrations/discord/install'));
    go.assertRedirect();
    const url = String(go.headers.get('Location'));
    const query = Object.fromEntries(new URL(url).searchParams);
    expect(url.startsWith('https://discord.com/oauth2/authorize?')).toBe(true);
    expect(query).toMatchObject({ client_id: FakeDiscord.APP, scope: 'bot applications.commands', permissions: '84992', response_type: 'code', integration_type: '0', redirect_uri: 'https://panel.serveros-test.com/discord/callback' });
    expect(url).not.toContain(FakeDiscord.SECRET);
    expect(url).not.toContain(FakeDiscord.BOT_TOKEN);

    // A state from somewhere else, or a code Discord doesn't know, connects nothing.
    (await actingAs(owner).get('/discord/callback?code=' + FakeDiscord.CODE + '&state=forged&guild_id=' + FakeDiscord.GUILD)).assertRedirect(route('workspaces.index'));
    await actingAs(owner).get(workspace.url('/integrations/discord/install'));
    let state = session('discord_connect_state');
    (await actingAs(owner).get('/discord/callback?code=wrong&state=' + encodeURIComponent(state))).assertRedirect(workspace.url('/integrations'));
    expect(await Integration.query().count()).toBe(0);

    await actingAs(owner).get(workspace.url('/integrations/discord/install'));
    state = session('discord_connect_state');
    const back = await actingAs(owner).get('/discord/callback?code=' + FakeDiscord.CODE + '&state=' + encodeURIComponent(state) + '&guild_id=999&permissions=84992');

    const integration = await Integration.query().sole();
    back.assertRedirect(workspace.url('/integrations/' + integration.id));
    expect(integration.label).toBe('Acme ops');
    expect(integration.provider).toBe('discord');
    expect(integration.credential('guild_id')).toBe(FakeDiscord.GUILD);
    expect(discord.called('POST', '#^oauth2/token/revoke$#')).toHaveLength(1);
    expect((discord.commands[FakeDiscord.GUILD] as Row[]).map((command) => command.name)).toStrictEqual(['status', 'machine', 'checknow', 'mute', 'link', 'help']);
    expect(discord.commands[FakeDiscord.GUILD]).toStrictEqual(DiscordClient.COMMANDS);
    expect((integration.meta as Row).commands).toBe(6);
    expect((await Activity.query().where('action', 'integration.connect').sole()).meta).toMatchObject({ provider: 'Discord' });

    // The same server can't be connected by a second workspace.
    const other = await dcWorkspace();
    const otherOwner = await ownerOf(other);
    await actingAs(otherOwner).get(other.url('/integrations/discord/install'));
    (await actingAs(otherOwner).get('/discord/callback?code=' + FakeDiscord.CODE + '&state=' + encodeURIComponent(session('discord_connect_state')))).assertRedirect(other.url('/integrations'));
    expect(await Integration.query().count()).toBe(1);
});

test('the account page lists the server’s channels, and the picked ones must be in the server', async () => {
    const discord = FakeDiscord.install();
    const workspace = await dcWorkspace();
    const owner = await ownerOf(workspace);
    const integration = await dcAccount(workspace, {});

    const page = workspace.url('/integrations/' + integration.id);
    const show = await actingAs(owner).get(page);
    show.assertInertia((p) => p.component('workspace/IntegrationShow'));
    // loadDeferredProps(fn (Assert $p) => ...): the partial reload the client makes.
    const account = (await deferredOnly(owner, page, show)).account as Row;
    expect(account.kind).toBe('discord');
    expect(account.channels).toStrictEqual([
        { id: FakeDiscord.ALERTS, name: 'alerts' },
        { id: FakeDiscord.DEPLOYS, name: 'deploys' },
    ]);
    expect(account.alerts).toBeNull();
    expect(account.commands).toBe(true);

    const url = workspace.url('/integrations/' + integration.id + '/discord');
    (await actingAs(owner).put(url, { alerts: '1399999999999999999' })).assertSessionHasErrors('alerts');
    (await actingAs(owner).put(url, { alerts: FakeDiscord.ALERTS, deploys: FakeDiscord.DEPLOYS })).assertSessionHasNoErrors();
    expect((await integration.fresh())!.settings).toMatchObject({ alerts: FakeDiscord.ALERTS, alerts_name: 'alerts', deploys: FakeDiscord.DEPLOYS, deploys_name: 'deploys' });
    expect(await Activity.query().where('action', 'integration.routing').count()).toBe(1);

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).put(url, { alerts: null })).assertForbidden();

    (await actingAs(owner).postJson(workspace.url('/integrations/' + integration.id + '/discord/test'))).assertOk().assertJson({ ok: true });
    expect(Object.values(discord.messages).at(-1)!.channel).toBe(FakeDiscord.ALERTS);
});

test('the account page lists linked members, without people who left the workspace', async () => {
    FakeDiscord.install();
    const workspace = await dcWorkspace();
    const owner = await ownerOf(workspace);
    const integration = await dcAccount(workspace);
    const left = await UserFactory.new().create({ name: 'Lee' });
    await ChatIdentity.query().create({ workspace_id: workspace.id, user_id: owner.id, chat: 'discord', external_id: '9001', external_name: 'dana' });
    await ChatIdentity.query().create({ workspace_id: workspace.id, user_id: left.id, chat: 'discord', external_id: '9002', external_name: 'lee' });

    const page = workspace.url('/integrations/' + integration.id);
    const show = await actingAs(owner).get(page);
    show.assertInertia((p) => p.component('workspace/IntegrationShow'));
    const account = (await deferredOnly(owner, page, show)).account as { members: Row[] };
    expect(account.members).toHaveLength(1);
    expect(account.members[0]).toMatchObject({ name: 'Dana', discord: 'dana' });

    const provider = new DiscordProvider();
    expect((await provider.facts(integration)).find((fact) => fact.label === 'Linked members')?.value).toBe('1');
    expect(await provider.usage(integration)).toContain('1 member has linked their Discord account.');
});

test('interactions are checked against the app’s Ed25519 key before anything is read', async () => {
    const discord = FakeDiscord.install();
    const body = '{"type":1}';

    (await call('POST', '/api/discord/interactions', {}, {}, {}, { CONTENT_TYPE: 'application/json' }, body)).assertUnauthorized();
    const headers = discord.sign(body);
    (await call('POST', '/api/discord/interactions', {}, {}, {}, { CONTENT_TYPE: 'application/json', HTTP_X_SIGNATURE_ED25519: headers['X-Signature-Ed25519'], HTTP_X_SIGNATURE_TIMESTAMP: headers['X-Signature-Timestamp'] }, '{"type":1 }')).assertUnauthorized();
    (await call('POST', '/api/discord/interactions', {}, {}, {}, { CONTENT_TYPE: 'application/json', HTTP_X_SIGNATURE_ED25519: headers['X-Signature-Ed25519'], HTTP_X_SIGNATURE_TIMESTAMP: '1' }, body)).assertUnauthorized();
    (await call('POST', '/api/discord/interactions', {}, {}, {}, { CONTENT_TYPE: 'application/json', HTTP_X_SIGNATURE_ED25519: headers['X-Signature-Ed25519'], HTTP_X_SIGNATURE_TIMESTAMP: headers['X-Signature-Timestamp'] }, body))
        .assertOk()
        .assertExactJson({ type: 1 });

    // sodium_crypto_sign_keypair() and sodium_crypto_sign_detached(): another key's signature.
    const other = generateKeyPairSync('ed25519');
    const forged = edSign(null, Buffer.from('1' + body, 'utf8'), other.privateKey).toString('hex');
    expect(DiscordSignature.valid(discord.publicKey, forged, '1', body)).toBe(false);
    expect(DiscordSignature.valid(discord.publicKey, 'not-hex', '1', body)).toBe(false);
    expect(DiscordSignature.valid('short', forged, '1', body)).toBe(false);
    expect(discord.calls).toStrictEqual([]);
});

test('slash commands read for the alerts channel and linked members, and /link ties the Discord account', async () => {
    const discord = FakeDiscord.install();
    const workspace = await dcWorkspace();
    await dcAccount(workspace);
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', environment: 'production' });
    await machine.forceFill({ uid: Str.uuid(), last_seen_at: now() }).save();

    const status = (await dcInteract(discord, dcCommand('status'))).assertOk().json() as { type: number; data: Row };
    expect(status.type).toBe(4);
    expect(status.data.flags).toBe(64);
    expect(status.data.content).toContain('All good in Acme: 1 machine reporting');

    expect((await dcInteract(discord, dcCommand('status', {}, '9001', '1300000000000000002'))).json('data.content')).toContain('Link your account first');

    const { code } = await ChatLinks.make(workspace, await ownerOf(workspace), 'discord');
    expect((await dcInteract(discord, dcCommand('link', { code }, '9001', '1300000000000000002'))).json('data.content')).toBe(
        'Linked to Dana in Acme. The buttons on alerts now work for you, as far as your role allows.',
    );
    const identity = await ChatIdentity.query().sole();
    expect(identity.external_id).toBe('9001');
    expect(identity.external_name).toBe('Dana L');
    expect(identity.chat).toBe('discord');
    expect((await dcInteract(discord, dcCommand('machine', { name: 'web-1' }, '9001', '1300000000000000002'))).json('data.content')).toContain('web-1 (production) is reporting.');

    // Another server's interactions don't reach this workspace.
    const stranger = dcCommand('status');
    stranger.guild_id = '1299999999999999999';
    expect((await dcInteract(discord, stranger)).json('data.content')).toContain('isn’t connected to ServerOS');
});

test('alerts post to the picked channel with buttons, the buttons check permissions, and the recovery edits the alert', async () => {
    const discord = FakeDiscord.install();
    const workspace = await dcWorkspace();
    const integration = await dcAccount(workspace);
    const monitor = await workspace.monitors().create({ name: 'Shop', type: 'http', url: 'https://shop.example.com/', interval_seconds: 60, timeout_seconds: 10, status: 'up', alerts: true });

    for (let i = 1; i <= Monitor.CONFIRM_AFTER; i++) {
        await MonitorRunner.make().apply((await monitor.fresh('workspace'))!, ProbeResult.fail('Connection refused'));
    }
    const post = await ChatPost.query().sole();
    const id = Object.keys(discord.messages)[0];
    const message = discord.messages[id] as { channel: string; body: Row & { embeds: Row[]; components: { components: Row[] }[] } };
    expect(message.channel).toBe(FakeDiscord.ALERTS);
    expect(message.body.embeds[0]).toMatchObject({ title: 'Shop is down', color: 0xe5484d });
    expect(message.body.allowed_mentions).toStrictEqual({ parse: [] });
    expect(message.body.components[0].components).toStrictEqual([
        { type: 2, style: 1, label: 'Check now', custom_id: 'serveros:check:' + post.id },
        { type: 2, style: 2, label: 'Mute 1 hour', custom_id: 'serveros:mute:' + post.id },
        { type: 2, style: 5, label: 'Open the monitor', url: workspace.url('/monitors/' + monitor.id) },
    ]);
    expect(post.integration_id).toBe(integration.id);
    expect(post.message_id).toBe(String(id));

    expect((await dcInteract(discord, dcButton('serveros:mute:' + post.id))).json('data')).toMatchObject({ flags: 64 });
    expect((await monitor.fresh())!.muted_until).toBeNull();

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    await ChatIdentity.query().create({ workspace_id: workspace.id, user_id: viewer.id, chat: 'discord', external_id: '9002' });
    expect((await dcInteract(discord, dcButton('serveros:mute:' + post.id, '9002'))).json('data.content')).toContain('can’t do that');
    expect((await monitor.fresh())!.muted_until).toBeNull();

    await ChatIdentity.query().create({ workspace_id: workspace.id, user_id: workspace.owner_id, chat: 'discord', external_id: '9001' });
    const muted = (await dcInteract(discord, dcButton('serveros:mute:' + post.id))).json() as { data: Row };
    expect(muted.data).not.toHaveProperty('flags');
    expect(muted.data.content).toBe('Dana: Muted Shop’s alerts for 1 h 0 min. It’s still checked.');
    expect((await monitor.fresh())!.muted_until?.isFuture()).toBe(true);
    expect((await Activity.query().where('action', 'monitor.mute').sole()).meta).toMatchObject({ via: 'discord' });

    await MonitorRunner.make().apply((await monitor.fresh('workspace'))!, new ProbeResult(true, 120, 200));
    const edited = discord.messages[id] as { body: { embeds: Row[]; components: { components: Row[] }[] } };
    expect(discord.called('POST', '#^channels/\\d+/messages$#')).toHaveLength(1);
    expect(discord.called('PATCH', '#^channels/' + FakeDiscord.ALERTS + '/messages/' + id + '$#')).toHaveLength(1);
    expect(edited.body.embeds[0]).toMatchObject({ title: 'Shop is back up', color: 0x30a46c });
    expect(edited.body.embeds[0].description).toContain('Earlier: Shop is down.');
    expect(edited.body.components[0].components.map((c) => c.style)).toStrictEqual([5]);
    expect((await post.fresh())!.state).toBe(ChatPost.RESOLVED);
});

test('deploys go to the deploys channel, and a server that removed the bot is kept as it was', async () => {
    const discord = FakeDiscord.install();
    const workspace = await dcWorkspace();
    await dcAccount(workspace, { alerts: FakeDiscord.ALERTS, alerts_name: 'alerts', deploys: FakeDiscord.DEPLOYS, deploys_name: 'deploys' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const job = await DaemonJob.query().create({ id: Str.uuid(), machine_id: machine.id, kind: 'deploy', service: 'shop', state: 'succeeded', command: {}, log: [] });

    await JobAlerts.make().deployFinished(job);
    const messages = () => Object.values(discord.messages) as { channel: string; body: { embeds: Row[] } }[];
    expect(messages()).toHaveLength(1);
    const message = messages()[0];
    expect(message.channel).toBe(FakeDiscord.DEPLOYS);
    expect(message.body.embeds[0]).toMatchObject({ title: 'shop on web-1 deployed', color: 0x30a46c });

    const failed = await DaemonJob.query().create({ id: Str.uuid(), machine_id: machine.id, kind: 'deploy', service: 'shop', state: 'failed', command: {}, log: [], error: { message: 'Build failed' } });
    await JobAlerts.make().deployFinished(failed);
    expect(messages().map((m) => m.channel)).toStrictEqual([FakeDiscord.DEPLOYS, FakeDiscord.DEPLOYS]);
    expect(messages()[messages().length - 1].body.embeds[0].title).toBe('shop on web-1 failed to deploy');

    discord.failNext('POST channels/' + FakeDiscord.ALERTS + '/messages', 403, { message: 'Missing Permissions', code: 50013 });
    await MonitorAlerts.make().notify(workspace, 'backup.failed', 'db couldn’t be backed up', ['Disk full.'], workspace.url('/backups'), true, 'Open backups');
    const last = (await ChatPost.query().latest('id').first())!;
    expect(last.state).toBe(ChatPost.FAILED);
    expect(last.error).toBe('The bot isn’t allowed to post there. In Discord, give it View Channel, Send Messages and Embed Links in that channel.');
});

test('disconnecting takes the commands off, leaves the server and unlinks members', async () => {
    const discord = FakeDiscord.install();
    const workspace = await dcWorkspace();
    const owner = await ownerOf(workspace);
    const integration = await dcAccount(workspace);
    await ChatIdentity.query().create({ workspace_id: workspace.id, user_id: owner.id, chat: 'discord', external_id: '9001' });

    (await actingAs(owner).delete(workspace.url('/integrations/' + integration.id), { confirm: 'Acme ops' })).assertRedirect(workspace.url('/integrations'));

    expect(await Integration.query().count()).toBe(0);
    expect(await ChatIdentity.query().count()).toBe(0);
    expect(discord.called('PUT', '#/guilds/' + FakeDiscord.GUILD + '/commands$#')[0].body).toStrictEqual([]);
    expect(discord.called('DELETE', '#^users/@me/guilds/' + FakeDiscord.GUILD + '$#')).toHaveLength(1);
    expect(Number((await db().selectFrom('integrations').select((eb) => eb.fn.countAll().as('n')).executeTakeFirst())?.n)).toBe(0);
});

test('Check again registers the commands again and marks a server that removed the bot as failing', async () => {
    const discord = FakeDiscord.install();
    const workspace = await dcWorkspace();
    const owner = await ownerOf(workspace);
    const integration = await dcAccount(workspace);

    (await actingAs(owner).post(workspace.url('/integrations/' + integration.id + '/check'))).assertRedirect();
    expect(discord.called('PUT', '#/guilds/' + FakeDiscord.GUILD + '/commands$#')).toHaveLength(1);

    discord.inGuild = false;
    (await actingAs(owner).post(workspace.url('/integrations/' + integration.id + '/check'))).assertRedirect();
    expect((await integration.fresh())!.status).toBe(Integration.FAILING);
});
