/** tests/Feature/ProjectNetworkPortsTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Scopes } from '@/server/mcp/Scopes';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { config, mcpCall, mcpKey, pestTest, withoutDefer } from '@tests/harness';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function networkPortsMachine(workspace: Workspace, name: string, ip: string, services: Row[] = []): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name, ip_address: ip });
    await machine.forceFill({
        uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: 'v0.2.0', inventory: { services },
        facts: { docker_version: '27.3.1', interfaces: [{ name: 'docker0', addresses: ['172.17.0.1/16'] }] },
    }).save();

    return machine;
}

async function networkPortsSetup(): Promise<[Workspace, Machine, Machine, Project, string]> {
    config({
        'serveros.coming_soon': false,
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    Notification.fake();
    withoutDefer();

    const workspace = await WorkspaceFactory.new().create({ mcp_call_limit_override: -1 });
    const web = await networkPortsMachine(workspace, 'web-1', '203.0.113.10', [
        { key: 'docker:shop', name: 'serveros-shop-aaaaaaaaaaaa', kind: 'app', status: 'running', details: [] },
    ]);
    const db = await networkPortsMachine(workspace, 'db-1', '203.0.113.20');
    await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: web.id, user_id: workspace.owner_id,
        kind: 'deploy', service: 'shop', state: 'succeeded', result: [],
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'a'.repeat(40), env: { APP_ENV: 'production' }, port: 3000 } },
    });
    const project = (await workspace.projects().create({ name: 'Shop' })) as Project;
    await project.forceFill({ uid: 'kq7x2m9wza' }).save();
    await project.nodes().create({ machine_id: web.id, environment_id: (await project.production()).id, name: 'shop', kind: 'app', template: null });
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'member' });

    return [workspace, web, db, project, await mcpKey(workspace, member, [Scopes.READ, Scopes.WRITE])];
}

/** What the newest network job for the machine offers. */
async function networkPortsOffered(machine: Machine): Promise<{ port: number; target: string }[]> {
    const job = (await DaemonJob.query().where('machine_id', machine.id).where('kind', 'network').latest().firstOrFail()) as DaemonJob;

    return (job.command as Row).job.expose;
}

async function networkPortsCache(workspace: Workspace, db: Machine, key: string): Promise<[string, DaemonJob]> {
    const added = await mcpCall(workspace, key, 'add_project_resource', { project: 'Shop', kind: 'cache', machine: 'db-1' });
    expect(added.error, added.text).toBe(false);
    const name = (added.data as Row).added.name as string;

    return [name, (await DaemonJob.query().where('machine_id', db.id).where('kind', 'deploy').where('service', name).sole()) as DaemonJob];
}

pestTest('a machine keeps its own ports out of a project’s network', [
    [22, false], [80, false], [443, false], [1023, false], [2019, false], [2375, false], [2376, false], [8090, false], [47019, false], [0, false], [70000, false],
    [5432, true], [6379, true], [3306, true], [27017, true], [1024, true],
] as [number, boolean][], (port: number, offered: boolean) => {
    expect(ProjectNetwork.offers(port)).toBe(offered);
});

test('an app can’t be deployed under the name of a project’s cache, so the cache’s port is the only one offered', async () => {
    const [workspace, , db, , key] = await networkPortsSetup();

    const [name, cache] = await networkPortsCache(workspace, db, key);
    const port = Math.trunc(Number((cache.command as Row).job.port));
    await cache.forceFill({ state: 'succeeded', finished_at: now() }).save();
    expect(await networkPortsOffered(db)).toEqual([{ port, target: `127.0.0.1:${port}` }]);

    const replaced = await mcpCall(workspace, key, 'deploy_from_git', {
        machine: 'db-1', repo: 'https://git.example.net/someone/app.git', ref: 'c'.repeat(40), name, port: 2019, replace: true,
    });

    expect(replaced.error).toBe(true);
    expect(replaced.text).toContain('Choose another name');
    expect(await DaemonJob.query().where('machine_id', db.id).where('kind', 'deploy').count()).toBe(1);

    const connected = await mcpCall(workspace, key, 'connect_project_app', { project: 'Shop', app: 'shop', resource: name });
    expect(connected.error, connected.text).toBe(false);
    expect(await networkPortsOffered(db)).toEqual([{ port, target: `127.0.0.1:${port}` }]);
});

test('an app deploy already stored under a cache’s name doesn’t choose the port, and can’t be retried', async () => {
    const [workspace, , db, , key] = await networkPortsSetup();

    const [name, cache] = await networkPortsCache(workspace, db, key);
    const port = Math.trunc(Number((cache.command as Row).job.port));
    await cache.forceFill({ state: 'succeeded', finished_at: now(), created_at: now().subHour() }).save();
    // As left by a deploy from before this was checked.
    const planted = (await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: db.id, user_id: workspace.owner_id, kind: 'deploy', service: name, state: 'failed', result: [],
        command: { job: { type: 'deploy', service: name, repo: 'https://git.example.net/someone/app.git', commit: 'c'.repeat(40), dockerfile: 'Dockerfile', port: 2019, env: [] } },
    })) as DaemonJob;

    const retried = await mcpCall(workspace, key, 'retry_job', { job: planted.id });
    expect(retried.error).toBe(true);
    expect(retried.text).toContain('Choose another name');

    await planted.forceFill({ state: 'succeeded' }).save();
    const connected = await mcpCall(workspace, key, 'connect_project_app', { project: 'Shop', app: 'shop', resource: name });
    expect(connected.error, connected.text).toBe(false);
    expect(await networkPortsOffered(db)).toEqual([{ port, target: `127.0.0.1:${port}` }]);
});

test('a cache deployed on a port the machine keeps is not offered', async () => {
    const [workspace, , db, , key] = await networkPortsSetup();

    const [name, cache] = await networkPortsCache(workspace, db, key);
    const command = structuredClone(cache.command) as Row;
    command.job.port = 2019;
    await cache.forceFill({ state: 'succeeded', command }).save();

    const connected = await mcpCall(workspace, key, 'connect_project_app', { project: 'Shop', app: 'shop', resource: name });
    expect(connected.error, connected.text).toBe(false);
    expect(await networkPortsOffered(db)).toEqual([]);
});
