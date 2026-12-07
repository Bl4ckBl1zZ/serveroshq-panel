/** tests/Feature/HostControlRetryTest.php */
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
import { Notification } from '@/server/notifications';
import { HostControl } from '@/server/support/Deploys/HostControl';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, withHeader, withoutDefer } from '@tests/harness';

type Bag = Record<string, unknown>;

const HCR_CONTAINER = {
    key: 'docker:ptr000000001', name: 'serveros-portainer-portainer-1', kind: 'container', manager: 'docker',
    status: 'running', ports: [], origin: 'created',
    details: { managed: 'true', compose_project: 'serveros-portainer' },
};

async function hcrInventory(machine: Machine, services: Bag[]): Promise<void> {
    await machine.forceFill({ inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services } }).save();
}

/**
 * The owner's Portainer (it mounts the Docker socket) and Postgres, deployed with a full key,
 * and a Member with a key that can't run commands.
 */
async function hcrWorkspace(): Promise<[Workspace, Machine, DaemonJob, DaemonJob, User, string]> {
    config({ 'serveros.coming_soon': false, 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    Notification.fake();
    withoutDefer();

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create({ name: 'Acme', mcp_call_limit_override: -1 });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '203.0.113.10' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: 'v0.2.0', facts: { docker_version: '27.3.1' } }).save();
    await hcrInventory(machine, []);

    const jobs: Record<string, DaemonJob> = {};
    for (const [template, more] of [['portainer', { domain: 'portainer.example.com' }], ['postgres', {}]] as [string, Bag][]) {
        const deployed = await mcpCall(workspace, await mcpKey(workspace), 'deploy_template', { machine: 'web-1', template, name: template, ...more });
        expect(deployed.error, deployed.text).toBe(false);
        jobs[template] = await DaemonJob.query().findOrFail((deployed.data as Bag).jobId as string);
        await jobs[template].forceFill({ state: 'succeeded', finished_at: now() }).save();
    }
    await hcrInventory(machine, [HCR_CONTAINER]);

    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'member' });

    return [workspace, machine, jobs.portainer, jobs.postgres, member, await mcpKey(workspace, member, [Scopes.READ, Scopes.WRITE])];
}

async function hcrQueued(machine: Machine): Promise<number> {
    return DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('state', 'queued').count();
}

const jobOf = (job: DaemonJob): Bag => (job.command as Bag).job as Bag;

test('a stack that mounts the Docker socket counts as controlling its machine, wherever the job came from', async () => {
    const [, , portainer, postgres] = await hcrWorkspace();

    expect(HostControl.of(jobOf(portainer))).toBe(HostControl.DOCKER);
    expect(HostControl.of(jobOf(postgres))).toBeNull();
    expect(HostControl.of({ repo: 'https://example.com/a/b.git', compose_file: 'compose.yaml' })).toBe(HostControl.COMPOSE);
    expect(HostControl.of({ repo: 'https://example.com/a/b.git', dockerfile: 'Dockerfile' })).toBeNull();
    expect(HostControl.of({ files: { 'compose.yaml': 'services:\n  a:\n    privileged: true\n' } })).toBe(HostControl.DOCKER);
    expect(HostControl.of({ files: { 'compose.yaml': 'services:\n  a:\n    volumes:\n      - /run/containerd/containerd.sock:/c.sock\n' } })).toBe(HostControl.DOCKER);
});

test('a key that can’t run commands can’t bring a removed Docker-socket stack back by retrying its deploy', async () => {
    const [workspace, machine, portainer, , , key] = await hcrWorkspace();

    const removed = await mcpCall(workspace, key, 'remove_service', { machine: 'web-1', service: HCR_CONTAINER.key, confirm: HCR_CONTAINER.name, delete_data: true });
    expect(removed.error, removed.text).toBe(false);
    await DaemonJob.query().where('kind', 'service_remove').update({ state: 'succeeded' });
    await hcrInventory(machine, []);

    const retried = await mcpCall(workspace, key, 'retry_job', { job: portainer.id });
    expect(retried.error).toBe(true);
    expect(retried.text).toContain('Run commands');
    expect(await hcrQueued(machine)).toBe(0);

    const again = await mcpCall(workspace, key, 'redeploy_app', { machine: 'web-1', app: 'portainer' });
    expect(again.error).toBe(true);
    expect(again.text).toContain('Run commands');
    expect(await hcrQueued(machine)).toBe(0);

    const moved = await mcpCall(workspace, key, 'set_app_domain', { machine: 'web-1', app: 'portainer', domain: 'docker.example.com' });
    expect(moved.error).toBe(true);
    expect(await hcrQueued(machine)).toBe(0);

    const api = await withHeader('Authorization', `Bearer ${key}`).postJson('/api/v1/tools/retry_job', { job: portainer.id });
    expect(api.json('error')).not.toBeNull();
    expect(await hcrQueued(machine)).toBe(0);
});

test('the same key still retries a deploy that doesn’t control the machine', async () => {
    const [workspace, machine, , postgres, , key] = await hcrWorkspace();

    const retried = await mcpCall(workspace, key, 'retry_job', { job: postgres.id });
    expect(retried.error, retried.text).toBe(false);
    expect(await hcrQueued(machine)).toBe(1);
});

test('a key allowed to run commands, and a member in the dashboard, still retry the stack', async () => {
    const [workspace, machine, portainer, , member] = await hcrWorkspace();

    const retried = await mcpCall(workspace, await mcpKey(workspace), 'retry_job', { job: portainer.id });
    expect(retried.error, retried.text).toBe(false);
    expect(await hcrQueued(machine)).toBe(1);
    await DaemonJob.query().where('state', 'queued').update({ state: 'succeeded' });

    (await actingAs(member).postJson(`${workspace.url()}/machines/${machine.id}/jobs/${portainer.id}/retry`)).assertAccepted();
    expect(await hcrQueued(machine)).toBe(1);
});

test('an older version that ran a repository’s own Compose file can’t be rolled back to without Run commands', async () => {
    const [workspace, machine, , , , key] = await hcrWorkspace();
    const deploy = (job: Bag, commit: string) => DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, user_id: workspace.owner_id, kind: 'deploy', service: 'shop',
        state: 'succeeded', log: [], result: [], finished_at: now(),
        command: { job: { type: 'deploy', service: 'shop', repo: 'https://example.com/acme/shop.git', commit, files: [], env: [], domains: [], port: 3000, ...job } },
    });
    await (await deploy({ compose_file: 'compose.yaml', dockerfile: null }, 'a'.repeat(40))).forceFill({ created_at: now().subHour() }).save();
    await deploy({ compose_file: null, dockerfile: 'Dockerfile' }, 'b'.repeat(40));

    const back = await mcpCall(workspace, key, 'rollback_app', { machine: 'web-1', app: 'shop', commit: 'a'.repeat(40), confirm: 'shop' });
    expect(back.error).toBe(true);
    expect(back.text).toContain('Run commands');
    expect(await hcrQueued(machine)).toBe(0);
});
