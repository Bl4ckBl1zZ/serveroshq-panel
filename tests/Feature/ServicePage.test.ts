/** tests/Feature/ServicePageTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import { LogEntry } from '@/server/models/LogEntry';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import { ProjectLink } from '@/server/models/ProjectLink';
import type { ProjectNode } from '@/server/models/ProjectNode';
import { TrafficRollup } from '@/server/models/TrafficRollup';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { CommitMessages } from '@/server/support/Deploys/CommitMessages';
import { LogIngest } from '@/server/support/Logs/LogIngest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function servicePage(): Promise<[Workspace, Machine, Machine, string]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const web = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    const db = await MachineFactory.new().for(workspace).create({ name: 'db-1' });
    const app = (commit: string) => ({ key: `docker:${commit.slice(0, 12)}`, name: `serveros-shop-${commit.slice(0, 12)}`, kind: 'container', manager: 'docker',
        status: 'running', ports: [3000], confidence: 90, details: { managed: 'true', image: `serveros/shop:${commit.slice(0, 7)}`, restart_policy: 'unless-stopped' } });
    await web.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [
            app('b'.repeat(40)),
            { key: 'docker:redis00000001', name: 'serveros-redis-redis-1', kind: 'container', manager: 'compose', status: 'running',
                ports: [], confidence: 90, details: { managed: 'true', compose_project: 'serveros-redis', image: 'redis:7-alpine' } },
            { key: 'docker:queue0000001', name: 'shop-queue', kind: 'container', manager: 'compose', status: 'stopped',
                ports: [], confidence: 90, details: { managed: 'true', compose_project: 'jobs' } },
            { key: 'docker:mail00000001', name: 'mailer', kind: 'container', manager: 'compose', status: 'running',
                ports: [], confidence: 90, details: { managed: 'true', compose_project: 'jobs' } },
        ] },
        service_stats: { 'docker:bbbbbbbbbbbb': { cpu: 18.0, memUsed: 400_000_000, memLimit: null, pids: 9, netRx: 0, netTx: 0, startedAt: now().subDays(3).getTimestamp(), restarts: 0, at: now().getTimestamp() } },
    }).save();
    await db.forceFill({
        uid: crypto.randomUUID(),
        last_seen_at: now(),
        inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services: [
            { key: 'docker:pg0000000001', name: 'serveros-shop-db-postgres-1', kind: 'container', manager: 'compose', status: 'running',
                ports: [5432], confidence: 90, details: { managed: 'true', compose_project: 'serveros-shop-db', image: 'postgres:17' } },
        ] },
    }).save();

    for (const [commit, days, trigger] of [['a'.repeat(40), 3, null], ['b'.repeat(40), 1, 'push']] as const) {
        await DaemonJob.query().create({
            id: crypto.randomUUID(), machine_id: web.id, user_id: workspace.owner_id, kind: 'deploy', service: 'shop', state: 'succeeded', log: [], trigger,
            command: { job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit, port: 3000,
                domains: ['shop.example.com'], env: { NODE_ENV: 'production', DATABASE_URL: 'postgres://secret@db/shop' } } },
            created_at: now().subDays(days),
        });
    }

    const project = await workspace.projects().create({ name: 'Shop' }) as Project;
    const production = await project.production();
    const shop = await project.nodes().create({ environment_id: production.id, machine_id: web.id, name: 'shop', kind: 'app' }) as ProjectNode;
    await project.nodes().create({ environment_id: production.id, machine_id: web.id, name: 'redis', kind: 'cache', template: 'redis' });
    const shopDb = await project.nodes().create({ environment_id: production.id, machine_id: db.id, name: 'shop-db', kind: 'database', template: 'postgres' }) as ProjectNode;
    await new ProjectLink().forceFill({ project_id: project.id, app_node_id: shop.id, resource_node_id: shopDb.id, env: ['DATABASE_URL'], state: 'applied' }).save();

    return [workspace, web, db, workspace.url(`/machines/${web.id}/services/app:shop`)];
}

test('an app’s page shows its deploys, variables, project, database and usage from real records', async () => {
    const [workspace, web, db, url] = await servicePage();
    const owner = await ownerOf(workspace);
    const minute = Math.floor(now().getTimestamp() / 60) * 60;
    for (const [ago, requests, p50, p95] of [[120, 600, 100.0, 300.0], [300, 1200, 200.0, 400.0]]) {
        await TrafficRollup.query().create({ machine_id: web.id, site: 'shop', bucket: minute - ago, seconds: 60, requests,
            status_2xx: requests, status_3xx: 0, status_4xx: 0, status_5xx: 0, bytes: 0, p50_ms: p50, p95_ms: p95, visitors: 0 });
    }

    (await actingAs(owner).get(url))
        .assertOk()
        .assertInertia((page) => page
            .component('workspace/ServiceShow')
            .where('usage.requests', 30)
            .where('usage.p50', 166.7)
            .where('usage.p95', 366.7)
            .where('app.port', 3000)
            .where('app.https', true)
            .has('app.versions', 2)
            .where('app.versions.0.commit', 'b'.repeat(40))
            .where('app.versions.0.live', true)
            .where('app.versions.0.push', true)
            .where('app.versions.0.repo', 'acme/shop')
            .where('app.versions.1.push', false)
            .where('app.variables', [
                { name: 'DATABASE_URL', from: 'shop-db', build: false },
                { name: 'NODE_ENV', from: null, build: false },
            ])
            .where('stack.kind', 'project')
            .where('stack.name', 'Shop')
            .has('stack.members', 1)
            .where('stack.members.0.name', 'redis')
            .where('stack.members.0.logo', 'redis')
            .where('stack.members.0.url', workspace.url(`/machines/${web.id}/services/docker:redis00000001`))
            .where('linked.name', 'shop-db')
            .where('linked.machine', 'db-1')
            .where('linked.sameMachine', false)
            .where('linked.url', workspace.url(`/machines/${db.id}/services/docker:pg0000000001`))
            .missing('messages')
            .etc());

    const page = (await actingAs(owner).get(url)).inertiaPage();
    expect(JSON.stringify(page.props)).not.toContain('postgres://secret');
});

test('a Compose service’s stack is the rest of its Compose project, and services without sites show no traffic numbers', async () => {
    const [workspace, web] = await servicePage();

    (await actingAs(await ownerOf(workspace)).get(workspace.url(`/machines/${web.id}/services/docker:queue0000001`)))
        .assertOk()
        .assertInertia((page) => page
            .where('app', null)
            .where('linked', null)
            .where('usage', null)
            .where('stack.kind', 'compose')
            .where('stack.name', 'jobs')
            .has('stack.members', 1)
            .where('stack.members.0.name', 'mailer')
            .etc());
});

test('a service’s log lines come from the log store, across an app’s releases, newest last', async () => {
    const [workspace, web, db, url] = await servicePage();
    const owner = await ownerOf(workspace);
    const at = now().getTimestampMs();
    await LogIngest.store(web, { lines: [
        { service: 'docker:aaaaaaaaaaaa', name: 'serveros-shop-aaaaaaaaaaaa', ts: at - 7_200_000, stream: 'stdout', line: 'old release started' },
        { service: 'docker:bbbbbbbbbbbb', name: 'serveros-shop-bbbbbbbbbbbb', ts: at - 60_000, stream: 'stdout', line: 'GET / 200 in 4ms' },
        { service: 'docker:bbbbbbbbbbbb', name: 'serveros-shop-bbbbbbbbbbbb', ts: at - 30_000, stream: 'stderr', line: 'warn  - slow query took 1.2s' },
        { service: 'docker:redis00000001', name: 'serveros-redis-redis-1', ts: at - 10_000, stream: 'stdout', line: 'redis is ready' },
    ] });
    await LogIngest.store(db, { lines: [
        { service: 'docker:bbbbbbbbbbbb', name: 'serveros-shop-bbbbbbbbbbbb', ts: at, stream: 'stdout', line: 'another machine' },
    ] });
    const lines = `${url}/log-lines`;

    (await actingAs(owner).getJson(`${lines}?lines=100`))
        .assertOk()
        .assertJsonCount(3, 'lines')
        .assertJsonPath('lines.0.message', 'old release started')
        .assertJsonPath('lines.2.level', 'warn')
        .assertJsonPath('more', false);

    (await actingAs(owner).getJson(`${lines}?lines=100&range=1h`))
        .assertJsonCount(2, 'lines')
        .assertJsonPath('lines.0.message', 'GET / 200 in 4ms');

    (await actingAs(owner).getJson(`${lines}?lines=100&q=slow`)).assertJsonCount(1, 'lines');

    const last = await LogEntry.query().where('message', 'GET / 200 in 4ms').value('id');
    (await actingAs(owner).getJson(`${lines}?lines=100&after=${String(last)}`))
        .assertJsonCount(1, 'lines')
        .assertJsonPath('lines.0.message', 'warn  - slow query took 1.2s');

    (await actingAs(owner).getJson(`${lines}?lines=42`)).assertUnprocessable();

    (await actingAs(owner).get(url)).assertInertia((page) => page
        .where('logs.stored', true)
        .where('logs.shipping', true)
        .where('logs.today', (today: unknown) => Number.isInteger(today))
        .etc());

    const other = await WorkspaceFactory.new().create();
    const otherOwner = await ownerOf(other);
    (await actingAs(otherOwner).getJson(lines)).assertForbidden();
    (await actingAs(otherOwner).getJson(other.url(`/machines/${web.id}/services/app:shop/log-lines`))).assertNotFound();
});

test('deployed commits show their message once GitHub has told it, and nothing is asked without the app', async () => {
    const [workspace] = await servicePage();
    Http.fake();
    const commit = 'b'.repeat(40);

    expect(await CommitMessages.for(workspace, 'https://github.com/acme/shop', [commit])).toEqual({});
    Http.assertNothingSent();

    await Cache.forever(`github:commit-message:acme/shop:${commit}`, 'Fix rounding in checkout totals');
    expect(await CommitMessages.for(workspace, 'https://github.com/acme/shop', [commit])).toEqual({ [commit]: 'Fix rounding in checkout totals' });
    expect(await CommitMessages.for(workspace, 'https://example.com/shop.git', [commit])).toEqual({});
});
