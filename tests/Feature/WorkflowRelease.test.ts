/** tests/Feature/WorkflowReleaseTest.php */
import crypto from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, call, config, travel, travelBack, withHeaders, withoutDefer, type TestResponse, matchArray } from '@tests/harness';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { ReleaseSpec } from '@/server/support/Workflows/ReleaseSpec';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowSteps, type Graph } from '@/server/support/Workflows/WorkflowSteps';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(() => {
    config({
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
        'services.github_app.webhook_secret': 'hook-secret',
    });
    Http.fake({
        '127.0.0.1:8090/*': Http.response({ queued: true }, 202),
        'api.github.com/repos/acme/shop/commits/main': Http.response({ sha: 'b'.repeat(40) }),
        '*': Http.response('ok'),
    });
    Notification.fake();
    withoutDefer();
});

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;
const engine = () => WorkflowEngine.make();
const specOf = (job: DaemonJob) => (job.command as Row).job as Row;

async function releaseFlow(release: Row = {}, branch = 'main'): Promise<[Workspace, Machine, Workflow]> {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await (await ownerOf(workspace)).forceFill({ two_factor_secret: encrypt('secret'), two_factor_confirmed_at: now() }).save();
    await workspace.githubInstallations().create({ installation_id: 42, account_login: 'acme', account_type: 'Organization' });
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [
                    { key: 'systemd:php8.4-fpm.service', name: 'php8.4-fpm', kind: 'app', manager: 'systemd', status: 'running', ports: [], details: { managed: 'true' } },
                ],
            },
        })
        .save();

    const graph = WorkflowSteps.clean({
        nodes: [
            { id: 't', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: { event: 'git.push', repo: 'acme/shop', branch } },
            {
                id: 'r',
                kind: 'release',
                x: 0,
                y: 200,
                title: '',
                description: '',
                rules: {
                    machine_id: machine.id,
                    service: 'systemd:php8.4-fpm.service',
                    reload: 'systemd:php8.4-fpm.service',
                    path: '/var/www/shop',
                    user: 'www-data',
                    repo: 'acme/shop',
                    branch,
                    steps: JSON.stringify(ReleaseSpec.LARAVEL_STEPS),
                    health_url: 'https://shop.example/up',
                    ...release,
                },
            },
        ],
        edges: [{ id: 'e', source: 't', port: 'out', target: 'r' }],
    });

    const workflow = (await workspace.workflows().create({
        name: 'Ship shop',
        graph,
        enabled: true,
        run_as: workspace.owner_id,
        trigger: 'git.push',
    })) as Workflow;

    return [workspace, machine, workflow];
}

/** array_replace_recursive() for the JSON objects a push is made of. */
function replaceRecursive(base: Row, overrides: Row): Row {
    const out: Row = { ...base };
    for (const [key, value] of Object.entries(overrides)) {
        const current = out[key];
        out[key] =
            value !== null && typeof value === 'object' && !Array.isArray(value) && current !== null && typeof current === 'object' && !Array.isArray(current)
                ? replaceRecursive(current, value)
                : value;
    }
    return out;
}

function push(overrides: Row = {}, secret = 'hook-secret'): Promise<TestResponse> {
    const body = JSON.stringify(
        replaceRecursive(
            {
                ref: 'refs/heads/main',
                after: 'a'.repeat(40),
                deleted: false,
                repository: { full_name: 'acme/shop' },
                installation: { id: 42 },
                head_commit: { message: 'Fix the cart\n\nLonger body', url: 'https://github.com/acme/shop/commit/aaa' },
                pusher: { name: 'liam' },
            },
            overrides,
        ),
    );

    return call(
        'POST',
        '/api/github/webhook',
        {},
        {},
        {},
        {
            CONTENT_TYPE: 'application/json',
            HTTP_X_GITHUB_EVENT: 'push',
            HTTP_X_HUB_SIGNATURE_256: 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex'),
        },
        body,
    );
}

async function ingest(machine: Machine, payload: Row): Promise<void> {
    (
        await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson('/api/gateway/machines/' + machine.uid + '/ingest', {
            envelopes: [{ v: 1, kind: 'job_update', payload }],
        })
    ).assertOk();
}

test('a push releases the pushed commit where the app runs', async () => {
    const [, machine] = await releaseFlow();

    (await push()).assertStatus(202).assertJson({ started: 1 });

    const run = await WorkflowRun.query().sole();
    const job = await DaemonJob.query().sole();
    const spec = specOf(job);

    expect(run.trigger.summary).toBe('Push to main of acme/shop: aaaaaaa Fix the cart');
    expect(job.kind).toBe('release');
    expect(job.service).toBe('systemd:php8.4-fpm.service');
    expect(spec.commit).toBe('a'.repeat(40));
    expect(spec.repo).toBe('https://github.com/acme/shop.git');
    expect(spec.path).toBe('/var/www/shop');
    expect(spec.user).toBe('www-data');
    expect(spec.reload).toEqual([{ service: 'systemd:php8.4-fpm.service', action: 'reload' }]);
    expect(spec.health_url).toBe('https://shop.example/up');
    expect((spec.steps as Row[]).map((s) => s.name)).toEqual(['install', 'storage:link', 'ci', 'migrate', 'optimize', 'queue:restart']);
    expect((spec.steps as Row[]).find((s) => s.name === 'migrate')!.on_rollback).toBe(false);

    await ingest(machine, { job_id: job.id, state: 'succeeded', log: [], result: { commit: 'a'.repeat(40) } });

    await run.refresh();
    expect(run.state).toBe('succeeded');
    expect(run.steps.r.message).toBe('Released aaaaaaa');
});

test('a link limited to some repositories only hears pushes to those', async () => {
    const [workspace] = await releaseFlow();
    await workspace.githubInstallations().update({ repository_ids: JSON.stringify([5]) });

    (await push({ repository: { id: 6 } })).assertJson({ started: 0 });
    (await push({ repository: { id: 5 } })).assertJson({ started: 1 });
});

test('pushes need a good signature and only start workflows on that repository and branch', async () => {
    await releaseFlow();

    (await push({}, 'wrong')).assertUnauthorized();
    (await push({ ref: 'refs/heads/feature' })).assertJson({ started: 0 });
    (await push({ repository: { full_name: 'acme/other' } })).assertJson({ started: 0 });
    (await push({ installation: { id: 7 } })).assertJson({ started: 0 });
    (await push({ deleted: true, after: '0'.repeat(40) })).assertJson({ ignored: true });

    expect(await DaemonJob.query().count()).toBe(0);
});

test('a push that arrives after a newer one is skipped, and the owner can see why', async () => {
    const [workspace] = await releaseFlow();

    (await push({ after: 'b'.repeat(40), repository: { pushed_at: 1_700_000_100 } })).assertJson({ started: 1 });
    (await push({ after: 'a'.repeat(40), repository: { pushed_at: 1_700_000_000 } })).assertJson({ started: 0, skipped: 1 });

    const run = await WorkflowRun.query().sole();
    const skipped = await Activity.query().where('action', 'workflow.skipped').sole();
    const line = await ActivityLine.describe(skipped, false);

    expect(run.trigger.data!.commit).toBe('b'.repeat(40));
    expect(run.trigger.data!.pushed_at).toBe(1_700_000_100);
    expect(skipped.workspace_id).toBe(workspace.id);
    expect(skipped.subject).toBe('Ship shop');
    expect(skipped.meta).toMatchObject({ reason: 'late', commit: 'aaaaaaa', branch: 'main' });
    expect(line.verb).toBe('skipped a late push');
    expect(line.after).toBe('aaaaaaa to main, a newer push already ran');
});

test('the same push delivered twice releases once', async () => {
    await releaseFlow();

    (await push({ repository: { pushed_at: '2026-11-09T10:00:00Z' } })).assertJson({ started: 1 });
    (await push({ repository: { pushed_at: '2026-11-09T10:00:00Z' } })).assertJson({ started: 0, skipped: 1 });
    (await push()).assertJson({ started: 0, skipped: 1 });

    expect((await WorkflowRun.query().sole()).trigger.data!.pushed_at).toBe(1_794_218_400);
    expect((await Activity.query().where('action', 'workflow.skipped').get()).map((a) => (a.meta as Row).reason)).toEqual(['repeat', 'repeat']);
});

test('pushes that arrive in order all release, even back to an earlier commit', async () => {
    await releaseFlow();

    (await push({ after: 'a'.repeat(40), repository: { pushed_at: 1_700_000_000 } })).assertJson({ started: 1 });
    (await push({ after: 'b'.repeat(40), repository: { pushed_at: 1_700_000_100 } })).assertJson({ started: 1 });
    (await push({ after: 'a'.repeat(40), repository: { pushed_at: 1_700_000_200 } })).assertJson({ started: 1 });

    expect((await WorkflowRun.query().orderBy('id').get()).map((run) => run.trigger.data!.commit)).toEqual(['a'.repeat(40), 'b'.repeat(40), 'a'.repeat(40)]);
    expect(await Activity.query().where('action', 'workflow.skipped').exists()).toBe(false);
});

test('a newer push to another branch does not hold back this one', async () => {
    const [, , workflow] = await releaseFlow();
    await workflow.runs().create({
        state: 'succeeded',
        graph: workflow.graph,
        steps: [],
        frontier: [],
        logs: [],
        started_at: now(),
        trigger: { kind: 'git.push', summary: '', data: { repo: 'acme/shop', branch: 'staging', commit: 'a'.repeat(40), pushed_at: 1_700_000_900 } },
    });

    (await push({ repository: { pushed_at: 1_700_000_000 } })).assertJson({ started: 1, skipped: 0 });
});

test('run by hand, a release takes the branch’s latest commit', async () => {
    const [workspace, , workflow] = await releaseFlow();

    (await actingAs(await ownerOf(workspace)).post(workspace.url() + `/workflows/${workflow.id}/run`)).assertRedirect();

    expect(specOf(await DaemonJob.query().sole()).commit).toBe('b'.repeat(40));
});

test('a release needs a managed service, a folder, a non-root user and two-factor', async () => {
    let [workspace, , workflow] = await releaseFlow({ user: 'root', path: 'relative' });
    const graphOf = (w: Workflow) => w.graph as unknown as Graph;
    let problems = await WorkflowSteps.problems(graphOf(workflow), workspace);
    expect(problems.r).toBe('Enter the app’s folder, like /var/www/app.');

    [workspace, , workflow] = await releaseFlow({ user: 'root' });
    expect((await WorkflowSteps.problems(graphOf(workflow), workspace)).r).toContain('Never root');

    [workspace, , workflow] = await releaseFlow({ service: 'systemd:nginx.service' });
    expect((await WorkflowSteps.problems(graphOf(workflow), workspace)).r).toContain('isn’t managed');

    [workspace, , workflow] = await releaseFlow();
    await Workflow.query().whereKeyNot(workflow.id).delete();
    problems = await WorkflowSteps.problems(graphOf(workflow), workspace);
    expect(problems).toEqual({});
    await (await ownerOf(workspace)).forceFill({ two_factor_confirmed_at: null }).save();
    await push();
    expect((await WorkflowRun.query().latest('id').first())!.steps.r.message).toContain('two-factor');
    expect(await DaemonJob.query().count()).toBe(0);
});

test('the Laravel template releases on push', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();

    (await actingAs(await ownerOf(workspace)).post(workspace.url() + '/workflows', { template: 'laravel-push' })).assertRedirect();
    const workflow = await Workflow.query().sole();

    expect(workflow.trigger).toBe('git.push');
    expect((Object.values((workflow.graph as Row).nodes) as Row[]).map((n) => n.kind)).toEqual(['trigger', 'release', 'alert', 'alert']);
});

test('atomic releases share .env and storage, restart what runs the app, and can be rolled back', async () => {
    const [workspace, machine, workflow] = await releaseFlow({
        mode: 'atomic',
        shared: '.env\nstorage',
        trim: 'node_modules',
        keep: 4,
        restart: 'systemd:php8.4-fpm.service',
    });

    (await push()).assertStatus(202);
    const job = await DaemonJob.query().sole();
    const spec = specOf(job);

    expect(spec.mode).toBe('atomic');
    expect(spec.shared).toEqual(['.env', 'storage']);
    expect(spec.trim).toEqual(['node_modules']);
    expect(spec.keep).toBe(4);
    expect(spec.reload).toEqual([
        { service: 'systemd:php8.4-fpm.service', action: 'reload' },
        { service: 'systemd:php8.4-fpm.service', action: 'restart' },
    ]);

    await ingest(machine, {
        job_id: job.id,
        state: 'succeeded',
        log: [],
        result: { commit: 'a'.repeat(40), previous: 'c'.repeat(40), release: '/var/www/shop-releases/1-aaaaaaaaaaaa' },
    });

    const run = await WorkflowRun.query().sole();
    expect(run.steps.r.rollbackTo).toBe('c'.repeat(40));

    const url = workspace.url() + `/workflows/${workflow.id}/runs/${run.id}/rollback/r`;
    (await actingAs(await ownerOf(workspace)).post(url)).assertRedirect();

    const back = await DaemonJob.query().latest('created_at').where('id', '!=', job.id).sole();
    expect(back.kind).toBe('release');
    expect(specOf(back).commit).toBe('c'.repeat(40));
    expect(specOf(back).mode).toBe('atomic');
    await run.refresh();
    expect(run.steps.r.rolledBack).toBe(true);

    (await actingAs(await ownerOf(workspace)).post(url)).assertNotFound();
});

test('atomic settings must stay inside the app', async () => {
    let [workspace, , workflow] = await releaseFlow({ mode: 'atomic', shared: '../etc\nstorage' });
    expect((await WorkflowSteps.problems(workflow.graph as unknown as Graph, workspace)).r).toContain('inside the app');

    [workspace, , workflow] = await releaseFlow({ mode: 'atomic', shared: '.git/config' });
    expect((await WorkflowSteps.problems(workflow.graph as unknown as Graph, workspace)).r).toContain('inside the app');
});

test('a push redeploys an app built from that repository at the pushed commit', async () => {
    const [workspace, machine] = await releaseFlow();
    await workspace.workflows().delete();
    await DaemonJob.query().create({
        id: crypto.randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop',
        state: 'succeeded',
        log: [],
        command: {
            job: { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'c'.repeat(40), files: [], env: { APP_KEY: 'k' }, domains: ['shop.example'], port: 3100 },
        },
    });
    const graph = WorkflowSteps.clean({
        nodes: [
            { id: 't', kind: 'trigger', x: 0, y: 0, title: '', description: '', rules: { event: 'git.push', repo: 'acme/shop', branch: 'main' } },
            { id: 'd', kind: 'redeploy', x: 0, y: 200, title: '', description: '', rules: { machine_id: machine.id, service: 'shop' } },
        ],
        edges: [{ id: 'e', source: 't', port: 'out', target: 'd' }],
    });
    await workspace.workflows().create({ name: 'Ship shop', graph, enabled: true, run_as: workspace.owner_id, trigger: 'git.push' });

    (await push()).assertStatus(202).assertJson({ started: 1 });

    const job = await DaemonJob.query().where('state', 'queued').sole();
    matchArray(specOf(job), {
        commit: 'a'.repeat(40),
        repo: 'https://github.com/acme/shop',
        domains: ['shop.example'],
        env: { APP_KEY: 'k' },
        port: 3100,
    });
    expect((await WorkflowRun.query().sole()).steps.d.message).toBe('Deploying aaaaaaa of shop on web-1');
});

test('only a push to the app’s own repository changes what a redeploy builds', () => {
    const spec = { repo: 'https://github.com/Acme/Shop.git', commit: 'c'.repeat(40) };

    expect(WorkflowEngine.pushedCommit(spec, { repo: 'acme/shop', commit: 'A'.repeat(40) })).toBe('a'.repeat(40));
    expect(WorkflowEngine.pushedCommit(spec, { repo: 'acme/other', commit: 'a'.repeat(40) })).toBeNull();
    expect(WorkflowEngine.pushedCommit(spec, { repo: 'acme/shop', commit: 'c'.repeat(40) })).toBeNull();
    expect(WorkflowEngine.pushedCommit(spec, {})).toBeNull();
    expect(WorkflowEngine.pushedCommit({ repo: 'https://serveros.com/api/deploy-sources/x', commit: 'x' }, { repo: 'acme/shop', commit: 'a'.repeat(40) })).toBeNull();
});

async function turnedAway(job: DaemonJob, path = '/var/www/shop'): Promise<void> {
    await job
        .forceFill({
            state: 'failed',
            error: { phase: 'prepare', message: `${path} is already being released`, next_step: 'Wait for that release to finish, then try again.' },
        })
        .save();
    await engine().jobFinished((await job.fresh())!);
}

test('a release that arrives while another is running waits and then goes out', async () => {
    const [, , workflow] = await releaseFlow();
    const graph = workflow.graph as unknown as Graph;
    graph.nodes.push({ id: 'a', kind: 'alert', x: 0, y: 400, title: 'Release failed', description: '', rules: { message: 'It failed' } });
    graph.edges.push({ id: 'f', source: 'r', port: 'failed', target: 'a' });
    await workflow.forceFill({ graph: WorkflowSteps.clean(graph) }).save();

    (await push({ repository: { pushed_at: 1_700_000_000 } })).assertJson({ started: 1 });
    const run = await WorkflowRun.query().sole();
    const first = await DaemonJob.query().sole();

    await turnedAway(first);

    await run.refresh();
    expect(run.state).toBe('running');
    expect(run.steps.r).toMatchObject({ state: 'waiting', message: 'Another release is running there. This one starts when it finishes.' });
    expect(run.steps).not.toHaveProperty('a');
    expect(run.wake_at).not.toBeNull();

    travel(20).seconds();
    await engine().tick();

    await run.refresh();
    const second = await DaemonJob.query().where('id', '!=', first.id).sole();
    expect(run.steps.r.state).toBe('running');
    expect(run.steps.r.jobs).toEqual([second.id]);
    expect(specOf(second).commit).toBe('a'.repeat(40));

    await second.forceFill({ state: 'succeeded', result: { release: '20261203', commit: 'a'.repeat(40) } }).save();
    await engine().jobFinished((await second.fresh())!);

    expect((await run.fresh())!.state).toBe('succeeded');
    expect((await run.fresh())!.steps.r.port).toBe('out');
});

test('a waiting release steps aside when a newer push comes in', async () => {
    await releaseFlow();

    (await push({ after: 'a'.repeat(40), repository: { pushed_at: 1_700_000_000 } })).assertJson({ started: 1 });
    const older = await WorkflowRun.query().sole();
    await turnedAway(await DaemonJob.query().sole());

    (await push({ after: 'c'.repeat(40), repository: { pushed_at: 1_700_000_100 } })).assertJson({ started: 1 });
    const newer = await WorkflowRun.query().where('id', '!=', older.id).sole();
    await turnedAway(await DaemonJob.query().where('workflow_run_id', newer.id).sole());

    travel(20).seconds();
    await engine().tick();

    await older.refresh();
    await newer.refresh();
    expect(older.state).toBe('succeeded');
    expect(older.steps.r).toMatchObject({ state: 'succeeded', port: 'skipped', message: 'Skipped. A newer push is being released instead.' });
    expect(newer.steps.r.state).toBe('running');
    expect(await DaemonJob.query().where('workflow_run_id', older.id).count()).toBe(1);
    expect(await DaemonJob.query().where('workflow_run_id', newer.id).count()).toBe(2);
});

test('a release stops waiting when the other one never finishes, and other failures still fail', async () => {
    await releaseFlow();

    (await push({ repository: { pushed_at: 1_700_000_000 } })).assertJson({ started: 1 });
    const run = await WorkflowRun.query().sole();
    await turnedAway(await DaemonJob.query().sole());

    travel(WorkflowEngine.JOB_TIMEOUT_MINUTES + 1).minutes();
    await engine().tick();

    expect((await run.fresh())!.state).toBe('failed');
    expect((await run.fresh())!.steps.r.message).toBe('Another release was still running there after 45 minutes. Run this again when it’s finished.');
    expect(await DaemonJob.query().count()).toBe(1);

    travelBack();
    (await push({ after: 'c'.repeat(40), repository: { pushed_at: 1_700_000_100 } })).assertJson({ started: 1 });
    const broken = (await DaemonJob.query().latest('created_at').first())!;
    await broken.forceFill({ state: 'failed', error: { phase: 'steps', message: 'composer install stopped (exit code 2)' } }).save();
    await engine().jobFinished((await broken.fresh())!);

    expect((await WorkflowRun.query().find(broken.workflow_run_id!))!.steps.r).toMatchObject({ state: 'failed', message: 'composer install stopped (exit code 2)' });
});
