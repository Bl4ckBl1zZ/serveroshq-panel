/** tests/Feature/Integrations/SlackTest.php */
import { beforeEach, expect, test, vi } from 'vitest';
import { Http } from '@/server/httpClient';
import { httpBuildQuery, parseStr } from '@/server/httpClient/php';
import { db } from '@/server/db';
import { route } from '@/server/http/router';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import type { Carbon } from '@/server/laravel/carbon';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { ChatIdentity } from '@/server/models/ChatIdentity';
import { ChatPost } from '@/server/models/ChatPost';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import { SlackMessage } from '@/server/models/SlackMessage';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications/NotificationManager';
import { Bus } from '@/server/queue/Bus';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { ChatAlert } from '@/server/support/Integrations/Chat/ChatAlert';
import { ChatTargets } from '@/server/support/Integrations/Chat/ChatTargets';
import { SlackChat } from '@/server/support/Integrations/Slack/SlackChat';
import { SlackSignature } from '@/server/support/Integrations/Slack/SlackSignature';
import { MonitorRunner } from '@/server/support/Monitors/MonitorRunner';
import { ProbeResult } from '@/server/support/Monitors/ProbeResult';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, call, config, type TestResponse } from '@tests/harness';
import { FakeSlack } from '@tests/Support/FakeSlack';
import { deferredOnly } from './devnet.helpers';
import type { Json } from '@tests/Support/support/phpFakeHelpers';

const SLACK_OLD = 'aaaaaaaaaaaa1111111111111111111111111111';
const SLACK_NEW = 'bbbbbbbbbbbb2222222222222222222222222222';
const SLACK_NEWEST = 'cccccccccccc3333333333333333333333333333';
const SLACK_RESPONSE_URL = 'https://hooks.slack.com/actions/T0FAKE001/1/fake-response';

type Message = Record<string, Json>;

/** Pest's toBe on arrays: same values, same order, same keys. */
function same(actual: unknown, expected: unknown): void {
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

beforeEach(() => {
    // Sleep::fake(): the HTTP client's retry backoff doesn't wait.
    app.instance('sleep', { usleep: () => undefined });
    Notification.fake();
    // A test is one app for many requests, so jobs left for after the response
    // would run again at the end of every later request. Run them in the request.
    Bus.withoutDispatchingAfterResponses();
});

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function slackAccount(workspace: Workspace, settings: Record<string, unknown> | null = null): Promise<Integration> {
    return workspace.integrations().create({
        provider: 'slack',
        label: 'Acme Slack',
        credentials: { bot_token: FakeSlack.TOKEN },
        fingerprint: Integration.fingerprintOf('slack', { account: FakeSlack.TEAM }),
        meta: { team_id: FakeSlack.TEAM, team: 'Acme Slack', team_url: 'https://acme-fake.slack.com/', scopes: 'chat:write,commands,channels:read,groups:read,users:read,users:read.email' },
        settings: settings ?? { alerts: { id: 'C0ALERTS1', name: 'ops' }, deploys: { id: 'C0DEPLOY1', name: 'deploys' } },
        status: Integration.CONNECTED,
        last_checked_at: now(),
    });
}

async function slackMember(workspace: Workspace, role: string): Promise<User> {
    const user = await UserFactory.new().create({ email_verified_at: now() });
    await workspace.members().attach(user, { role });

    return user;
}

function slackKnows(slack: FakeSlack, id: string, user: User, name = 'sam'): void {
    slack.users[id] = { id, team_id: FakeSlack.TEAM, name, deleted: false, is_bot: false, profile: { email: user.email } };
}

function slackSigned(path: string, fields: Record<string, string>, at: number | null = null, secret: string = FakeSlack.SECRET): Promise<TestResponse> {
    const body = httpBuildQuery(fields);
    const ts = String(at ?? now().getTimestamp());

    return call(
        'POST',
        '/api/slack/' + path,
        fields,
        {},
        {},
        {
            CONTENT_TYPE: 'application/x-www-form-urlencoded',
            HTTP_ACCEPT: 'application/json',
            HTTP_X_SLACK_REQUEST_TIMESTAMP: ts,
            HTTP_X_SLACK_SIGNATURE: SlackSignature.sign(secret, ts, body),
        },
        body,
    );
}

function slackPress(message: Message, actionId: string, slackUser = 'U0SAM0001', at: number | null = null, secret: string = FakeSlack.SECRET): Promise<TestResponse> {
    const button = FakeSlack.button(message, actionId);
    expect(button, `No ${actionId} button`).not.toBeNull();

    return slackSigned(
        'interactivity',
        {
            payload: JSON.stringify({
                type: 'block_actions',
                team: { id: FakeSlack.TEAM, domain: 'acme-fake' },
                user: { id: slackUser, username: 'sam', name: 'sam', team_id: FakeSlack.TEAM },
                api_app_id: 'A0FAKEAPP',
                response_url: SLACK_RESPONSE_URL,
                channel: { id: String(message.channel ?? ''), name: 'ops' },
                actions: [{ action_id: actionId, block_id: 'b', value: button?.value ?? null, type: 'button', action_ts: '1' }],
            }),
        },
        at,
        secret,
    );
}

function slackCommand(text: string, slackUser = 'U0SAM0001', extra: Record<string, string> = {}): Promise<TestResponse> {
    return slackSigned('commands', {
        team_id: FakeSlack.TEAM,
        channel_id: 'C0ALERTS1',
        user_id: slackUser,
        user_name: 'sam',
        command: '/serveros',
        text,
        response_url: 'https://hooks.slack.com/commands/T0FAKE001/1/fake',
        ...extra,
    });
}

async function slackMonitor(workspace: Workspace): Promise<Monitor> {
    return workspace.monitors().create({
        name: 'Shop',
        type: 'http',
        url: 'https://shop.example.com/',
        interval_seconds: 60,
        timeout_seconds: 10,
        status: 'up',
        alerts: true,
    });
}

async function slackDown(monitor: Monitor): Promise<void> {
    for (let i = 1; i <= Monitor.CONFIRM_AFTER; i++) {
        await MonitorRunner.make().apply((await monitor.fresh('workspace'))!, ProbeResult.fail('Connection refused'));
    }
}

/** The message as Slack has it now. */
function slackMessage(slack: FakeSlack, channel = 'C0ALERTS1', index = 0): Message {
    const ts = Object.keys(slack.messages[channel] ?? {})[index] ?? null;
    expect(ts, `Nothing in ${channel}`).not.toBeNull();

    return { ...slack.messages[channel][ts!], channel, ts: ts! };
}

const lastResponse = (slack: FakeSlack): Message => slack.responses[slack.responses.length - 1].body as Message;

function slackGateway(): void {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
}

async function slackMachine(workspace: Workspace): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', environment: 'production' });
    await machine
        .forceFill({
            uid: Str.uuid(),
            last_seen_at: now(),
            inventory: {
                services: [
                    { key: 'docker:old', name: 'serveros-shop-aaaaaaaaaaaa', kind: 'app', status: 'stopped', details: { managed: 'true' } },
                    { key: 'docker:new', name: 'serveros-shop-bbbbbbbbbbbb', kind: 'app', status: 'running', details: { managed: 'true' } },
                ],
            },
        })
        .save();

    return machine;
}

async function slackDeploy(machine: Machine, commit: string, at: Carbon, state = 'succeeded'): Promise<DaemonJob> {
    const workspace = await machine.related<Workspace>('workspace');
    const job = await DaemonJob.query().create({
        id: Str.uuid(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state,
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit, domains: ['shop.example.com'] } },
        result: { commit },
    });
    await job.forceFill({ created_at: at }).save();

    return job;
}

test('with no Slack app on the install, the Slack row keeps webhook alerts and says why, and Slack’s routes aren’t there', async () => {
    FakeSlack.install();
    config({ 'services.slack_app': { client_id: null, client_secret: null, signing_secret: null } });
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    const response = await actingAs(owner).get(workspace.url('/integrations'));
    response.assertOk();
    const items = Object.fromEntries((response.inertiaProps('integrations') as Record<string, unknown>[]).map((row) => [String(row.key), row]));
    expect(items.slack.action).toStrictEqual({ label: 'Connect', alerts: true });
    expect(items.slack.note).toContain('ServerOS Slack app');

    (await actingAs(owner).get(workspace.url('/integrations/oauth/slack'))).assertRedirect(workspace.url('/integrations'));
    (await slackCommand('status')).assertNotFound();
});

test('Slack connects through OAuth v2, keeps the bot token encrypted, and connecting again updates the same account', async () => {
    FakeSlack.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);

    const items = Object.fromEntries(
        ((await actingAs(owner).get(workspace.url('/integrations'))).inertiaProps('integrations') as Record<string, unknown>[]).map((row) => [String(row.key), row]),
    ) as Record<string, Record<string, unknown>>;
    same(items.slack.action, { label: 'Connect', href: '/integrations/oauth/slack' });
    expect(items.slack.note).toBeNull();

    const go = (await actingAs(owner).get(workspace.url('/integrations/oauth/slack'))).assertRedirect();
    const to = String(go.headers.get('Location'));
    const query = parseStr(new URL(to).search.replace(/^\?/, '')) as Record<string, string>;
    expect(to.startsWith('https://slack.com/oauth/v2/authorize?')).toBe(true);
    expect(query.client_id).toBe('fake-client-id');
    expect(query.scope.split(',')).toStrictEqual(['chat:write', 'commands', 'channels:read', 'groups:read', 'users:read', 'users:read.email']);
    // route() after a request resolves against that request's root, as Laravel's UrlGenerator does in tests.
    expect(query.redirect_uri).toBe(go.request.root() + route('integrations.oauth.callback', { provider: 'slack' }, false));

    (await actingAs(owner).get('/integrations/oauth/slack/callback?' + httpBuildQuery({ code: 'wrong', state: query.state }))).assertRedirect(workspace.url('/integrations'));
    expect(await Integration.query().count()).toBe(0);

    const other = await UserFactory.new().create();
    (await actingAs(other).get('/integrations/oauth/slack/callback?' + httpBuildQuery({ code: FakeSlack.CODE, state: query.state }))).assertRedirect(route('workspaces.index'));
    expect(await Integration.query().count()).toBe(0);

    (await actingAs(owner).get('/integrations/oauth/slack/callback?' + httpBuildQuery({ code: FakeSlack.CODE, state: query.state }))).assertRedirect();
    const integration = await Integration.query().sole();
    expect(integration.provider).toBe('slack');
    expect(integration.label).toBe('Acme Slack');
    expect(integration.credential('bot_token')).toBe(FakeSlack.TOKEN);
    expect((integration.meta as Record<string, unknown>).team_id).toBe(FakeSlack.TEAM);
    expect((integration.meta as Record<string, unknown>).team_url).toBe('https://acme-fake.slack.com/');
    expect(String((await db().selectFrom('integrations').select('credentials').executeTakeFirst())?.credentials)).not.toContain(FakeSlack.TOKEN);
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'integration.connect').sole())).toContain('connected Acme Slack (Slack)');

    await integration.forceFill({ status: Integration.FAILING, last_error: 'Slack turned the app’s token down.' }).save();
    (await actingAs(owner).get('/integrations/oauth/slack/callback?' + httpBuildQuery({ code: FakeSlack.CODE, state: query.state }))).assertRedirect(
        workspace.url('/integrations/' + integration.id),
    );
    expect(await Integration.query().count()).toBe(1);
    expect((await integration.fresh())!.status).toBe(Integration.CONNECTED);
    expect(await Activity.query().where('action', 'integration.reconnect').count()).toBe(1);

    (await actingAs(owner).get('/integrations/oauth/slack/callback?error=access_denied&state=' + encodeURIComponent(query.state))).assertRedirect(workspace.url('/integrations'));
    (await actingAs(owner).post(workspace.url('/integrations/connect/slack'), { credentials: [] })).assertNotFound();

    const page = (await actingAs(owner).get(workspace.url('/integrations/' + integration.id))).assertOk();
    expect(page.getContent()).not.toContain(FakeSlack.TOKEN);
});

test('the account page lists the channels the app can see, and saving picks one per purpose', async () => {
    const slack = FakeSlack.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const integration = await slackAccount(workspace, {});

    const url = workspace.url('/integrations/' + integration.id);
    const show = await actingAs(owner).get(url);
    show.assertInertia((page) => page.where('provider.capabilities.0.key', 'channel_alerts'));
    // loadDeferredProps(fn (Assert $page) => ...): the partial reload the client makes.
    const account = (await deferredOnly(owner, url, show)).account as Record<string, Json>;
    expect(account.kind).toBe('slack');
    expect(account.alerts).toBeNull();
    expect(account.channels).toHaveLength(4);
    expect(account.channels[0].name).toBe('deploys');

    (await actingAs(owner).put(workspace.url(`/integrations/${integration.id}/channels`), { alerts: 'C0NOPE001', deploys: null })).assertSessionHasErrors('alerts');
    (await actingAs(owner).put(workspace.url(`/integrations/${integration.id}/channels`), { alerts: 'G0PRIVATE', deploys: 'C0DEPLOY1' })).assertSessionHasNoErrors().assertRedirect();

    await integration.refresh();
    const settings = integration.settings as Record<string, unknown>;
    same(settings.alerts, { id: 'G0PRIVATE', name: 'oncall' });
    same(settings.deploys, { id: 'C0DEPLOY1', name: 'deploys' });
    expect(await integration.integrationProvider().summary(integration)).toBe('Alerts to #oncall, deploys to #deploys');
    expect(await Activity.query().where('action', 'integration.routing').count()).toBe(1);

    const member = await slackMember(workspace, 'viewer');
    (await actingAs(member).put(workspace.url(`/integrations/${integration.id}/channels`), { alerts: 'C0ALERTS1' })).assertForbidden();

    (await actingAs(owner).post(workspace.url(`/integrations/${integration.id}/channels/test`))).assertSessionHas('inertia.flash_data.toast.type', 'success');
    expect(slack.posted()[0].channel).toBe('G0PRIVATE');
    expect(slack.posted()[0].text).toContain('Test from ServerOS');
});

test('a monitor going down posts Block Kit with Check now, Mute and Open, and coming back changes that message to fixed', async () => {
    const slack = FakeSlack.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await slackAccount(workspace);
    const monitor = await slackMonitor(workspace);

    await slackDown(monitor);

    expect(slack.posted()).toHaveLength(1);
    const message = slackMessage(slack);
    expect(message.text).toBe('Shop is down');
    expect(FakeSlack.text(message)).toContain('Connection refused');
    expect(FakeSlack.actionIds(message)).toStrictEqual(['serveros.check', 'serveros.mute', 'serveros.open']);
    expect(FakeSlack.button(message, 'serveros.open')!.url).toBe(workspace.url('/monitors/' + monitor.id));
    const post = await ChatPost.query().sole();
    expect(post.chat).toBe('slack');
    expect(post.state).toBe(ChatPost.OPEN);
    expect(post.integration_id).toBe(integration.id);
    expect((await SlackMessage.query().sole()).ts).toBe(message.ts);

    await MonitorRunner.make().apply((await monitor.fresh('workspace'))!, new ProbeResult(true, 120, 200));

    expect(slack.posted()).toHaveLength(1);
    expect(slack.posted('chat.update')).toHaveLength(1);
    const fixed = slackMessage(slack);
    expect(fixed.ts).toBe(message.ts);
    expect(fixed.text).toBe('Fixed: Shop is down');
    expect(FakeSlack.text(fixed)).toContain('(fixed)');
    expect(FakeSlack.actionIds(fixed)).toStrictEqual(['serveros.open']);
    expect((await post.fresh())!.state).toBe(ChatPost.RESOLVED);
});

test('a deploy failing goes to the deploys channel, not alerts, and a channel the app isn’t in fails the post with how to fix it', async () => {
    const slack = FakeSlack.install();
    const workspace = await WorkspaceFactory.new().create();
    await slackAccount(workspace, { alerts: { id: 'C0RANDOM1', name: 'random' }, deploys: { id: 'C0DEPLOY1', name: 'deploys' } });
    const machine = await slackMachine(workspace);
    const job = await slackDeploy(machine, SLACK_NEW, now(), 'failed');

    await ChatTargets.make().deliver(
        new ChatAlert(workspace, 'deploy.failed', 'shop on web-1 failed to deploy', ['The build failed.'], workspace.url('/machines/' + machine.id), true, 'Open the deploy', {
            machine: { id: machine.id, name: 'web-1' },
            service: 'shop',
            job_id: job.id,
        }),
    );
    expect(slack.posted()).toStrictEqual([]);

    await ChatTargets.make().deliver(
        new ChatAlert(workspace, 'machine.disk', 'web-1’s disk is 91% full', ['It’s nearly out of space.'], workspace.url('/machines/' + machine.id), true, 'Open the machine', {
            machine: { id: machine.id, name: 'web-1' },
        }),
    );
    const failed = await ChatPost.query().sole();
    expect(failed.state).toBe(ChatPost.FAILED);
    expect(failed.error).toContain('/invite @ServerOS');
});

test('a button press is checked against the signing secret and its time', async () => {
    const slack = FakeSlack.install();
    const workspace = await WorkspaceFactory.new().create();
    await slackAccount(workspace);
    slackKnows(slack, 'U0SAM0001', await ownerOf(workspace));
    const monitor = await slackMonitor(workspace);
    await slackDown(monitor);
    const message = slackMessage(slack);

    (await slackPress(message, 'serveros.mute', 'U0SAM0001', null, 'not-the-secret')).assertUnauthorized();
    (await slackPress(message, 'serveros.mute', 'U0SAM0001', now().subMinutes(6).getTimestamp())).assertUnauthorized();
    (await call('POST', '/api/slack/interactivity', { payload: '{}' })).assertUnauthorized();
    expect((await monitor.fresh())!.muted_until).toBeNull();

    (await slackPress(message, 'serveros.mute')).assertOk();
    expect((await monitor.fresh())!.muted_until?.isFuture()).toBe(true);
});

test('Mute runs as the Slack user’s member, found by verified email, and the message says who did it', async () => {
    const slack = FakeSlack.install();
    const workspace = await WorkspaceFactory.new().create();
    await slackAccount(workspace);
    const owner = await ownerOf(workspace);
    await owner.forceFill({ email_verified_at: now() }).save();
    slackKnows(slack, 'U0SAM0001', owner);
    const monitor = await slackMonitor(workspace);
    await slackDown(monitor);

    (await slackPress(slackMessage(slack), 'serveros.mute')).assertOk();

    expect((await monitor.fresh())!.muted_until?.between(now().addMinutes(59), now().addMinutes(61))).toBe(true);
    const identity = await ChatIdentity.query().sole();
    expect({ chat: identity.chat, external_id: identity.external_id, user_id: identity.user_id }).toStrictEqual({ chat: 'slack', external_id: 'U0SAM0001', user_id: owner.id });
    const mute = await Activity.query().where('action', 'monitor.mute').sole();
    expect(mute.user_id).toBe(owner.id);
    expect((mute.meta as Record<string, unknown>).via).toBe('slack');
    expect(mute.source).toBe('chat');
    expect((await Activity.query().where('action', 'alerts.chat_link').sole()).meta).toMatchObject({ channel: 'slack', by: 'email' });

    const updated = slackMessage(slack);
    expect(FakeSlack.text(updated)).toContain(owner.name + ': Muted Shop’s alerts for 1 h');
});

test('an unlinked Slack user gets a one-time link, and the member who opens it is who the presses run as', async () => {
    const slack = FakeSlack.install();
    const workspace = await WorkspaceFactory.new().create();
    const integration = await slackAccount(workspace);
    const admin = await slackMember(workspace, 'admin');
    slack.users.U0DANA001 = { id: 'U0DANA001', team_id: FakeSlack.TEAM, name: 'dana', deleted: false, is_bot: false, profile: { email: 'someone-else@example.com' } };
    const monitor = await slackMonitor(workspace);
    await slackDown(monitor);
    const message = slackMessage(slack);

    (await slackPress(message, 'serveros.mute', 'U0DANA001')).assertOk();
    expect((await monitor.fresh())!.muted_until).toBeNull();
    const reply = lastResponse(slack);
    expect(reply.response_type).toBe('ephemeral');
    expect(FakeSlack.text(reply)).toContain('Link your Slack account');
    const link = String(FakeSlack.button(reply, 'serveros.link')!.url);
    expect(link.startsWith(workspace.url('/integrations/' + integration.id + '/slack/link/'))).toBe(true);

    const outsider = await UserFactory.new().create();
    (await actingAs(outsider).get(link)).assertForbidden();

    (await actingAs(admin).get(link)).assertOk().assertInertia((page) => page.component('workspace/SlackLink').where('state', 'ready').where('slack.name', 'sam'));
    (await actingAs(admin).post(link)).assertRedirect(link);
    (await actingAs(admin).get(link)).assertInertia((page) => page.where('state', 'done'));
    (await actingAs(admin).post(link)).assertSessionHas('inertia.flash_data.toast.type', 'error');
    const identity = await ChatIdentity.query().sole();
    expect({ external_id: identity.external_id, user_id: identity.user_id }).toStrictEqual({ external_id: 'U0DANA001', user_id: admin.id });
    expect(((await Activity.query().where('action', 'alerts.chat_link').sole()).meta as Record<string, unknown>).by).toBe('link');

    (await slackPress(message, 'serveros.mute', 'U0DANA001')).assertOk();
    expect((await monitor.fresh())!.muted_until).not.toBeNull();
    expect((await Activity.query().where('action', 'monitor.mute').sole()).user_id).toBe(admin.id);
});

test('a member whose role can’t manage machines is told so and nothing changes', async () => {
    const slack = FakeSlack.install();
    const workspace = await WorkspaceFactory.new().create();
    await slackAccount(workspace);
    const viewer = await slackMember(workspace, 'viewer');
    slackKnows(slack, 'U0VIEW001', viewer, 'viewer');
    const monitor = await slackMonitor(workspace);
    await slackDown(monitor);

    (await slackPress(slackMessage(slack), 'serveros.mute', 'U0VIEW001')).assertOk();

    expect((await monitor.fresh())!.muted_until).toBeNull();
    expect(FakeSlack.text(lastResponse(slack))).toContain('can’t do that');
    expect(await Activity.query().where('action', 'monitor.mute').exists()).toBe(false);
    expect(slack.posted('chat.update')).toStrictEqual([]);
});

test('Check now checks the monitor as the member and notes the result on the message', async () => {
    const slack = FakeSlack.install();
    const workspace = await WorkspaceFactory.new().create();
    await slackAccount(workspace);
    const owner = await ownerOf(workspace);
    slackKnows(slack, 'U0SAM0001', owner);
    const monitor = await slackMonitor(workspace);
    await slackDown(monitor);
    const run = vi.fn(async () => {
        await monitor.checks().create({ checked_at: now(), ok: false, response_ms: null, status_code: null, error: 'Connection refused' });
        await monitor.forceFill({ last_error: 'Connection refused' }).save();
    });
    app.instance(MonitorRunner.KEY, { run });

    (await slackPress(slackMessage(slack), 'serveros.check')).assertOk();

    const text = FakeSlack.text(slackMessage(slack));
    expect(text).toContain(owner.name + ': Checking Shop now.');
    expect(text).toContain('Shop is still down: Connection refused');
    expect(run).toHaveBeenCalledTimes(1);
});

test('Restart on a service alert restarts it as the member, and the message says when it’s done', async () => {
    const slack = FakeSlack.install();
    slackGateway();
    const workspace = await WorkspaceFactory.new().create();
    await slackAccount(workspace);
    const owner = await ownerOf(workspace);
    slackKnows(slack, 'U0SAM0001', owner);
    const machine = await slackMachine(workspace);

    await ChatTargets.make().deliver(
        new ChatAlert(workspace, 'service.down', 'shop stopped on web-1', ['It exited with code 1.'], workspace.url('/machines/' + machine.id), true, 'Open the service', {
            machine: { id: machine.id, name: 'web-1' },
            service: { key: 'docker:new', name: 'shop' },
        }),
    );
    const message = slackMessage(slack);
    expect(FakeSlack.actionIds(message)).toContain('serveros.restart');
    expect(((FakeSlack.button(message, 'serveros.restart')!.text as Message).text as string)).toBe('Restart shop');

    (await slackPress(message, 'serveros.restart')).assertOk();
    const job = await DaemonJob.query().where('kind', 'service_action').sole();
    expect(job.user_id).toBe(owner.id);
    expect((job.command as Record<string, Record<string, unknown>>).job).toMatchObject({ service: 'docker:new', action: 'restart' });
    expect((await SlackMessage.query().sole()).job_id).toBe(job.id);

    await job.forceFill({ state: 'succeeded', finished_at: now() }).save();
    await app.make<SlackChat>('App\\Support\\Integrations\\Slack\\SlackChat', () => new SlackChat()).jobFinished(job);
    expect(FakeSlack.text(slackMessage(slack))).toContain('Restarted docker:new.');
    expect((await SlackMessage.query().sole()).job_id).toBeNull();
});

test('a deploy notice offers Roll back to the version before, which rolls back as the member and notes it', async () => {
    const slack = FakeSlack.install();
    slackGateway();
    const workspace = await WorkspaceFactory.new().create();
    await slackAccount(workspace);
    slackKnows(slack, 'U0SAM0001', await ownerOf(workspace));
    const machine = await slackMachine(workspace);
    await slackDeploy(machine, SLACK_OLD, now().subDay());
    const job = await slackDeploy(machine, SLACK_NEW, now().subMinute());

    await ChatTargets.make().deliver(
        new ChatAlert(workspace, ChatAlert.DEPLOY_NOTICE, 'shop on web-1 deployed', ['It took 42 s.'], workspace.url(`/machines/${machine.id}?job=${job.id}`), false, 'Open the deploy', {
            machine: { id: machine.id, name: 'web-1' },
            service: 'shop',
            job_id: job.id,
        }),
    );

    expect(slack.messages['C0ALERTS1'] ?? []).toEqual([]);
    const notice = slackMessage(slack, 'C0DEPLOY1');
    expect(FakeSlack.actionIds(notice)).toEqual(['serveros.rollback', 'serveros.open']);
    expect(((FakeSlack.button(notice, 'serveros.rollback')!.text as Message).text as string)).toBe('Roll back to aaaaaaa');
    expect((((FakeSlack.button(notice, 'serveros.rollback')!.confirm as Message).confirm as Message).text as string)).toBe('Roll back');
    expect(FakeSlack.text(notice)).toContain('`bbbbbbb`');

    (await slackPress(notice, 'serveros.rollback')).assertOk();
    const rollback = await DaemonJob.query().where('kind', 'rollback').sole();
    expect((rollback.command as Record<string, Record<string, unknown>>).job).toMatchObject({ service: 'shop', release: SLACK_OLD });
    expect(rollback.user_id).toBe(workspace.owner_id);
    expect(FakeSlack.text(slackMessage(slack, 'C0DEPLOY1'))).toContain('is rolling back to aaaaaaa');

    await rollback.forceFill({ state: 'succeeded', finished_at: now() }).save();
    await app.make<SlackChat>('App\\Support\\Integrations\\Slack\\SlackChat', () => new SlackChat()).jobFinished(rollback);
    const after = slackMessage(slack, 'C0DEPLOY1');
    expect(FakeSlack.text(after)).toContain('Rolled back to aaaaaaa.');
    expect(FakeSlack.actionIds(after)).toEqual(['serveros.open']);
});

test('/serveros answers help at once, and status and machine through response_url for linked members', async () => {
    const slack = FakeSlack.install();
    const workspace = await WorkspaceFactory.new().create();
    await slackAccount(workspace);
    slackKnows(slack, 'U0SAM0001', await ownerOf(workspace));
    await slackMachine(workspace);

    (await slackCommand('help')).assertOk().assertJsonPath('response_type', 'ephemeral');
    expect(JSON.stringify((await slackCommand('')).json())).toContain('deploy <app>');

    (await slackCommand('status')).assertOk();
    expect(FakeSlack.text(lastResponse(slack))).toContain(workspace.name);

    (await slackCommand('machine web-1')).assertOk();
    expect(FakeSlack.text(lastResponse(slack))).toContain('web-1 (production) is reporting');

    (await slackCommand('reboot everything')).assertOk();
    expect(FakeSlack.text(lastResponse(slack))).toContain('There’s no “reboot” command');

    (await slackSigned('commands', { team_id: 'T0OTHER01', user_id: 'U0SAM0001', text: 'status', response_url: 'https://hooks.slack.com/commands/x/1/y' })).assertOk();
    expect(FakeSlack.text(lastResponse(slack))).toContain('isn’t connected to a ServerOS workspace');
});

test('/serveros deploy finds the latest commit, asks first, and deploys it as the member when confirmed', async () => {
    const slack = FakeSlack.install();
    slackGateway();
    Http.fake({ 'api.github.com/repos/acme/shop': Http.response({ default_branch: 'main', private: false }), 'api.github.com/repos/acme/shop/commits/*': Http.response({ sha: SLACK_NEWEST }) });
    const workspace = await WorkspaceFactory.new().create();
    await slackAccount(workspace);
    slackKnows(slack, 'U0SAM0001', await ownerOf(workspace));
    const machine = await slackMachine(workspace);
    await slackDeploy(machine, SLACK_NEW, now().subHour());

    (await slackCommand('deploy nope')).assertOk();
    expect(FakeSlack.text(lastResponse(slack))).toContain('No app called nope');
    expect(await DaemonJob.query().where('kind', 'deploy').count()).toBe(1);

    (await slackCommand('deploy shop')).assertOk();
    const ask = lastResponse(slack);
    expect(FakeSlack.text(ask)).toContain('Deploy shop on web-1?');
    expect(FakeSlack.text(ask)).toContain('`bbbbbbb` → `ccccccc`');
    expect(FakeSlack.actionIds(ask)).toEqual(['serveros.deploy', 'serveros.cancel']);
    expect(await DaemonJob.query().where('kind', 'deploy').count()).toBe(1);

    (await slackPress(ask, 'serveros.cancel')).assertOk();
    expect(await DaemonJob.query().where('kind', 'deploy').count()).toBe(1);

    (await slackPress(ask, 'serveros.deploy')).assertOk();
    const deploy = (await DaemonJob.query().where('kind', 'deploy').latest('created_at').first())!;
    expect((deploy.command as Record<string, Record<string, unknown>>).job.commit).toBe(SLACK_NEWEST);
    expect(deploy.user_id).toBe(workspace.owner_id);
    expect(lastResponse(slack).replace_original).toBe(true);
    expect(FakeSlack.text(lastResponse(slack))).toContain('is deploying shop on web-1');

    const viewer = await slackMember(workspace, 'viewer');
    slackKnows(slack, 'U0VIEW001', viewer, 'viewer');
    (await slackCommand('deploy shop', 'U0VIEW001')).assertOk();
    expect(FakeSlack.text(lastResponse(slack))).toContain('can’t do that');
});

test('a revoked token marks the account failing, and the posts and people show on the account page', async () => {
    const slack = FakeSlack.install();
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const integration = await slackAccount(workspace);
    slackKnows(slack, 'U0SAM0001', owner);
    const monitor = await slackMonitor(workspace);
    await slackDown(monitor);
    (await slackPress(slackMessage(slack), 'serveros.mute')).assertOk();

    const url = workspace.url('/integrations/' + integration.id);
    const show = await actingAs(owner).get(url);
    show.assertInertia((page) => page);
    // loadDeferredProps(fn (Assert $page) => ...): the partial reload the client makes.
    const account = (await deferredOnly(owner, url, show)).account as Record<string, Json>;
    expect(account.people[0].member).toBe(owner.name);
    expect(account.posts[0].subject).toBe('Shop is down');
    expect(String(account.posts[0].url).startsWith('https://acme-fake.slack.com/archives/C0ALERTS1/p')).toBe(true);

    slack.failNext('chat.postMessage', 'token_revoked');
    await ChatTargets.make().deliver(new ChatAlert(workspace, 'machine.disk', 'web-1’s disk is 91% full', ['Nearly full.'], workspace.url('/machines'), true, 'Open the machine'));
    expect((await integration.fresh())!.status).toBe(Integration.FAILING);
    expect((await ChatPost.query().latest('id').first())!.state).toBe(ChatPost.FAILED);
});
