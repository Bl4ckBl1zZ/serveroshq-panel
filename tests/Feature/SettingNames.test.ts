/** tests/Feature/SettingNamesTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Scopes } from '@/server/mcp/Scopes';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ImageDeploy } from '@/server/support/Deploys/ImageDeploy';
import { SettingNames } from '@/server/support/Deploys/SettingNames';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, pestTest } from '@tests/harness';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function settingNamesSetup(): Promise<[Workspace, Machine, User, string]> {
    config({
        'serveros.coming_soon': false,
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'services.github.token': null,
    });
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.github.com/repos/acme/shop': Http.response({ default_branch: 'main' }),
        'api.github.com/repos/acme/shop/commits/*': Http.response({ sha: 'c'.repeat(40) }),
        '*': Http.response(null, 404),
    } as never);
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '10.0.0.5' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: '0.1.1-pre.51', facts: { docker_version: '27.1' }, inventory: { services: [] } }).save();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'member' });

    return [workspace, machine, member, await mcpKey(workspace, member, [Scopes.READ, Scopes.WRITE])];
}

async function settingNamesApp(workspace: Workspace, machine: Machine, settings: Record<string, string> = {}, state = 'succeeded'): Promise<DaemonJob> {
    return (await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, user_id: workspace.owner_id, kind: 'deploy', service: 'shop', state,
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'c'.repeat(40), dockerfile: 'Dockerfile', port: 3000,
            env: { PORT: '3000', ...settings }, build: { method: 'dockerfile', args: settings }, domains: [] } },
    })) as DaemonJob;
}

/** The deploy jobs that went to the gateway. */
function settingNamesSent(): Row[] {
    return Http.recorded()
        .filter(([request]) => request.url().includes('127.0.0.1:8090'))
        .map(([request]) => (request.data() as Row).job ?? (request.data() as Row).command?.job ?? [])
        .filter((job: unknown) => typeof job === 'object' && job !== null && (job as Row).type === 'deploy');
}

const queuedEnv = async (): Promise<Row> => (((await DaemonJob.query().where('state', 'queued').sole()) as DaemonJob).command as Row).job.env as Row;

pestTest('names every program reads are not settings, and a container runtime’s own are', [
    ['LD_PRELOAD', true], ['LD_LIBRARY_PATH', true], ['LD_AUDIT', true], ['GCONV_PATH', true], ['GLIBC_TUNABLES', true],
    ['MALLOC_TRACE', true], ['HOSTALIASES', true], ['RES_OPTIONS', true], ['LOCPATH', true], ['NLSPATH', true],
    ['DBUS_SYSTEM_BUS_ADDRESS', true], ['SYSTEMD_LOG_LEVEL', true], ['BASH_ENV', true], ['IFS', true],
    ['NODE_OPTIONS', false], ['PYTHONPATH', false], ['RUBYOPT', false], ['PATH', false], ['ENV', false],
    ['MALLOC_ARENA_MAX', false], ['LDAP_URL', false], ['DATABASE_URL', false], ['ld_preload', false],
] as [string, boolean][], (name: string, refused: boolean) => {
    expect(SettingNames.refused(name)).toBe(refused);
});

test('update_app_settings refuses a loader name and queues nothing', async () => {
    const [workspace, machine, , key] = await settingNamesSetup();
    await settingNamesApp(workspace, machine);

    for (const [name, value] of Object.entries({ LD_PRELOAD: './marker.so', LD_LIBRARY_PATH: '/data', GLIBC_TUNABLES: 'x=1' })) {
        const set = await mcpCall(workspace, key, 'update_app_settings', { machine: 'web-1', app: 'shop', set: { [name]: value } });

        expect(set.error).toBe(true);
        expect(set.text).toContain(`${name} can’t be an app setting`);
    }
    expect(await DaemonJob.query().where('state', 'queued').exists()).toBe(false);

    const fine = await mcpCall(workspace, key, 'update_app_settings', { machine: 'web-1', app: 'shop', set: { NODE_OPTIONS: '--max-old-space-size=512' } });
    expect(fine.error, fine.text).toBe(false);
    expect((await queuedEnv()).NODE_OPTIONS).toBe('--max-old-space-size=512');
});

test('the dashboard refuses a loader name too, typed or pasted', async () => {
    const [workspace, machine] = await settingNamesSetup();
    await settingNamesApp(workspace, machine);
    const url = workspace.url() + `/machines/${machine.id}/apps/shop/env`;

    (await actingAs(await ownerOf(workspace)).putJson(url, { set: { LD_PRELOAD: '/x.so' } }))
        .assertStatus(422).assertJsonValidationErrors('set');
    (await actingAs(await ownerOf(workspace)).putJson(url, { dotenv: 'API_URL=https://example.com\nLD_AUDIT=/x.so\n' }))
        .assertStatus(422);

    expect(await DaemonJob.query().where('state', 'queued').exists()).toBe(false);
});

test('a deploy that already holds a loader name goes to the machine without it', async () => {
    const [workspace, machine, , key] = await settingNamesSetup();
    const old = await settingNamesApp(workspace, machine, { LD_PRELOAD: './marker.so', API_URL: 'https://example.com' }, 'failed');

    const retried = await mcpCall(workspace, key, 'retry_job', { job: old.id });
    expect(retried.error, retried.text).toBe(false);

    const sent = settingNamesSent();
    expect(sent).toHaveLength(1);
    expect(sent[0].env).toHaveProperty('API_URL');
    expect(sent[0].env).not.toHaveProperty('LD_PRELOAD');
    expect(sent[0].build.args).toHaveProperty('API_URL');
    expect(sent[0].build.args).not.toHaveProperty('LD_PRELOAD');
});

test('a setting that already holds a loader name can still be removed', async () => {
    const [workspace, machine, , key] = await settingNamesSetup();
    await settingNamesApp(workspace, machine, { LD_PRELOAD: './marker.so' });

    const removed = await mcpCall(workspace, key, 'update_app_settings', { machine: 'web-1', app: 'shop', remove: ['LD_PRELOAD'] });

    expect(removed.error, removed.text).toBe(false);
    expect(await queuedEnv()).not.toHaveProperty('LD_PRELOAD');
});

// Not in the Pest file: the image deploy's settings and a template's pasted .env go through the same check.
test('image settings and a pasted .env can’t hold a loader name either', async () => {
    const [workspace, machine] = await settingNamesSetup();

    expect(() => ImageDeploy.env('API_URL=https://example.com\nLD_PRELOAD=/x.so')).toThrow('LD_PRELOAD can’t be an app setting');
    expect(ImageDeploy.env('NODE_OPTIONS=--max-old-space-size=512')).toEqual({ NODE_OPTIONS: '--max-old-space-size=512' });

    (await actingAs(await ownerOf(workspace)).postJson(workspace.url() + `/machines/${machine.id}/deploy`, {
        template: 'auto-build', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'd'.repeat(40),
        extra_env: 'API_URL=https://example.com\nLD_AUDIT=/x.so',
    })).assertUnprocessable().assertJsonValidationErrors({ extra_env: 'LD_AUDIT can’t be an app setting' });
    expect(await DaemonJob.query().where('state', 'queued').exists()).toBe(false);
});
