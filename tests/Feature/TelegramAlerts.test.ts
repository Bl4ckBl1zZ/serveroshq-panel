/** tests/Feature/TelegramAlertsTest.php */
import { expect, test } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { Http, type Request as ClientRequest } from '@/server/httpClient';
import { ConnectionException } from '@/server/httpClient/exceptions';
import { Log } from '@/server/log';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey } from '@tests/harness';

const TELEGRAM_TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawQ';

type Row = Record<string, unknown>;

async function telegramWorkspace(attributes: Row = {}): Promise<Workspace> {
    const owner = await UserFactory.new().create();

    return WorkspaceFactory.new().onPlan(Plan.Pro).create({ owner_id: owner.id, name: 'Acme', ...attributes });
}

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const fresh = async (workspace: Workspace) => (await workspace.fresh())!;

test('a Telegram chat is saved from the alerts dialog with its token encrypted and never sent back', async () => {
    const workspace = await telegramWorkspace();
    const owner = await ownerOf(workspace);
    const url = workspace.url() + '/monitor-alerts';

    (await actingAs(owner).withoutVite().put(url, { email: true, webhook: '', telegram_chat: '-1001234567890', telegram_token: TELEGRAM_TOKEN })).assertRedirect();

    await workspace.refresh();
    expect(workspace.alert_telegram_chat).toBe('-1001234567890');
    expect(workspace.alert_telegram_token).toBe(TELEGRAM_TOKEN);
    const raw = await db().selectFrom('workspaces').select('alert_telegram_token').where('id', '=', workspace.id).executeTakeFirst();
    expect(String((raw as Row | undefined)?.alert_telegram_token)).not.toContain('AAHdqTcv');
    expect(JSON.stringify(workspace.toArray())).not.toContain('AAHdqTcv');

    const page = await actingAs(owner).withoutVite().get(workspace.url() + '/monitors');
    page.assertInertia((p) => p.where('alerts.telegram', { chat: '-1001234567890', set: true }));
    expect(page.getContent()).not.toContain('AAHdqTcv');

    const settings = await actingAs(owner).withoutVite().get(workspace.url() + '/settings/general');
    settings.assertInertia((p) => p.where('alerts.telegram.set', true));
    expect(settings.getContent()).not.toContain('AAHdqTcv');
});

test('the token can be left out to keep it, a bad chat id is turned down, and an empty chat removes Telegram', async () => {
    const workspace = await telegramWorkspace();
    const url = workspace.url() + '/monitor-alerts';
    const owner = await ownerOf(workspace);

    (await actingAs(owner).put(url, { email: true, telegram_chat: 'my group' })).assertSessionHasErrors('telegram_chat');
    (await actingAs(owner).put(url, { email: true, telegram_chat: '@acme_alerts', telegram_token: 'nope' })).assertSessionHasErrors('telegram_token');
    (await actingAs(owner).put(url, { email: true, telegram_chat: '@acme_alerts' })).assertSessionHasErrors({ telegram_token: 'Add the bot’s token from @BotFather too.' });
    expect((await fresh(workspace)).alert_telegram_chat).toBeNull();

    (await actingAs(owner).put(url, { email: true, telegram_chat: '@acme_alerts', telegram_token: TELEGRAM_TOKEN })).assertSessionHasNoErrors();
    (await actingAs(owner).put(url, { email: true, telegram_chat: '-42', telegram_token: '' })).assertSessionHasNoErrors();
    let after = await fresh(workspace);
    expect(after.alert_telegram_chat).toBe('-42');
    expect(after.alert_telegram_token).toBe(TELEGRAM_TOKEN);

    // An older dialog that doesn't know about Telegram leaves it alone.
    (await actingAs(owner).put(url, { email: false, webhook: '' })).assertSessionHasNoErrors();
    expect((await fresh(workspace)).alert_telegram_chat).toBe('-42');

    (await actingAs(owner).put(url, { email: true, telegram_chat: '' })).assertSessionHasNoErrors();
    after = await fresh(workspace);
    expect(after.alert_telegram_chat).toBeNull();
    expect(after.alert_telegram_token).toBeNull();
});

test('alerts go to the Telegram chat, except kinds switched off', async () => {
    Notification.fake();
    Http.fake({ 'api.telegram.org/*': Http.response({ ok: true }) });
    const workspace = await telegramWorkspace({ alert_telegram_chat: '-1001234567890', alert_telegram_token: TELEGRAM_TOKEN, alert_muted: ['services'] });
    const alerts = MonitorAlerts.make();

    await alerts.notify(workspace, 'service.down', 'web stopped', ['A line.'], 'https://acme.test', true, 'Open it');
    Http.assertNothingSent();

    await alerts.notify(workspace, 'backup.failed', 'db couldn’t be backed up', ['Disk full.'], 'https://acme.test/backups', true, 'Open it');
    Http.assertSentCount(1);
    Http.assertSent(
        (r: ClientRequest) =>
            r.url() === 'https://api.telegram.org/bot' + TELEGRAM_TOKEN + '/sendMessage' &&
            r.data().chat_id === '-1001234567890' &&
            String(r.data().text).startsWith('db couldn’t be backed up: Disk full. https://acme.test/backups'),
    );
});

test('a Telegram failure is logged without the token', async () => {
    Notification.fake();
    Http.fake(() => {
        throw new ConnectionException('cURL error 6 for https://api.telegram.org/bot' + TELEGRAM_TOKEN + '/sendMessage');
    });
    const spy = Log.spy();
    const workspace = await telegramWorkspace({ alert_telegram_chat: '-1', alert_telegram_token: TELEGRAM_TOKEN });

    await MonitorAlerts.make().notify(workspace, 'backup.failed', 'Backup failed', [], 'https://acme.test', true, 'Open it');

    spy.shouldHaveReceived('warning').withArgs(
        (message: string, context: Row) => message === 'Telegram alert failed' && context.error === 'Couldn’t reach Telegram.' && !JSON.stringify(context).includes('AAHdqTcv'),
    );
});

test('a test message goes to the chat typed in, with the saved token when none is typed', async () => {
    Http.fake((r: ClientRequest) => {
        switch (r.data().chat_id) {
            case '-1':
                return Http.response({ ok: true });
            case '-2':
                return Http.response({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }, 400);
            default:
                return Http.response({ ok: false, description: 'Unauthorized' }, 401);
        }
    });
    const workspace = await telegramWorkspace({ alert_telegram_chat: '-1', alert_telegram_token: TELEGRAM_TOKEN });
    const url = workspace.url() + '/monitor-alerts/test';
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(url, { channel: 'telegram', telegram_chat: '-1' })).assertOk().assertExactJson({ ok: true, error: null });
    Http.assertSent((r: ClientRequest) => r.url().includes(TELEGRAM_TOKEN) && String(r.data().text).includes('alerts for Acme will arrive here'));

    (await actingAs(owner).postJson(url, { channel: 'telegram', telegram_chat: '-2' })).assertJson({ ok: false, error: 'Telegram couldn’t find that chat. Add the bot to the group or channel first, or send the bot a message.' });
    (await actingAs(owner).postJson(url, { channel: 'telegram', telegram_chat: '-3', telegram_token: '999:' + 'x'.repeat(35) })).assertJson({ ok: false, error: 'Telegram didn’t accept the bot token.' });
    (await actingAs(owner).postJson(url, { channel: 'telegram', telegram_chat: 'group' })).assertUnprocessable().assertJsonValidationErrors('telegram_chat');

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    (await actingAs(viewer).postJson(url, { channel: 'telegram', telegram_chat: '-1' })).assertForbidden();
});

test('MCP sets Telegram, never answers with the token, and sends a test to it', async () => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\MonitorTools'] });
    Http.fake({ 'api.telegram.org/*': Http.response({ ok: true }) });
    const workspace = await telegramWorkspace();
    const key = await mcpKey(workspace);

    expect((await mcpCall(workspace, key, 'update_alert_settings', { telegram_chat: '-100' })).text).toContain('Add the bot’s token from @BotFather too.');
    expect((await mcpCall(workspace, key, 'update_alert_settings', { telegram_chat: 'not a chat', telegram_token: TELEGRAM_TOKEN })).text).toContain('A chat id is a number');

    const saved = await mcpCall(workspace, key, 'update_alert_settings', { telegram_chat: '-100', telegram_token: TELEGRAM_TOKEN });
    expect(saved.error).toBe(false);
    expect((saved.data as Row).telegram).toEqual({ set: true, chat: '-100' });
    expect(saved.text).not.toContain('AAHdqTcv');
    expect((await fresh(workspace)).alert_telegram_token).toBe(TELEGRAM_TOKEN);

    const read = await mcpCall(workspace, key, 'get_alert_settings');
    expect((read.data as Row).telegram).toEqual({ set: true, chat: '-100' });
    expect(read.text).not.toContain('AAHdqTcv');

    const sent = await mcpCall(workspace, key, 'send_test_alert', { channel: 'telegram' });
    const data = sent.data as Row;
    expect(data.ok).toBe(true);
    expect(data.channel).toBe('telegram');
    expect(data.chat).toBe('-100');
    expect(sent.text).not.toContain('AAHdqTcv');
    Http.assertSent((r: ClientRequest) => r.data().chat_id === '-100');

    const logged = await db().selectFrom('mcp_tool_calls').select('arguments').execute();
    expect(logged.map((row) => String((row as Row).arguments)).join(' ')).not.toContain('AAHdqTcv');

    await mcpCall(workspace, key, 'update_alert_settings', { telegram_chat: '' });
    const after = await fresh(workspace);
    expect(after.alert_telegram_chat).toBeNull();
    expect(after.alert_telegram_token).toBeNull();
});
