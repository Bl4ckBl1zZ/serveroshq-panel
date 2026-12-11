/** tests/Feature/Mcp/ServiceDeployToolsTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { phpJsonEncode } from '@/server/httpClient/php';
import { now } from '@/server/laravel/clock';
import mcpConfig from '@/server/config/mcp';
import { Scopes } from '@/server/mcp/Scopes';
import { ToolRegistry } from '@/server/mcp/ToolRegistry';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, mcpCall, mcpKey, mcpRequest, withHeader, matchArray } from '@tests/harness';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

beforeEach(() => {
    config({ 'mcp.groups': ['App\\Mcp\\Tools\\ServiceTools', 'App\\Mcp\\Tools\\DeployTools'] });
});

async function serviceToolsSetup(): Promise<[Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create({ name: 'Acme' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        daemon_version: 'v0.2.0',
        inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [
            { key: 'docker:aaa', name: 'shop', kind: 'app', manager: 'docker', status: 'running', ports: [], details: { managed: 'true' } },
            { key: 'systemd:nginx.service', name: 'nginx.service', kind: 'web', manager: 'systemd', status: 'running', ports: [80], details: [] },
        ] },
    }).save();

    return [workspace, machine, await mcpKey(workspace)];
}

const deployJob = (machine: Machine, workspace: Workspace, job: Bag, state = 'succeeded') => DaemonJob.query().create({
    id: crypto.randomUUID(), machine_id: machine.id, user_id: workspace.owner_id, kind: 'deploy', service: 'shop', state, log: [],
    command: { job },
});

test('every tool group loads together: unique names, valid schemas, honest annotations', async () => {
    config({ 'mcp.groups': mcpConfig().groups });

    const tools = [...(await new ToolRegistry().all()).values()];
    const names = tools.map((tool) => tool.name());
    expect(names).toEqual([...new Set(names)]);
    expect(names.length).toBeGreaterThan(80);

    for (const tool of tools) {
        const definition = tool.definition() as Bag;
        expect(definition.name).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
        expect(definition.inputSchema.type).toBe('object');
        expect(definition.description).not.toBe('');
        if (tool.destructive()) expect(definition.annotations.readOnlyHint).toBe(false);
    }
});

test('services are listed, renamed and restarted as the dashboard does, inside the workspace only', async () => {
    const [workspace, machine, key] = await serviceToolsSetup();

    const list = await mcpCall(workspace, key, 'list_services', { machine: 'web-1' });
    expect(list.error).toBe(false);
    expect(list.text).toContain('docker:aaa');
    expect(list.text).toContain('nginx');

    const renamed = await mcpCall(workspace, key, 'rename_service', { machine: 'web-1', service: 'nginx', label: 'Web server' });
    expect(renamed.error).toBe(false);
    expect((await Activity.query().where('action', 'service.rename').sole()).meta).toMatchObject({ via: 'mcp' });
    expect((await mcpCall(workspace, key, 'get_service', { machine: 'web-1', service: 'Web server' })).text).toContain('systemd:nginx.service');

    const restart = await mcpCall(workspace, key, 'restart_service', { machine: 'web-1', service: 'docker:aaa' });
    expect(restart.error).toBe(false);
    const restarted = await Activity.query().where('action', 'service.restart').sole();
    expect(restarted.source).toBe('mcp');
    expect(restarted.meta).toMatchObject({ via: 'mcp', client: 'Test key' });
    const job = await DaemonJob.query().sole();
    expect(job.machine_id).toBe(machine.id);
    expect((await mcpCall(workspace, key, 'get_job', { job: job.id })).text).toContain(job.id);

    const other = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const otherKey = await mcpKey(other);
    expect((await mcpCall(other, otherKey, 'list_services', { machine: machine.id })).error).toBe(true);
    expect((await mcpCall(other, otherKey, 'get_job', { job: job.id })).error).toBe(true);
});

test('stopping needs the name typed back, commands need two-factor, viewers only look', async () => {
    const [workspace, , key] = await serviceToolsSetup();

    expect((await mcpCall(workspace, key, 'stop_service', { machine: 'web-1', service: 'docker:aaa', confirm: 'nope' })).error).toBe(true);
    expect(await DaemonJob.query().count()).toBe(0);
    expect((await mcpCall(workspace, key, 'run_command', { machine: 'web-1', service: 'docker:aaa', command: 'ls' })).text).toContain('two-factor');

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    const viewerKey = await mcpKey(workspace, viewer);
    const names = ((await mcpRequest(workspace, viewerKey, 'tools/list')).json('result.tools') as Bag[]).map((tool) => tool.name);
    expect(names).toContain('list_services');
    expect(names).not.toContain('restart_service');
    expect(names).not.toContain('deploy_from_git');
    expect((await mcpCall(workspace, viewerKey, 'restart_service', { machine: 'web-1', service: 'docker:aaa' })).error).toBe(true);
    expect(await DaemonJob.query().count()).toBe(0);
});

test('the deploy catalog and history read without changing anything', async () => {
    const [workspace, , key] = await serviceToolsSetup();

    expect((await mcpCall(workspace, key, 'list_templates', { limit: 5 })).error).toBe(false);
    expect((await mcpCall(workspace, key, 'list_deploys', {})).error).toBe(false);
    expect((await mcpCall(workspace, key, 'get_app', { machine: 'web-1', app: 'nope' })).error).toBe(true);
    expect(await DaemonJob.query().count()).toBe(0);
});

test('removing an adopted container keeps its data unless both delete flags are set', async () => {
    const [workspace, , key] = await serviceToolsSetup();
    const remove = (extra: Bag) => mcpCall(workspace, key, 'remove_service', { machine: 'web-1', service: 'docker:aaa', confirm: 'shop', ...extra });
    const sent = (): Bag => {
        const recorded = Http.recorded();
        return JSON.parse(recorded[recorded.length - 1][0].body()).command.job;
    };

    const kept = await remove({});
    expect(kept.error).toBe(false);
    expect(kept.text).toContain('keeping its data');
    expect(sent()).toMatchObject({ delete_data: false, delete_adopted_volumes: false });

    expect((await remove({ delete_data: true })).text).toContain('delete_adopted_volumes');
    expect(await DaemonJob.query().count()).toBe(1);

    expect((await remove({ delete_data: true, delete_adopted_volumes: true })).error).toBe(false);
    expect(sent()).toMatchObject({ delete_data: true, delete_adopted_volumes: true });

    expect((await mcpCall(workspace, key, 'remove_service', { machine: 'web-1', service: 'nginx', confirm: 'nginx.service', delete_data: true })).text)
        .toContain('no volumes');
    expect((await mcpCall(workspace, key, 'remove_service', { machine: 'web-1', service: 'nginx', confirm: 'nginx.service' })).error).toBe(false);
    expect(((await DaemonJob.query().where('kind', 'adopt').sole()).attr('then') as Bag).job)
        .toEqual({ type: 'service_remove', service: 'systemd:nginx.service', delete_data: false, delete_adopted_volumes: false });
});

test('every tool that changes a service, group, job or deploy records it', async () => {
    const [workspace, machine, key] = await serviceToolsSetup();
    const deploy = (state: string) => deployJob(machine, workspace, { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40) }, state);
    await deploy('succeeded');
    const failed = await deploy('failed');
    const stuck = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, user_id: workspace.owner_id, kind: 'service_action', service: 'docker:aaa', state: 'running', log: [],
        command: { job: { type: 'service_action', action: 'restart' } },
    });

    const calls: [string, Bag, string][] = [
        ['adopt_service', { machine: 'web-1', service: 'nginx' }, 'service.adopt'],
        ['create_service_group', { machine: 'web-1', name: 'Web', services: ['nginx'] }, 'service_group.create'],
        ['update_service_group', { machine: 'web-1', group: 'Web', name: 'Front' }, 'service_group.update'],
        ['delete_service_group', { group: 'Front', confirm: 'Front' }, 'service_group.delete'],
        ['cancel_job', { job: stuck.id }, 'job.abandon'],
        ['retry_job', { job: failed.id }, 'service.deploy'],
        ['redeploy_app', { machine: 'web-1', app: 'shop' }, 'service.deploy'],
        ['deploy_template', { machine: 'web-1', template: 'postgres', name: 'db' }, 'service.deploy'],
    ];
    for (const [tool, args, action] of calls) {
        // Each deploy finishes before the next, which waits for it otherwise.
        await DaemonJob.query().where('kind', 'deploy').whereIn('state', ['queued', 'running']).update({ state: 'succeeded' });
        const before = await Activity.query().count();
        const result = await mcpCall(workspace, key, tool, args);
        expect(result.error, `${tool}: ${result.text}`).toBe(false);
        const entry = (await Activity.query().latest('id').first())!;
        expect(await Activity.query().count(), tool).toBe(before + 1);
        expect(entry.action, tool).toBe(action);
        expect(entry.source, tool).toBe('mcp');
        expect(entry.meta).toMatchObject({ via: 'mcp', client: 'Test key' });
    }
});

test('repair_service queues the repair for an adopted container', async () => {
    const [workspace, , key] = await serviceToolsSetup();

    const repair = await mcpCall(workspace, key, 'repair_service', { machine: 'web-1', service: 'docker:aaa' });
    expect(repair.error).toBe(false);
    expect((await DaemonJob.query().sole()).kind).toBe('service_repair');
    expect((await Activity.query().where('action', 'service.repair').sole()).meta).toMatchObject({ via: 'mcp' });

    expect((await mcpCall(workspace, key, 'repair_service', { machine: 'web-1', service: 'nginx' })).text).toContain('Adopt');
});

test('services are hidden from list_services and shown again over MCP', async () => {
    const [workspace, , key] = await serviceToolsSetup();

    const hide = await mcpCall(workspace, key, 'hide_service', { machine: 'web-1', services: ['nginx', 'shop'] });
    expect(hide.error).toBe(false);
    expect((hide.data as Bag).changed).toBe(2);
    expect((await Activity.query().where('action', 'service.hide').sole()).meta).toMatchObject({ via: 'mcp' });

    const list = (await mcpCall(workspace, key, 'list_services', { machine: 'web-1' })).data as Bag;
    expect(list.total).toBe(0);
    expect(list.hidden).toBe(2);
    expect(((await mcpCall(workspace, key, 'list_services', { machine: 'web-1', hidden: true })).data as Bag).total).toBe(2);

    expect(((await mcpCall(workspace, key, 'unhide_service', { machine: 'web-1', service: 'shop' })).data as Bag).changed).toBe(1);
    expect(((await mcpCall(workspace, key, 'list_services', { machine: 'web-1' })).data as Bag).services[0].key).toBe('docker:aaa');
});

test('a redeploy sends empty files and settings as maps, which the daemon can read', async () => {
    const [workspace, machine, key] = await serviceToolsSetup();
    await deployJob(machine, workspace, { type: 'deploy', service: 'shop', repo: 'https://example.com/acme/shop.git', commit: 'a'.repeat(40), files: [], env: [], domains: [], port: 3100 });

    const result = await mcpCall(workspace, key, 'redeploy_app', { machine: 'web-1', app: 'shop' });

    expect(result.error, result.text).toBe(false);
    Http.assertSent((r) => r.url().endsWith('/commands')
        && r.body().includes('"files":{}')
        && r.body().includes('"env":{}')
        && r.body().includes('"domains":[]'));
});

test('an app built from Git moves to a new domain by deploying its live commit again', async () => {
    const [workspace, machine, key] = await serviceToolsSetup();
    await deployJob(machine, workspace, { type: 'deploy', service: 'shop', repo: 'https://example.com/acme/shop.git', commit: 'a'.repeat(40), files: [], env: { APP_URL: 'https://old.example.com' }, domains: ['old.example.com'], port: 3100 });

    expect((await mcpCall(workspace, key, 'get_app', { machine: 'web-1', app: 'shop' })).text).toContain('"canChangeDomain":true');

    const result = await mcpCall(workspace, key, 'set_app_domain', { machine: 'web-1', app: 'shop', domain: 'shop.example.com' });

    expect(result.error, result.text).toBe(false);
    const job = await DaemonJob.query().latest('created_at').where('kind', 'deploy').where('state', 'queued').sole();
    matchArray((job.command as Bag).job, {
        commit: 'a'.repeat(40),
        domains: ['shop.example.com'],
        env: { APP_URL: 'https://shop.example.com' },
    });
});

test('update_app_settings changes only the named settings and deploys the live commit again', async () => {
    const [workspace, machine, key] = await serviceToolsSetup();
    await deployJob(machine, workspace, { type: 'deploy', service: 'shop', repo: 'https://example.com/acme/shop.git', commit: 'a'.repeat(40), files: [], env: { TOKEN_SHA: 'old', MAIL: 'log', OLD: 'x' }, domains: ['shop.example.com'], port: 3100 });

    const result = await mcpCall(workspace, key, 'update_app_settings', { machine: 'web-1', app: 'shop', set: { TOKEN_SHA: 'hash-9f3c', MAIL: 'log' }, remove: ['OLD'] });

    expect(result.error, result.text).toBe(false);
    expect(result.data).toMatchObject({ replaced: ['TOKEN_SHA'], added: [], removed: ['OLD'], settings: ['MAIL', 'PORT', 'TOKEN_SHA'] });
    expect(result.text).not.toContain('hash-9f3c');
    const job = await DaemonJob.query().where('state', 'queued').sole();
    matchArray((job.command as Bag).job, {
        commit: 'a'.repeat(40),
        domains: ['shop.example.com'],
        port: 3100,
        // An up-to-date daemon gets PORT too. Settings from before build
        // settings only ever reached the running app, so they still do.
        env: { TOKEN_SHA: 'hash-9f3c', MAIL: 'log', PORT: '3100' },
    });
    expect((job.command as Bag).job.build).not.toHaveProperty('args');

    for (const [change, message] of [
        [{ remove: ['NOPE'] }, 'isn’t one of shop’s settings'],
        [{ set: { '1BAD': 'x' } }, 'isn’t a setting name'],
        [{}, 'Say what to change'],
        [{ set: { MAIL: 'smtp' } }, 'deploying now'],
    ] as [Bag, string][]) {
        const refused = await mcpCall(workspace, key, 'update_app_settings', { machine: 'web-1', app: 'shop', ...change });
        expect(refused.error).toBe(true);
        expect(refused.text).toContain(message);
    }
});

test('deploy_template builds a PHP app on the version asked for, and only PHP templates take one', async () => {
    const [workspace, , key] = await serviceToolsSetup();
    const app = { machine: 'web-1', template: 'laravel', name: 'old-app', repo: 'https://github.com/acme/old-app.git', ref: 'a'.repeat(40), health_path: '/' };

    const result = await mcpCall(workspace, key, 'deploy_template', { ...app, php: '8.1' });
    expect(result.error, result.text).toBe(false);
    const job = ((await DaemonJob.query().where('service', 'old-app').sole()).command as Bag).job;
    expect(job.files['.serveros/Dockerfile']).toContain('FROM serversideup/php:8.1-fpm-nginx');
    expect(job.health.path ?? job.health).not.toBeNull();

    expect((await mcpCall(workspace, key, 'deploy_template', { ...app, name: 'other', php: '5.6' })).error).toBe(true);
    expect((await mcpCall(workspace, key, 'deploy_template', { machine: 'web-1', template: 'postgres', name: 'db', php: '8.1' })).text).toContain('doesn’t run on PHP');
});

test('get_connection gives an app the database’s settings at the Docker bridge, only to people who manage machines', async () => {
    const [workspace, machine, key] = await serviceToolsSetup();
    await machine.forceFill({ facts: { interfaces: [{ name: 'docker0', addresses: ['172.18.0.1/16'] }] } }).save();
    const template = ServiceTemplateCatalog.make().find('postgres')!;
    await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'deploy', service: 'postgres', state: 'succeeded', log: [],
        command: { job: { type: 'deploy', service: 'postgres', commit: crypto.createHash('sha1').update(`postgres\n${phpJsonEncode(template.files)}`).digest('hex'), port: 5432,
            env: { POSTGRES_USER: 'app', POSTGRES_PASSWORD: 's3cret', POSTGRES_DB: 'shop' } } } });

    const result = await mcpCall(workspace, key, 'get_connection', { machine: 'web-1', service: 'postgres' });
    expect(result.error, result.text).toBe(false);
    expect((result.data as Bag).host).toBe('172.18.0.1');
    expect((result.data as Bag).env).toMatchObject({ DB_CONNECTION: 'pgsql', DB_HOST: '172.18.0.1', DB_PORT: '5432', DB_DATABASE: 'shop', DB_USERNAME: 'app', DB_PASSWORD: 's3cret' });

    expect((await mcpCall(workspace, key, 'get_connection', { machine: 'web-1', service: 'shop' })).text).toContain('isn’t a database or cache ServerOS deployed');
    expect((await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ]), 'get_connection', { machine: 'web-1', service: 'postgres' })).error).toBe(true);
});

/** Connects an OpenBao to the workspace, so a setting that starts with bao:// points at a secret there. */
async function serviceToolsOpenBao(workspace: Workspace): Promise<void> {
    const credentials = { url: 'https://bao.example.com:8200', secret: 'hvs.token', mount: 'secret', namespace: '' };
    await Integration.query().create({ workspace_id: workspace.id, provider: 'openbao', label: 'bao.example.com', fingerprint: Integration.fingerprintOf('openbao', credentials),
        credentials, meta: { address: credentials.url, mount: 'secret', kv: 2, auth: 'token' }, status: Integration.CONNECTED });
}

test('get_connection passes a setting that points at a secret in OpenBao on as it is, says so, and leaves out the URL built from it', async () => {
    const [workspace, machine, key] = await serviceToolsSetup();
    await machine.forceFill({ facts: { interfaces: [{ name: 'docker0', addresses: ['172.18.0.1/16'] }] } }).save();
    const template = ServiceTemplateCatalog.make().find('postgres')!;
    await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'deploy', service: 'postgres', state: 'succeeded', log: [],
        command: { job: { type: 'deploy', service: 'postgres', commit: crypto.createHash('sha1').update(`postgres\n${phpJsonEncode(template.files)}`).digest('hex'), port: 5432,
            env: { POSTGRES_USER: 'app', POSTGRES_PASSWORD: 'bao://secret/shop#db', POSTGRES_DB: 'shop' } } } });
    await serviceToolsOpenBao(workspace);

    const result = await mcpCall(workspace, key, 'get_connection', { machine: 'web-1', service: 'postgres' });
    expect(result.error, result.text).toBe(false);
    const data = result.data as Bag;
    expect(data.env).not.toHaveProperty('DATABASE_URL');
    expect(data.env.DB_PASSWORD).toBe('bao://secret/shop#db');
    expect(data.secretReferences.settings).toEqual(['DB_PASSWORD']);
    expect(data.secretReferences.note).toContain('Give them to the app as they are');
});

test('get_connection refuses a MongoDB whose login is in OpenBao, saying why, instead of giving no settings', async () => {
    const [workspace, machine, key] = await serviceToolsSetup();
    const template = ServiceTemplateCatalog.make().find('mongodb')!;
    await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'deploy', service: 'mongo', state: 'succeeded', log: [],
        command: { job: { type: 'deploy', service: 'mongo', commit: crypto.createHash('sha1').update(`mongodb\n${phpJsonEncode(template.files)}`).digest('hex'), port: 27017,
            // BACKUP_KEY is a reference too, but not part of the login, so the refusal doesn't name it.
            env: { MONGO_USER: 'bao://secret/mongo#user', MONGO_PASSWORD: 'bao://secret/mongo#password', BACKUP_KEY: 'bao://secret/mongo#backup' } } } });
    await serviceToolsOpenBao(workspace);

    const result = await mcpCall(workspace, key, 'get_connection', { machine: 'web-1', service: 'mongo' });
    expect(result.error).toBe(true);
    expect(result.text).toContain('The database’s login (MONGO_USER, MONGO_PASSWORD) is kept in OpenBao, which ServerOS never reads, so it can’t build MONGODB_URI for the app.');
});

test('templates that control Docker on the machine need a connection allowed to run commands', async () => {
    const [workspace] = await serviceToolsSetup();
    const writeOnly = await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]);

    for (const slug of ['portainer', 'coder', 'dozzle', 'kestra', 'onedev', 'woodpecker']) {
        expect(ServiceTemplateCatalog.make().find(slug)!.controlsHost()).toBe(true);
    }
    expect(ServiceTemplateCatalog.make().find('postgres')!.controlsHost()).toBe(false);

    const refused = await mcpCall(workspace, writeOnly, 'deploy_template', { machine: 'web-1', template: 'portainer', name: 'portainer' });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain('Run commands');
    expect(await DaemonJob.query().where('service', 'portainer').exists()).toBe(false);

    expect((await mcpCall(workspace, writeOnly, 'deploy_template', { machine: 'web-1', template: 'postgres', name: 'db' })).error).toBe(false);

    const allowed = await mcpCall(workspace, await mcpKey(workspace), 'deploy_template', { machine: 'web-1', template: 'portainer', name: 'portainer' });
    expect(allowed.error, allowed.text).toBe(false);
    expect(await DaemonJob.query().where('service', 'portainer').exists()).toBe(true);
});

test('an app built from its repository’s own Compose file only changes over a connection allowed to run commands', async () => {
    const [workspace, machine] = await serviceToolsSetup();
    const live = 'a'.repeat(40);
    await deployJob(machine, workspace, { type: 'deploy', service: 'shop', repo: 'https://example.com/acme/shop.git', commit: live, files: [], compose_file: 'compose.yaml', dockerfile: null, env: { MAIL: 'log' }, domains: ['shop.example.com'], port: 3100 });
    const writeOnly = await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]);
    const other = 'https://example.com/someone/else.git';
    const theirs = 'b'.repeat(40);

    for (const [tool, args] of [
        ['deploy_new_version', { repo: other, ref: theirs }],
        ['deploy_new_version', { ref: theirs }],
        ['update_app_settings', { set: { MAIL: 'smtp' } }],
        ['set_app_domain', { domain: 'new.example.com' }],
    ] as [string, Bag][]) {
        const refused = await mcpCall(workspace, writeOnly, tool, { machine: 'web-1', app: 'shop', ...args });
        expect(refused.error, `${tool} went through`).toBe(true);
        expect(refused.text).toContain('Run commands');
    }

    const api = await withHeader('Authorization', `Bearer ${writeOnly}`)
        .postJson(`/api/v1/machines/${machine.id}/apps/shop/deploy`, { repo: other, ref: theirs });
    expect(api.json('error')).not.toBeNull();
    expect(await DaemonJob.query().where('state', 'queued').exists()).toBe(false);

    // Sending it again as it was is refused too: that can bring back a stack that was removed.
    const again = await mcpCall(workspace, writeOnly, 'redeploy_app', { machine: 'web-1', app: 'shop' });
    expect(again.error).toBe(true);
    expect(again.text).toContain('Run commands');
    expect(await DaemonJob.query().where('state', 'queued').exists()).toBe(false);
    expect((await mcpCall(workspace, await mcpKey(workspace), 'redeploy_app', { machine: 'web-1', app: 'shop' })).error).toBe(false);
    await DaemonJob.query().where('state', 'queued').update({ state: 'succeeded' });

    const allowed = await mcpCall(workspace, await mcpKey(workspace), 'deploy_new_version', { machine: 'web-1', app: 'shop', repo: other, ref: theirs });
    expect(allowed.error, allowed.text).toBe(false);
    expect((await DaemonJob.query().where('state', 'queued').get()).map((job) => (job.command as Bag).job.commit)).toContain(theirs);
});

test('a failed console command’s output stays hidden from viewers over MCP too', async () => {
    const [workspace, machine] = await serviceToolsSetup();
    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, user_id: workspace.owner_id, kind: 'service_exec', service: 'docker:aaa', state: 'failed',
        command: { job: { type: 'service_exec', service: 'docker:aaa', command: 'cat .env' } },
        log: [], error: { phase: 'exec', message: 'exited 1', output_tail: ['SECRET=hunter2'] },
    });

    const seen = await mcpCall(workspace, await mcpKey(workspace, viewer), 'get_job', { job: job.id });
    expect(seen.error).toBe(false);
    expect(seen.text).toContain('exited 1');
    expect(seen.text).not.toContain('hunter2');
    expect((await mcpCall(workspace, await mcpKey(workspace), 'get_job', { job: job.id })).text).toContain('hunter2');
});

