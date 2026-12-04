/** tests/Feature/Integrations/TelegramBotTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import { ChatIdentity } from '@/server/models/ChatIdentity';
import { ChatPost } from '@/server/models/ChatPost';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import { TelegramBot } from '@/server/models/TelegramBot';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications/NotificationManager';
import { ChatLinks } from '@/server/support/Integrations/Chat/ChatLinks';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';
import { MonitorRunner } from '@/server/support/Monitors/MonitorRunner';
import { ProbeResult } from '@/server/support/Monitors/ProbeResult';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, postJson, type TestResponse } from '@tests/harness';
import { FakeTelegram } from '@tests/Support/FakeTelegram';

beforeEach(() => {
    Notification.fake();
    config({ 'app.url': 'https://panel.serveros-test.com' });
});

async function tgWorkspace(attributes: Record<string, unknown> = {}): Promise<Workspace> {
    return WorkspaceFactory.new()
        .onPlan(Plan.Pro)
        .for(await UserFactory.new().create({ name: 'Dana' }), 'owner')
        .create({ name: 'Acme', ...attributes });
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

/** A workspace whose bot answers, as it is once its token is saved. */
async function tgBot(telegram: FakeTelegram, chat = '-1001234567890'): Promise<Workspace> {
    const workspace = await tgWorkspace();
    (await actingAs(await ownerOf(workspace)).put(workspace.url('/monitor-alerts'), { email: false, telegram_chat: chat, telegram_token: FakeTelegram.TOKEN })).assertSessionHasNoErrors();
    telegram.calls = [];

    return (await workspace.fresh())!;
}

let updateId = 1000;

async function tgUpdate(workspace: Workspace, update: Json, secret: string | null = null): Promise<TestResponse> {
    const bot = await TelegramBot.query().where('workspace_id', workspace.id).sole();
    updateId++;

    return postJson('/api/telegram/' + bot.hook, { update_id: updateId, ...update }, { 'X-Telegram-Bot-Api-Secret-Token': secret ?? bot.secret });
}

function tgMessage(text: string, from = 555, chat: string | number = -1001234567890, type = 'supergroup'): Json {
    return { message: { message_id: 7, text, chat: { id: chat, type }, from: { id: from, first_name: 'Dana', username: 'dana' } } };
}

function tgPress(data: string, from = 555): Json {
    return { callback_query: { id: 'cb-' + Str.random(6), data, from: { id: from, first_name: 'Dana' }, message: { message_id: 100, chat: { id: -1001234567890 } } } };
}

async function tgLink(workspace: Workspace, user: User, from = 555): Promise<void> {
    await ChatIdentity.query().create({ workspace_id: workspace.id, user_id: user.id, chat: 'telegram', external_id: String(from), external_name: '@dana' });
}

async function tgMachine(workspace: Workspace, services: Json[] = []): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', environment: 'production' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services } }).save();

    return machine;
}

async function tgMonitor(workspace: Workspace, overrides: Json = {}): Promise<Monitor> {
    return (await workspace.monitors().create({ name: 'Shop', type: 'http', url: 'https://shop.example.com/', interval_seconds: 60, timeout_seconds: 10, status: 'up', alerts: true, ...overrides })) as Monitor;
}

async function freshMonitor(monitor: Monitor): Promise<Monitor> {
    return (await monitor.fresh())!;
}

test('saving the bot token sets its webhook with a secret and lists its commands, and the secret never reaches the page', async () => {
    const telegram = FakeTelegram.install();
    const workspace = await tgWorkspace();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(workspace.url('/monitor-alerts'), { email: true, telegram_chat: '-1001234567890', telegram_token: FakeTelegram.TOKEN })).assertSessionHasNoErrors();

    const bot = await TelegramBot.query().sole();
    const webhook = telegram.webhook as Json;
    expect(telegram.methods()).toEqual(['getMe', 'setWebhook', 'setMyCommands']);
    expect(bot.state).toBe(TelegramBot.ON);
    expect(bot.username).toBe(FakeTelegram.USERNAME);
    expect(webhook.url).toBe('https://panel.serveros-test.com/api/telegram/' + bot.hook);
    expect(webhook.secret_token).toBe(bot.secret);
    expect(String(bot.secret).length).toBe(48);
    expect(webhook.allowed_updates).toEqual(['message', 'callback_query']);
    expect(telegram.commands.map((c) => (c as Json).command)).toEqual(['status', 'machine', 'checknow', 'mute', 'link', 'help']);

    const page = (await actingAs(owner).get(workspace.url('/monitors'))).assertInertia((p) =>
        p.where('alerts.telegramBot', { state: 'on', username: FakeTelegram.USERNAME, error: null }),
    );
    expect(page.getContent()).not.toContain(bot.secret);
    expect(page.getContent()).not.toContain('fake-telegram-token');

    // Saving again with the same token doesn't call Telegram; removing it takes the webhook off.
    telegram.calls = [];
    (await actingAs(owner).put(workspace.url('/monitor-alerts'), { email: false })).assertSessionHasNoErrors();
    expect(telegram.calls).toEqual([]);
    (await actingAs(owner).put(workspace.url('/monitor-alerts'), { email: true, telegram_chat: '' })).assertSessionHasNoErrors();
    expect(telegram.methods()).toEqual(['deleteWebhook']);
    expect(await TelegramBot.query().count()).toBe(0);
});

test('a panel Telegram can’t reach keeps plain alerts and says why, and a refused webhook is shown', async () => {
    const telegram = FakeTelegram.install();
    config({ 'app.url': 'https://serveros.test' });
    const workspace = await tgWorkspace();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(workspace.url('/monitor-alerts'), { email: true, telegram_chat: '-1', telegram_token: FakeTelegram.TOKEN })).assertSessionHasNoErrors();
    expect(telegram.calls).toEqual([]);
    expect((await TelegramBot.query().sole()).state).toBe(TelegramBot.UNREACHABLE);
    expect((await TelegramBot.query().sole()).error).toContain('public https address');

    config({ 'app.url': 'https://panel.serveros-test.com' });
    telegram.failNext('setWebhook', 400, 'Bad Request: bad webhook: HTTPS url must be provided for webhook');
    (await actingAs(owner).put(workspace.url('/monitor-alerts'), { email: true })).assertSessionHasNoErrors();
    expect((await TelegramBot.query().sole()).state).toBe(TelegramBot.FAILED);
    expect((await TelegramBot.query().sole()).error).toBe('Telegram can’t send updates to this panel’s address. It needs a public https address.');
});

test('the webhook turns away updates without the right secret, and reads each update once', async () => {
    const telegram = FakeTelegram.install();
    await tgBot(telegram);
    const bot = await TelegramBot.query().sole();

    (await postJson('/api/telegram/' + bot.hook, { update_id: 1, ...tgMessage('/help') })).assertUnauthorized();
    (await postJson('/api/telegram/' + bot.hook, { update_id: 1, ...tgMessage('/help') }, { 'X-Telegram-Bot-Api-Secret-Token': 'wrong' })).assertUnauthorized();
    (await postJson('/api/telegram/' + crypto.randomUUID(), { update_id: 1, ...tgMessage('/help') }, { 'X-Telegram-Bot-Api-Secret-Token': bot.secret })).assertUnauthorized();
    expect(telegram.calls).toEqual([]);

    const headers = { 'X-Telegram-Bot-Api-Secret-Token': bot.secret };
    (await postJson('/api/telegram/' + bot.hook, { update_id: 50, ...tgMessage('/help') }, headers)).assertOk().assertJson({ ok: true });
    (await postJson('/api/telegram/' + bot.hook, { update_id: 50, ...tgMessage('/help') }, headers)).assertOk().assertJson({ duplicate: true });
    expect(telegram.sent('sendMessage')).toHaveLength(1);
    expect((telegram.sent('sendMessage')[0] as Json).text).toContain('/checknow <monitor>');
});

test('/status and /machine answer in the alert chat and to linked members, and nobody else', async () => {
    const telegram = FakeTelegram.install();
    const workspace = await tgBot(telegram);
    await tgMachine(workspace, [{ key: 'docker:web', name: 'web', status: 'running', details: { managed: 'true' } }]);
    const offline = await MachineFactory.new().for(workspace).create({ name: 'db-1' });
    await offline.forceFill({ uid: crypto.randomUUID(), last_seen_at: now().subHour() }).save();
    await tgMonitor(workspace, { status: 'down', last_error: 'Connection refused' });

    (await tgUpdate(workspace, tgMessage('/status@' + FakeTelegram.USERNAME))).assertOk();
    const reply = telegram.sent('sendMessage')[0] as Json;
    expect(reply.chat_id).toBe('-1001234567890');
    expect(reply.text).toContain('Acme: 1 of 2 machines reporting');
    expect(reply.text).toContain('db-1 stopped reporting');
    expect(reply.text).toContain('Shop is down: Connection refused');
    expect(reply.reply_parameters.message_id).toBe(7);

    telegram.calls = [];
    (await tgUpdate(workspace, tgMessage('/machine web-1'))).assertOk();
    expect((telegram.sent('sendMessage')[0] as Json).text).toContain('web-1 (production) is reporting.');
    expect((telegram.sent('sendMessage')[0] as Json).text).toContain('1 service, none down');

    // Another bot's command in the group is left alone.
    telegram.calls = [];
    (await tgUpdate(workspace, tgMessage('/status@someone_else_bot'))).assertOk();
    expect(telegram.calls).toEqual([]);

    // A private chat with someone who hasn't linked: no workspace data.
    (await tgUpdate(workspace, tgMessage('/status', 777, 777, 'private'))).assertOk();
    expect((telegram.sent('sendMessage')[0] as Json).text).toContain('doesn’t get alerts from ServerOS');
    expect((telegram.sent('sendMessage')[0] as Json).text).not.toContain('db-1');

    await tgLink(workspace, await ownerOf(workspace), 777);
    telegram.calls = [];
    (await tgUpdate(workspace, tgMessage('/status', 777, 777, 'private'))).assertOk();
    expect((telegram.sent('sendMessage')[0] as Json).text).toContain('db-1 stopped reporting');
});

test('a one-time code from the profile links a Telegram account, once, and only in its workspace', async () => {
    const telegram = FakeTelegram.install();
    const workspace = await tgBot(telegram);
    const other = await tgBot(telegram);
    const admin = await UserFactory.new().create({ name: 'Ada' });
    await workspace.members().attach(admin, { role: 'admin' });

    const made = (await actingAs(admin).postJson(workspace.url('/settings/chat-accounts/telegram'))).assertOk().assertHeader('Cache-Control', 'no-store, private').json() as { code: string; link: string };
    expect(made.code).toMatch(/^[A-Z2-9]{8}$/);
    expect(made.link).toBe('https://t.me/' + FakeTelegram.USERNAME + '?start=' + made.code);

    (await tgUpdate(other, tgMessage('/link ' + made.code, 901))).assertOk();
    expect(await ChatIdentity.query().count()).toBe(0);

    (await tgUpdate(workspace, tgMessage('/start ' + made.code, 901, 901, 'private'))).assertOk();
    const identity = await ChatIdentity.query().sole();
    expect(identity.user_id).toBe(admin.id);
    expect(identity.external_id).toBe('901');
    expect(identity.external_name).toBe('@dana');
    expect((telegram.sent('sendMessage').at(-1) as Json).text).toBe('Linked to Ada in Acme. The buttons on alerts now work for you, as far as your role allows.');
    expect((await Activity.query().where('action', 'alerts.chat_link').sole()).user_id).toBe(admin.id);

    (await tgUpdate(workspace, tgMessage('/link ' + made.code, 902))).assertOk();
    expect(await ChatIdentity.query().count()).toBe(1);
    expect(String((telegram.sent('sendMessage').at(-1) as Json).text)).toContain('That code didn’t work');

    (await actingAs(admin).get(workspace.url('/settings/profile'))).assertInertia((p) =>
        p.where('chatAccounts.0.chat', 'telegram').where('chatAccounts.0.ready', true).where('chatAccounts.0.linked.name', '@dana'),
    );
    (await actingAs(admin).delete(workspace.url('/settings/chat-accounts/telegram'))).assertRedirect();
    expect(await ChatIdentity.query().count()).toBe(0);
    expect(await Activity.query().where('action', 'alerts.chat_unlink').exists()).toBe(true);
});

test('alerts get buttons once the bot answers, and the alert that it’s back edits the same message', async () => {
    const telegram = FakeTelegram.install();
    const workspace = await tgBot(telegram);
    const monitor = await tgMonitor(workspace);

    for (let i = 0; i < Monitor.CONFIRM_AFTER; i++) {
        await MonitorRunner.make().apply(await freshMonitor(monitor), ProbeResult.fail('Connection refused'));
    }
    const post = await ChatPost.query().sole();
    const sent = telegram.sent('sendMessage') as Json[];
    expect(sent).toHaveLength(1);
    expect(sent[0].text.startsWith('Shop is down: https://shop.example.com/')).toBe(true);
    expect(sent[0].reply_markup.inline_keyboard[0]).toEqual([
        { text: 'Check now', callback_data: 'check:' + post.id },
        { text: 'Mute 1 hour', callback_data: 'mute:' + post.id },
    ]);
    expect(sent[0].reply_markup.inline_keyboard[1][0].url).toBe(workspace.url('/monitors/' + monitor.id));
    expect(post.state).toBe(ChatPost.OPEN);
    expect(post.thread).toBe('monitor:' + monitor.id);
    expect(post.message_id).toBe('100');

    await MonitorRunner.make().apply(await freshMonitor(monitor), new ProbeResult(true, 120, 200));

    expect(telegram.sent('sendMessage')).toHaveLength(1);
    expect(telegram.sent('editMessageText')).toHaveLength(1);
    expect(String((telegram.messages[100] as Json).text).startsWith('Shop is back up: https://shop.example.com/')).toBe(true);
    expect((telegram.messages[100] as Json).text).toContain('Earlier: Shop is down.');
    expect((telegram.messages[100] as Json).reply_markup.inline_keyboard).toHaveLength(1);
    expect((await post.fresh())!.state).toBe(ChatPost.RESOLVED);

    // A message that can't be edited any more: the recovery is posted as a new one.
    for (let i = 0; i < Monitor.CONFIRM_AFTER; i++) {
        await MonitorRunner.make().apply(await freshMonitor(monitor), ProbeResult.fail('Connection refused'));
    }
    telegram.failNext('editMessageText', 400, 'Bad Request: message to edit not found');
    await MonitorRunner.make().apply(await freshMonitor(monitor), new ProbeResult(true, 120, 200));
    expect(telegram.sent('sendMessage')).toHaveLength(3);
});

test('alert buttons refuse people who haven’t linked or whose role can’t, and run as the linked member', async () => {
    const telegram = FakeTelegram.install();
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    const workspace = await tgBot(telegram);
    const owner = await ownerOf(workspace);
    const machine = await tgMachine(workspace, [{ key: 'docker:web', name: 'web', status: 'stopped', details: { managed: 'true' } }]);
    const monitor = await tgMonitor(workspace);
    await MonitorAlerts.make().notify(workspace, 'service.down', 'web stopped on web-1', ['It stopped.'], workspace.url('/machines/' + machine.id), true, 'Open the service', {
        machine: { id: machine.id, name: 'web-1' },
        service: { key: 'docker:web', name: 'web' },
    });
    await MonitorAlerts.make().notify(workspace, 'monitor.down', 'Shop is down', ['Refused.'], workspace.url('/monitors/' + monitor.id), true, 'Open the monitor', {
        monitor: { id: monitor.id, name: 'Shop' },
    });
    const [restart, mute] = await ChatPost.query().orderBy('id').get();
    expect((telegram.sent('sendMessage')[0] as Json).reply_markup.inline_keyboard[0]).toEqual([{ text: 'Restart web', callback_data: 'restart:' + restart.id }]);
    telegram.calls = [];

    (await tgUpdate(workspace, tgPress('mute:' + mute.id))).assertOk();
    const answer = telegram.sent('answerCallbackQuery')[0] as Json;
    expect(answer.show_alert).toBe(true);
    expect(answer.text).toContain('Link your account first');
    expect((await freshMonitor(monitor)).muted_until).toBeNull();

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    await tgLink(workspace, viewer);
    telegram.calls = [];
    (await tgUpdate(workspace, tgPress('mute:' + mute.id))).assertOk();
    expect((telegram.sent('answerCallbackQuery')[0] as Json).text).toContain('can’t do that');
    expect((await freshMonitor(monitor)).muted_until).toBeNull();

    await ChatIdentity.query().delete();
    await tgLink(workspace, owner);
    telegram.calls = [];
    (await tgUpdate(workspace, tgPress('mute:' + mute.id))).assertOk();
    expect((await freshMonitor(monitor)).muted_until?.isFuture()).toBe(true);
    expect((telegram.sent('answerCallbackQuery')[0] as Json).show_alert).toBe(false);
    expect((telegram.sent('answerCallbackQuery')[0] as Json).text).toBe('Muted Shop’s alerts for 1 h 0 min. It’s still checked.');
    expect((telegram.sent('sendMessage')[0] as Json).text).toBe('Dana: Muted Shop’s alerts for 1 h 0 min. It’s still checked.');
    const activity = await Activity.query().where('action', 'monitor.mute').sole();
    expect(activity.user_id).toBe(owner.id);
    expect(activity.meta).toMatchObject({ minutes: 60, via: 'telegram' });

    (await tgUpdate(workspace, tgPress('restart:' + restart.id))).assertOk();
    const job = await DaemonJob.query().sole();
    expect(job.kind).toBe('service_action');
    expect((job.command as Json).job).toStrictEqual({ type: 'service_action', service: 'docker:web', action: 'restart' });
    expect(job.user_id).toBe(owner.id);
    expect(((await Activity.query().where('action', 'service.restart').sole()).meta as Json | null)?.via ?? null).toBe('telegram');

    // A button from another workspace's message does nothing.
    const foreign = await ChatPost.query().create({ workspace_id: (await tgWorkspace()).id, chat: 'telegram', destination: '-1', event: 'monitor.down', subject: 'x', state: 'open' });
    telegram.calls = [];
    (await tgUpdate(workspace, tgPress('mute:' + foreign.id))).assertOk();
    expect((telegram.sent('answerCallbackQuery')[0] as Json).text).toContain('doesn’t work any more');
});

test('/checknow and /mute find the monitor by name and run as the linked member', async () => {
    const telegram = FakeTelegram.install();
    const workspace = await tgBot(telegram);
    const monitor = await tgMonitor(workspace);
    const ran: number[] = [];
    app.instance(MonitorRunner.KEY, {
        run: async (monitors: Monitor[]) => {
            for (const m of monitors) {
                ran.push(m.id);
                await m.checks().create({ checked_at: now(), ok: true, response_ms: 87, status_code: 200 });
            }
        },
    });

    (await tgUpdate(workspace, tgMessage('/checknow shop'))).assertOk();
    expect(ran).toEqual([]);
    expect((telegram.sent('sendMessage')[0] as Json).text).toContain('Link your account first');

    await tgLink(workspace, await ownerOf(workspace));
    telegram.calls = [];
    (await tgUpdate(workspace, tgMessage('/checknow shop'))).assertOk();
    expect(ran).toEqual([monitor.id]);
    expect((telegram.sent('sendMessage') as Json[]).map((m) => m.text)).toEqual(['Checking Shop now.', 'Shop is up (87 ms).']);

    telegram.calls = [];
    (await tgUpdate(workspace, tgMessage('/mute Shop 2h'))).assertOk();
    expect((telegram.sent('sendMessage')[0] as Json).text).toBe('Muted Shop’s alerts for 2 h 0 min. It’s still checked.');
    expect(Math.round(now().diffInMinutes((await freshMonitor(monitor)).muted_until!))).toBe(120);

    telegram.calls = [];
    (await tgUpdate(workspace, tgMessage('/checknow nope'))).assertOk();
    expect((telegram.sent('sendMessage')[0] as Json).text).toBe('No monitor called “nope” in Acme.');
});

test('a link code is refused after too many wrong guesses', async () => {
    const workspace = await tgWorkspace();
    for (let i = 1; i <= 10; i++) {
        expect(await ChatLinks.redeem('telegram', workspace, 'AAAAAAAA', '42', null)).toBeNull();
    }
    const owner = (await workspace.related<User>('owner'))!;
    const { code } = await ChatLinks.make(workspace, owner, 'telegram');
    expect(await ChatLinks.redeem('telegram', workspace, code, '42', null)).toBeNull();
    expect((await ChatLinks.redeem('telegram', workspace, code, '43', null))?.id).toBe(owner.id);
});
