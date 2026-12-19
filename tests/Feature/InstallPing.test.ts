/** tests/Feature/InstallPingTest.php */
import { AppInstall } from '@/server/models/AppInstall';
import { expect, test } from 'vitest';
import { Artisan, artisan } from '@/server/console/kernel';
import { buildSchedule, type ScheduledEvent } from '@/server/console/schedule';
import { db } from '@/server/db';
import { type ClientRequest, ConnectionException, Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { config as readConfig } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { Log } from '@/server/log';
import { InvalidArgumentException } from '@/server/models/exceptions';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { extensions } from '@/server/support/Extensions/Extensions';
import { InstallPing } from '@/server/support/InstallPing';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, pestTest } from '@tests/harness';

async function installPingEvent(): Promise<ScheduledEvent | null> {
    return (await buildSchedule()).events().find((event) => String(event.command).includes('install:ping')) ?? null;
}

async function installPingShown(): Promise<[string, Record<string, unknown>]> {
    await Artisan.call('install:ping', { '--show': true });
    const output = Artisan.output();
    const json = output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1);

    return [output, JSON.parse(json) as Record<string, unknown>];
}

test('serveros.com never schedules the install ping', async () => {
    expect((await buildSchedule()).events().some((event) => String(event.command).includes('install:ping'))).toBe(false);

    expect(await installPingEvent()).toBeNull();
});

test('a self-hosted install sends it once a day at its own minute, unless telemetry is off', async () => {
    config({ 'serveros.edition': 'self-hosted' });

    const event = await installPingEvent();
    const [hour, minute] = (await InstallPing.dailyAt()).split(':').map((part) => Number.parseInt(part, 10));

    expect(event).not.toBeNull();
    expect(event!.expression).toBe(`${minute} ${hour} * * *`);
    expect(event!.withoutOverlappingFlag).toBe(true);
});

test('SERVEROS_TELEMETRY=false keeps it off the schedule', async () => {
    config({ 'serveros.edition': 'self-hosted', 'serveros.telemetry.enabled': false });

    expect(await installPingEvent()).toBeNull();
});

test('the minute comes from the install id, so installs spread out', async () => {
    const id = await InstallPing.installId();
    const at = await InstallPing.dailyAt();

    expect(at).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
    expect(await InstallPing.dailyAt()).toBe(at);

    await db().updateTable('install_identity').set({ install_id: '00000000-0000-4000-8000-000000000000' } as never).execute();
    expect(await InstallPing.installId()).not.toBe(id);

    const minutes: string[] = [];
    for (let i = 1; i <= 40; i++) {
        await db().updateTable('install_identity').set({ install_id: Str.uuid() } as never).execute();
        minutes.push(await InstallPing.dailyAt());
    }
    expect(new Set(minutes).size).toBeGreaterThan(30);
});

test('the install id is made once and kept in the database', async () => {
    const id = await InstallPing.installId();
    const rows = async () => Number((await db().selectFrom('install_identity').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);

    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(await InstallPing.installId()).toBe(id);
    expect(await rows()).toBe(1);

    await db().deleteFrom('install_identity').execute();
    const fresh = await InstallPing.installId();
    expect(fresh).not.toBe(id);
    expect(await InstallPing.installId()).toBe(fresh);
});

test('it sends only the allowed fields, as plain counts', async () => {
    config({ 'serveros.edition': 'self-hosted' });
    const workspace = await WorkspaceFactory.new().create();
    await UserFactory.new().count(2).create();
    await MachineFactory.new().for(workspace).create({ last_seen_at: now().subDay() });
    await MachineFactory.new().for(workspace).create({ last_seen_at: now().subDays(8) });
    await MachineFactory.new().for(workspace).create({ last_seen_at: null });

    const payload = await InstallPing.payload();

    expect(Object.keys(payload)).toStrictEqual([...InstallPing.FIELDS]);
    expect(payload).toStrictEqual({
        install_id: await InstallPing.installId(),
        version: 'dev',
        edition: 'self-hosted',
        licensed: false,
        workspaces: await Workspace.query().count(),
        users: await User.query().count(),
        machines: 3,
        active_machines: 1,
        apps: {},
    });

    const sent = JSON.stringify(payload);
    for (const secret of [workspace.name, workspace.slug, (await workspace.owner())!.email, readConfig('app.url'), readConfig('app.domain')]) {
        expect(sent).not.toContain(String(secret ?? ''));
    }
});

test('the install ping counts only catalog app deployments', async () => {
    const machine = await MachineFactory.new().create();
    for (const template of ['postgres', 'postgres', 'redis', 'acme-private-app']) {
        await AppInstall.record(machine, null, template, null, 'panel');
    }
    expect((await InstallPing.payload()).apps).toEqual({ postgres: 2, redis: 1 });
    expect(() => extensions().addInstallStat('apps', () => 1)).toThrow(InvalidArgumentException);
});

test('--show prints exactly what would be sent, and sends nothing', async () => {
    config({ 'serveros.edition': 'self-hosted' });
    Http.fake();
    await WorkspaceFactory.new().create();

    const [output, shown] = await installPingShown();

    expect(shown).toStrictEqual(await InstallPing.payload());
    expect(output).toContain('https://serveros.com/api/installs/ping');
    expect(output).toContain('Sent once a day at ' + (await InstallPing.dailyAt()));

    Http.assertNothingSent();
});

test('install:ping sends the payload as JSON to serveros.com', async () => {
    config({ 'serveros.edition': 'self-hosted' });
    Http.fake({ 'serveros.com/*': Http.response(null, 204) });

    await artisan('install:ping').expectsOutput('Sent.').assertSuccessful();

    Http.assertSentCount(1);
    const payload = await InstallPing.payload();
    Http.assertSent(
        (request: ClientRequest) =>
            request.method() === 'POST' &&
            request.url() === InstallPing.DEFAULT_URL &&
            JSON.stringify(request.data()) === JSON.stringify(payload) &&
            JSON.stringify(request.header('User-Agent')) === JSON.stringify(['ServerOS install ping']),
    );
});

test('the address can be changed', async () => {
    config({ 'serveros.edition': 'self-hosted', 'serveros.telemetry.url': 'https://telemetry.example.test/ping' });
    Http.fake();

    await artisan('install:ping').assertSuccessful();

    Http.assertSent((request: ClientRequest) => request.url() === 'https://telemetry.example.test/ping');
});

test('serveros.com, or an install with telemetry off, sends nothing even when asked', async () => {
    Http.fake();

    await artisan('install:ping').expectsOutputToContain('Only self-hosted installs').assertSuccessful();

    config({ 'serveros.edition': 'self-hosted', 'serveros.telemetry.enabled': false });
    await artisan('install:ping').expectsOutputToContain('SERVEROS_TELEMETRY=false').assertSuccessful();

    Http.assertNothingSent();
});

pestTest(
    'a ping that fails is logged and never fails anything',
    {
        unreachable: [
            () => () => {
                throw new ConnectionException('Connection timed out');
            },
            'Connection timed out',
        ],
        'an error': [() => () => Http.response('down', 503), 'answered 503'],
    } as Record<string, [() => () => unknown, string]>,
    async (answer, error) => {
        config({ 'serveros.edition': 'self-hosted' });
        const spy = Log.spy();
        Http.fake(answer() as never);

        await artisan('install:ping').expectsOutputToContain(error).assertSuccessful();
        expect(await InstallPing.send()).toContain(error);

        spy.shouldHaveReceived('warning')
            .withArgs((message: string) => message.startsWith('Install ping:') && message.includes(error))
            .twice();
    },
);

test('packages add numbers or yes/no answers, and nothing else', async () => {
    const ext = extensions();
    ext.addInstallStat('licensed', () => true);
    ext.addInstallStat('sso_workspaces', () => 2);
    ext.addInstallStat('negative', () => -1);
    ext.addInstallStat('words', () => 'acme.example.com' as never);
    ext.addInstallStat('broken', () => {
        throw new Error('nope');
    });

    const payload = await InstallPing.payload();

    expect(payload.licensed).toBe(true);
    expect(payload.sso_workspaces).toBe(2);
    expect(payload).not.toHaveProperty('negative');
    expect(payload).not.toHaveProperty('words');
    expect(payload).not.toHaveProperty('broken');
    expect(Object.keys(payload)).toStrictEqual([...InstallPing.FIELDS, 'sso_workspaces']);

    expect(() => ext.addInstallStat('machines', () => 1)).toThrow(InvalidArgumentException);
    expect(() => ext.addInstallStat('Host Name', () => 1)).toThrow(InvalidArgumentException);
});
