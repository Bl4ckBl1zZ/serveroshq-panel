/** tests/Feature/ServiceCloneTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey } from '@tests/harness';

type Bag = Record<string, unknown>;

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function cloneMachine(daemon = 'v0.1.1-pre.23'): Promise<[Workspace, Machine, string]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        daemon_version: daemon,
        inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [{ port: 18000, address: '0.0.0.0', proto: 'tcp' }], services: [
            { key: 'docker:aaa111bbb222', name: 'shop-db-1', kind: 'database', manager: 'compose', status: 'running', ports: [5432], confidence: 90, details: { managed: 'true', image: 'postgres:16' } },
            { key: 'docker:ccc333ddd444', name: 'shop-db-1-test', kind: 'database', manager: 'docker', status: 'running', ports: [], confidence: 90, details: [] },
            { key: 'systemd:nginx.service', name: 'nginx', kind: 'web_server', manager: 'systemd', status: 'running', ports: [80], confidence: 90, details: { managed: 'true' } },
        ] },
    }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}/services/`];
}

function sentCloneJob(): Bag & { job: Bag } {
    const requests = Http.recorded().map(([r]) => r).filter((r) => r.url().endsWith('/commands'));

    return (JSON.parse(requests[requests.length - 1].body()) as { command: Bag & { job: Bag } }).command;
}

test('the service page offers a clone with a free name and port', async () => {
    const [workspace, , url] = await cloneMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).get(`${url}docker:aaa111bbb222`))
        .assertInertia((page) => page
            .where('clone.unavailable', null)
            .where('clone.name', 'shop-db-1-test-2')
            .where('clone.port', 18001));

    (await actingAs(owner).get(`${url}systemd:nginx.service`))
        .assertInertia((page) => page.where('clone', null));
});

test('cloning sends the daemon the copy to make, and notes it in the activity', async () => {
    const [workspace, , url] = await cloneMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(`${url}docker:aaa111bbb222/clone`, { name: 'shop-db-copy', port: 15432, copy_data: true })).assertAccepted();

    const sent = sentCloneJob();
    expect(sent.job).toEqual({
        type: 'service_clone', service: 'docker:aaa111bbb222', name: 'shop-db-copy',
        port: 15432, container_port: null, domain: null, copy_data: true,
    });
    expect(Object.keys(sent.job)).toEqual(['type', 'service', 'name', 'port', 'container_port', 'domain', 'copy_data']);
    expect(sent.timeout_secs).toBe(3600);
    expect((await DaemonJob.query().sole()).kind).toBe('service_clone');
    const activity = (await Activity.query().latest('id').first())!;
    expect(activity.action).toBe('service.clone');
    expect(activity.meta).toMatchObject({ as: 'shop-db-copy', data: true });

    (await actingAs(owner).postJson(`${url}docker:aaa111bbb222/clone`, { name: 'shop-db-web', domain: 'https://Test.Example.com/', copy_data: false })).assertAccepted();
    expect(sentCloneJob().job).toMatchObject({ domain: 'test.example.com', port: 18001, copy_data: false });
});

test('names and ports already used on the machine are refused', async () => {
    const [workspace, , url] = await cloneMachine();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).postJson(`${url}docker:aaa111bbb222/clone`, { name: 'shop-db-1-test', port: 18000, copy_data: true }))
        .assertUnprocessable().assertJsonValidationErrors(['name', 'port']);
    (await actingAs(owner).postJson(`${url}docker:aaa111bbb222/clone`, { name: 'Shop_DB', port: 80, copy_data: true }))
        .assertUnprocessable().assertJsonValidationErrors(['name', 'port']);
    expect(await DaemonJob.query().count()).toBe(0);
});

test('only adopted containers on a new enough daemon can be cloned, by people who manage machines', async () => {
    const [workspace, machine, url] = await cloneMachine();
    const owner = await ownerOf(workspace);
    const payload = { name: 'copy', port: 15432, copy_data: false };

    (await actingAs(owner).postJson(`${url}docker:ccc333ddd444/clone`, payload))
        .assertConflict().assertJson({ error: 'Adopt this service first so ServerOS can control it.' });
    (await actingAs(owner).postJson(`${url}systemd:nginx.service/clone`, payload))
        .assertConflict().assertJson({ error: 'Only containers can be cloned for now.' });

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    (await actingAs(viewer).postJson(`${url}docker:aaa111bbb222/clone`, payload)).assertForbidden();

    await machine.forceFill({ daemon_version: 'v0.1.1-pre.22' }).save();
    (await actingAs(owner).postJson(`${url}docker:aaa111bbb222/clone`, payload))
        .assertConflict().assertJsonFragment({ error: 'This machine’s daemon is too old to clone services. It updates itself, or run “sudo serverosd update” on the server.' });
    expect(await DaemonJob.query().count()).toBe(0);
});

test('clone_service over MCP sends the same job', async () => {
    const [workspace, machine] = await cloneMachine();
    const key = await mcpKey(workspace);

    const result = await mcpCall(workspace, key, 'clone_service', { machine: machine.id, service: 'docker:aaa111bbb222', name: 'shop-db-copy', port: 15432, copy_data: true });
    expect(result.error).toBe(false);
    expect(sentCloneJob().job).toMatchObject({ type: 'service_clone', name: 'shop-db-copy', port: 15432, copy_data: true });
    expect(sentCloneJob().timeout_secs).toBe(3600);

    expect((await mcpCall(workspace, key, 'clone_service', { machine: machine.id, service: 'docker:aaa111bbb222', name: 'x-copy', copy_data: true })).text).toContain('a port, or a domain');
    expect((await mcpCall(workspace, key, 'clone_service', { machine: machine.id, service: 'docker:aaa111bbb222', name: 'shop-db-1-test', port: 15433, copy_data: true })).text).toContain('already called that');
});

test('a container that reaches Docker on the machine is only cloned over MCP by a connection allowed to run commands', async () => {
    const [workspace, machine] = await cloneMachine();
    const inventory = structuredClone(machine.inventory) as { services: Bag[] };
    inventory.services.push({ key: 'docker:eee555fff666', name: 'portainer', kind: 'app', manager: 'docker', status: 'running', ports: [9443], confidence: 90,
        details: { managed: 'true', image: 'portainer/portainer-ce', mounts: '/var/lib/docker/volumes/portainer_data/_data:/data, /var/run/docker.sock:/var/run/docker.sock' } });
    inventory.services.push({ key: 'docker:ggg777hhh888', name: 'files', kind: 'app', manager: 'docker', status: 'running', ports: [8080], confidence: 90,
        details: { managed: 'true', image: 'filebrowser/filebrowser', mounts: '/:/srv' } });
    await machine.forceFill({ inventory }).save();
    const writeOnly = await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]);

    for (const [service, name] of Object.entries({ 'docker:eee555fff666': 'portainer-copy', 'docker:ggg777hhh888': 'files-copy' })) {
        const refused = await mcpCall(workspace, writeOnly, 'clone_service', { machine: machine.id, service, name, port: 19443, copy_data: false });
        expect(refused.error).toBe(true);
        expect(refused.text).toContain('Run commands');
    }
    expect(await DaemonJob.query().count()).toBe(0);

    expect((await mcpCall(workspace, writeOnly, 'clone_service', { machine: machine.id, service: 'docker:aaa111bbb222', name: 'shop-db-copy', port: 15432, copy_data: true })).error).toBe(false);
    expect((await mcpCall(workspace, await mcpKey(workspace), 'clone_service', { machine: machine.id, service: 'docker:eee555fff666', name: 'portainer-copy', port: 19443, copy_data: false })).error).toBe(false);
    expect(sentCloneJob().job).toMatchObject({ type: 'service_clone', service: 'docker:eee555fff666', name: 'portainer-copy' });
});
