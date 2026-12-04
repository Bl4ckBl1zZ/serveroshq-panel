/** tests/Feature/AppScalingTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { artisan } from '@/server/console/kernel';
import type { Feature } from '@/server/enums/Feature';
import { Limit } from '@/server/enums/Limit';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { __, setLocale } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import { AppScalingEvent } from '@/server/models/AppScalingEvent';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { entitlements, SelfHostedEntitlements, type Entitlements } from '@/server/models/seams';
import { ServiceSample } from '@/server/models/ServiceSample';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppPage } from '@/server/support/Deploys/AppPage';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { Autoscaler } from '@/server/support/Deploys/Autoscaler';
import { ScalingReason } from '@/server/support/Deploys/ScalingReason';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { ServiceWatcher } from '@/server/support/Health/ServiceWatcher';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest, travel, withHeaders } from '@tests/harness';
import { Exceptions } from '@tests/Support/Socialite';
import { withQueryLog } from '@tests/Support/logs/queryLog';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const SCALED_COMMIT = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;
const fresh = async (machine: Machine): Promise<Machine> => (await machine.fresh())!;
const pad = (n: number): string => String(n).padStart(12, '0');
const only = (row: Bag, keys: string[]): Bag => Object.fromEntries(keys.map((key) => [key, row[key]]));

async function scaledApp(version = '0.1.1-pre.54', job: Bag = {}): Promise<[Workspace, Machine, string, DaemonJob]> {
    config({ 'daemon.commands_enabled': true, 'daemon.scaling_since': '0.1.1-pre.54', 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1' });
    await machine.forceFill({
        uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: version, proxy: 'caddy',
        facts: { cpu_cores: 4, memory_bytes: 8 * 1024 ** 3 }, memory_used_mb: 2048,
    }).save();

    const live = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, user_id: workspace.owner_id, kind: 'deploy', service: 'shop',
        state: 'succeeded', log: [], result: { replicas: 1 }, finished_at: now().subHours(1),
        command: { job: {
            type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: SCALED_COMMIT, port: 3000, env: [],
            domains: ['shop.example.com'], health: { path: '/up', expected_status: 200 }, ...job,
        } },
    });
    await live.forceFill({ created_at: now().subHours(1) }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}/apps/shop/scaling`, live];
}

function sentScaleJobs(type = 'scale'): Bag[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url().endsWith('/commands'))
        .map((request) => JSON.parse(request.body()).command.job as Bag)
        .filter((job) => job.type === type);
}

/** The app's live container and `copies - 1` copies in the inventory, each with CPU readings. */
async function runningCopies(machine: Machine, copies: number, cpu: number | null = null, seconds = 600, memUsed = 100 * 1024 * 1024): Promise<void> {
    const services: Bag[] = [];
    const stats: Bag = {};
    for (let n = 1; n <= copies; n++) {
        const key = `docker:${pad(n)}`;
        const name = `serveros-shop-${SCALED_COMMIT.slice(0, 12)}${n > 1 ? `-c${n}` : ''}`;
        services.push({ key, name, kind: 'app', manager: 'docker', status: 'running', ports: [], origin: 'created', details: { managed: 'true' } });
        stats[key] = { cpu, memUsed, at: now().getTimestamp() };
        if (cpu !== null) {
            const rows: Bag[] = [];
            for (let ago = 0; ago <= seconds; ago += 15) rows.push({ machine_id: machine.id, service: key, ts: now().getTimestamp() - ago, cpu, mem_used: memUsed });
            await ServiceSample.query().insert(rows);
        }
    }
    await machine.forceFill({
        inventory: { scanned_at: now().getTimestamp(), complete: true, listeners: [], services },
        service_stats: stats,
    }).save();
}

async function setReplicas(machine: Machine, replicas: number): Promise<void> {
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, kind: 'scale', service: 'shop', state: 'succeeded',
        log: [], result: { replicas }, finished_at: now().subMinutes(30),
        command: { job: { type: 'scale', service: 'shop', replicas } },
    });
    await job.forceFill({ created_at: now().subMinutes(30) }).save();
}

async function autoscaleOn(machine: Machine, user: User, min = 1, max = 6, target = 60): Promise<void> {
    const settings = structuredClone(machine.app_settings ?? {}) as Bag;
    settings.shop = { ...settings.shop, scaling: { mode: 'auto', min, max, cpu_target: target, user_id: user.id } };
    await machine.forceFill({ app_settings: settings }).save();
}

const sample = (machine: Machine, service: string, ts: number, cpu: number) => ServiceSample.query().insert({ machine_id: machine.id, service, ts, cpu });
const latestEvent = async (): Promise<AppScalingEvent> => (await AppScalingEvent.query().latest('id').first())!;
const scaleFinished = (replicas: number) => DaemonJob.query().where('kind', 'scale').where('state', 'queued')
    .update({ state: 'succeeded', result: JSON.stringify({ replicas }), finished_at: now() });
const failedScale = (machine: Machine, replicas: number, finishedAt = now().subMinutes(2), service = 'shop') => DaemonJob.query().create({
    id: crypto.randomUUID(), machine_id: machine.id, kind: 'scale', service, state: 'failed',
    log: [], error: { phase: 'memory', message: 'none fit' }, finished_at: finishedAt,
    command: { job: { type: 'scale', service, replicas } },
});
const decide = async (machine: Machine) => (await Autoscaler.make().decide(await fresh(machine), 'shop'))!;

test('a number of copies set by hand is sent to the machine straight away and logged', async () => {
    const [workspace, machine, url] = await scaledApp();
    const owner = await ownerOf(workspace);
    await runningCopies(machine, 1);

    const response = (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 3 })).assertOk();
    const jobId = String(response.json('jobId'));

    expect(sentScaleJobs()).toEqual([{ type: 'scale', service: 'shop', replicas: 3, drain_secs: AppScaling.DRAIN_SECS }]);
    expect((await DaemonJob.query().find(jobId))!.kind).toBe('scale');
    expect(await AppScaling.setting(await fresh(machine), 'shop')).toMatchObject({ mode: 'manual', replicas: 3 });
    const event = await AppScalingEvent.query().sole();
    expect(only(event, ['action', 'from_replicas', 'to_replicas', 'reason', 'daemon_job_id', 'user_id'])).toEqual({
        action: 'manual', from_replicas: 1, to_replicas: 3, reason: 'Set to 3 copies.', daemon_job_id: jobId, user_id: workspace.owner_id,
    });
    expect(response.json('events.0.reason')).toBe('Set to 3 copies.');
    expect(response.json('pending.replicas')).toBe(3);
    const line = ActivityLine.describe(await Activity.query().where('action', 'app.scaling').sole(), false);
    expect(line.verb).toBe('scaled');
    expect(line.after).toBe('to 3 copies');

    // A second change waits for the first to finish.
    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 2 })).assertUnprocessable()
        .assertJsonValidationErrors({ scaling: 'shop is already being scaled. Try again once that’s finished.' });

    // Done: the machine runs 3. Turning scaling off goes back to one copy.
    await DaemonJob.query().whereKey(jobId).update({ state: 'succeeded', result: JSON.stringify({ replicas: 3 }), finished_at: now() });
    expect(await AppScaling.running(machine, 'shop')).toBe(3);
    (await actingAs(owner).putJson(url, { mode: 'off' })).assertOk();
    expect(sentScaleJobs()[1].replicas).toBe(1);
    expect(((await fresh(machine)).app_settings as Bag).shop ?? {}).not.toHaveProperty('scaling');
    expect((await latestEvent()).reason).toBe('Scaling was turned off, so the app runs as one copy again.');
});

test('deploys keep a scaled app’s copies, and say nothing for one that isn’t scaled', async () => {
    const [workspace, machine] = await scaledApp();
    const owner = await ownerOf(workspace);
    const deploy = async () => DaemonJobQueue.make().deploy(await fresh(machine), owner, { type: 'deploy', service: 'shop', repo: 'https://github.com/acme/shop', commit: 'b'.repeat(40), domains: ['shop.example.com'], health: { path: '/up' }, replicas: 9 });
    const failQueued = () => DaemonJob.query().where('kind', 'deploy').where('state', 'queued').update({ state: 'failed' });

    await deploy();
    expect(sentScaleJobs('deploy')[0]).not.toHaveProperty('replicas');

    const settings = structuredClone(machine.app_settings ?? {}) as Bag;
    settings.shop = { scaling: { mode: 'manual', replicas: 3 } };
    await machine.forceFill({ app_settings: settings }).save();
    await deploy();
    expect(sentScaleJobs('deploy')[1].replicas).toBe(3);

    // Auto: none, so the daemon keeps as many as run when the deploy starts.
    await autoscaleOn(machine, owner, 2, 5);
    await setReplicas(machine, 4);
    await failQueued();
    await deploy();
    expect(sentScaleJobs('deploy')[2]).not.toHaveProperty('replicas');

    // Turned off, or no longer safe to copy, while copies still run: they go.
    const off = structuredClone((await fresh(machine)).app_settings) as Bag;
    delete off.shop.scaling;
    await machine.forceFill({ app_settings: off }).save();
    await failQueued();
    await deploy();
    expect(sentScaleJobs('deploy')[3].replicas).toBe(1);

    // An older daemon is sent none.
    await machine.forceFill({ daemon_version: '0.1.1-pre.53' }).save();
    await failQueued();
    await deploy();
    expect(sentScaleJobs('deploy')[4]).not.toHaveProperty('replicas');
});

pestTest<[Bag, string | null, string]>('apps that aren’t safe to copy are refused, and so is an older daemon', {
    volumes: [{ volumes: [{ name: 'uploads', path: '/app/uploads' }] }, null, 'This app keeps data in volumes, and copies would share it. Keep the data in a database or object storage instead.'],
    'no health check': [{ health: null }, null, 'This app has no health check, so a new copy can’t be told to be up before it gets requests. Add one in its deploy settings.'],
    'no domain': [{ domains: [] }, null, 'Copies share requests through ServerOS’s reverse proxy, so the app needs a domain it serves.'],
    compose: [{ compose_file: 'compose.yaml' }, null, 'This app runs from a Compose file. Set replicas there instead.'],
    database: [{ repo: '', build: { method: 'image', image: 'postgres:17' } }, null, 'This app is a database. Copies of it would each keep their own data, so it runs as one.'],
    'old daemon': [{}, '0.1.1-pre.53', 'web-1’s daemon is too old to run an app as several copies. It updates itself, or run “sudo serverosd update” on the server.'],
}, async (job, version, message) => {
    const [workspace, , url] = await scaledApp(version ?? '0.1.1-pre.54', job);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 2 })).assertUnprocessable()
        .assertJsonValidationErrors({ scaling: message });
    (await actingAs(owner).putJson(url, { mode: 'auto', min: 1, max: 3, cpu_target: 70 })).assertUnprocessable()
        .assertJsonValidationErrors({ scaling: message });
    expect(sentScaleJobs()).toEqual([]);
});

test('an app with scheduled commands is refused', async () => {
    const [workspace, machine, url] = await scaledApp();
    await machine.forceFill({ app_settings: { shop: { schedules: [{ id: 'abc123', command: 'php artisan schedule:run', cron: '* * * * *' }] } } }).save();

    (await actingAs(await ownerOf(workspace)).putJson(url, { mode: 'manual', replicas: 2 })).assertUnprocessable()
        .assertJsonValidationErrors({ scaling: 'This app runs scheduled commands, which have to run once. Move them to an app of their own first.' });
});

test('copies aren’t started during a deploy, beyond the machine’s memory, or by people who can’t manage machines', async () => {
    const [workspace, machine, url, live] = await scaledApp();
    const owner = await ownerOf(workspace);
    await runningCopies(machine, 1, null, 600, 1024 * 1024 * 1024);

    // 8 GB, 2 GB used, 819 MB kept free: 4 copies of 1280 MB fit.
    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 6 })).assertUnprocessable()
        .assertJsonValidationErrors({ replicas: 'web-1 has memory for 4 more copies, at about 1280 MB each.' });
    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 21 })).assertUnprocessable().assertJsonValidationErrors('replicas');
    (await actingAs(owner).putJson(url, { mode: 'auto', min: 3, max: 2, cpu_target: 70 })).assertUnprocessable().assertJsonValidationErrors('max');

    await live.replicate().forceFill({ id: crypto.randomUUID(), state: 'running', finished_at: null }).save();
    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 2 })).assertUnprocessable()
        .assertJsonValidationErrors({ scaling: 'shop is deploying. Change its copies once that’s finished.' });

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer.id, { role: 'viewer' });
    (await actingAs(viewer).putJson(url, { mode: 'manual', replicas: 2 })).assertForbidden();
    (await actingAs(viewer).getJson(url)).assertOk().assertJsonPath('running', 1);
    expect(sentScaleJobs()).toEqual([]);
});

test('the autoscaler scales up fast when CPU is over the target, and waits a minute before the next', async () => {
    const [workspace, machine] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 1, 6, 60);
    await setReplicas(machine, 2);
    // Each copy uses 30% of the machine's 4 CPUs: 120% of the one CPU it's counted against.
    await runningCopies(machine, 2, 30.0);

    await artisan('apps:autoscale').expectsOutputToContain('Scaled 1 app(s) up').assertSuccessful();
    expect(sentScaleJobs()).toHaveLength(1);
    expect(sentScaleJobs()[0].replicas).toBe(4);
    const event = await AppScalingEvent.query().sole();
    expect(only(event, ['action', 'from_replicas', 'to_replicas'])).toEqual({ action: 'up', from_replicas: 2, to_replicas: 4 });
    expect(event.reason).toBe('CPU averaged 120% a copy over 2 minutes, over the 60% target.');
    expect(event.metrics).toMatchObject({ cpu: 120, target: 60, copies: 2 });
    expect((await DaemonJob.query().find(event.daemon_job_id))!.trigger).toBe(AppScaling.TRIGGER);

    // While it runs, nothing more is asked.
    await artisan('apps:autoscale').assertSuccessful();
    expect(sentScaleJobs()).toHaveLength(1);
    expect((await latestEvent()).reason).toBe('Holding steady: the last change is still being made.');

    // Done, still busy: under a minute since, it waits.
    await DaemonJob.query().whereKey(event.daemon_job_id).update({ state: 'succeeded', result: JSON.stringify({ replicas: 4 }), finished_at: now() });
    await ServiceSample.query().delete();
    await runningCopies(await fresh(machine), 4, 30.0);
    await artisan('apps:autoscale').assertSuccessful();
    expect(sentScaleJobs()).toHaveLength(1);
    expect((await latestEvent()).reason).toBe('CPU is 120% a copy, over the 60% target, but the last change was under a minute ago.');

    // A minute on, it goes up again, to the maximum.
    travel(61).seconds();
    await machine.forceFill({ last_seen_at: now() }).save();
    await ServiceSample.query().delete();
    await runningCopies(await fresh(machine), 4, 30.0);
    await artisan('apps:autoscale').assertSuccessful();
    expect(sentScaleJobs()[1].replicas).toBe(6);
});

test('the autoscaler scales down one copy at a time, and only after ten quiet minutes since the last change', async () => {
    const [workspace, machine] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 1, 6, 60);
    await setReplicas(machine, 4);
    await runningCopies(machine, 4, 2.5); // 10% of a CPU each
    await AppScaling.record(machine, 'shop', 'up', 2, 4, 'earlier');

    await Autoscaler.make().run();
    expect(sentScaleJobs()).toEqual([]);
    expect((await latestEvent()).reason).toBe('CPU peaked at 10% a copy, so one fewer would do, but the last change was under 10 minutes ago.');

    // Five minutes on, still not: the ten minutes it looks at must all be at 4 copies.
    travel(301).seconds();
    await machine.forceFill({ last_seen_at: now() }).save();
    await ServiceSample.query().delete();
    await runningCopies(await fresh(machine), 4, 2.5);
    await Autoscaler.make().run();
    expect(sentScaleJobs()).toEqual([]);

    travel(300).seconds();
    await machine.forceFill({ last_seen_at: now() }).save();
    await ServiceSample.query().delete();
    await runningCopies(await fresh(machine), 4, 2.5);
    await Autoscaler.make().run();
    expect((await latestEvent()).reason).toBe('CPU peaked at 10% a copy over 10 minutes: one fewer stays under the 60% target.');
    expect(sentScaleJobs()).toHaveLength(1);
    expect(sentScaleJobs()[0].replicas).toBe(3);
    expect((await latestEvent()).reason).toBe('CPU peaked at 10% a copy over 10 minutes: one fewer stays under the 60% target.');
});

test('one busy minute in the last ten keeps every copy', async () => {
    const [workspace, machine] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 1, 6, 60);
    await setReplicas(machine, 3);
    await runningCopies(machine, 3, 2.5);
    // Eight minutes ago, for two minutes, every copy was at 50% of its CPU: 75% each with one fewer.
    const at = now().getTimestamp();
    await ServiceSample.query().whereBetween('ts', [at - 540, at - 420]).delete();
    for (let n = 1; n <= 3; n++) {
        for (let ts = at - 540; ts <= at - 420; ts += 15) await sample(machine, `docker:${pad(n)}`, ts, 12.5);
    }

    const decision = await decide(machine);
    expect(decision.action).toBe('hold');
    expect(decision.reason.english().startsWith('CPU is ')).toBe(true);
    expect(decision.reason.english().endsWith('near the 60% target.')).toBe(true);
});

test('the autoscaler holds steady when usage is missing, while deploying, and when there’s no memory for another copy', async () => {
    const [workspace, machine, , live] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 1, 6, 60);
    await setReplicas(machine, 3);
    await runningCopies(machine, 2, 30.0);

    const autoscaler = Autoscaler.make();
    expect((await autoscaler.decide(await fresh(machine), 'shop'))!.reason.english()).toBe('Holding steady: usage is missing for 1 of 3 copies.');

    // Every copy is there, one has said nothing for two minutes.
    await runningCopies(machine, 3);
    await ServiceSample.query().where('service', 'docker:000000000003').delete();
    await sample(machine, 'docker:000000000003', now().getTimestamp() - 120, 30.0);
    await sample(machine, 'docker:000000000001', now().getTimestamp(), 30.0);
    await sample(machine, 'docker:000000000002', now().getTimestamp(), 30.0);
    expect((await autoscaler.decide(await fresh(machine), 'shop'))!.reason.english()).toBe('Holding steady: no recent usage from 1 of 3 copies.');

    // The same hold a minute later counts up the row instead of adding one.
    await autoscaler.run();
    await autoscaler.run();
    expect(await AppScalingEvent.query().count()).toBe(1);
    expect((await AppScalingEvent.query().sole()).repeats).toBe(2);

    await ServiceSample.query().delete();
    await runningCopies(await fresh(machine), 3, 30.0);
    await live.replicate().forceFill({ id: crypto.randomUUID(), state: 'running', finished_at: null }).save();
    expect((await autoscaler.decide(await fresh(machine), 'shop'))!.reason.english()).toBe('Holding steady: the app is deploying.');
    await DaemonJob.query().where('state', 'running').update({ state: 'succeeded' });

    // 8 GB, 7.5 GB used: no room for a copy of 125 MB beside the reserve.
    await machine.forceFill({ memory_used_mb: 7600 }).save();
    let decision = (await autoscaler.decide(await fresh(machine), 'shop'))!;
    expect(decision.action).toBe('hold');
    expect(decision.reason.english()).toContain('hasn’t the memory for another copy (about 125 MB)');

    // Room for one: it goes up by one, not the three CPU asks for.
    await machine.forceFill({ memory_used_mb: 7200 }).save();
    decision = (await autoscaler.decide(await fresh(machine), 'shop'))!;
    expect(decision).toMatchObject({ action: 'up', from: 3, to: 4 });
    expect(decision.reason.english().endsWith('Only 1 more fit in web-1’s memory.')).toBe(true);

    // A machine that isn't reporting is left alone.
    await machine.forceFill({ last_seen_at: now().subHours(1) }).save();
    expect((await autoscaler.decide(await fresh(machine), 'shop'))!.reason.english()).toBe('Holding steady: web-1 isn’t reporting.');
    expect(sentScaleJobs()).toEqual([]);
});

test('the autoscaler keeps an app within its limits, and refuses one that became unsafe', async () => {
    const [workspace, machine] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 2, 3, 60);
    await runningCopies(machine, 1, 1.0);

    await Autoscaler.make().run();
    expect(sentScaleJobs()[0].replicas).toBe(2);
    expect((await AppScalingEvent.query().sole()).reason).toBe('Below the minimum of 2.');

    const settings = structuredClone((await fresh(machine)).app_settings) as Bag;
    settings.shop.schedules = [{ id: 'abc123', command: 'true', cron: '* * * * *' }];
    await machine.forceFill({ app_settings: settings }).save();
    await scaleFinished(2);
    await Autoscaler.make().run();
    expect(only(await latestEvent(), ['action', 'reason'])).toEqual({
        action: 'refused', reason: 'This app runs scheduled commands, which have to run once. Move them to an app of their own first.',
    });

    // Whoever turned it on lost the right to manage machines.
    settings.shop.schedules = [];
    settings.shop.scaling.min = 3;
    const other = await UserFactory.new().create();
    await workspace.members().attach(other.id, { role: 'viewer' });
    settings.shop.scaling.user_id = other.id;
    await machine.forceFill({ app_settings: settings }).save();
    await Autoscaler.make().run();
    expect((await latestEvent()).reason).toBe('Whoever turned on auto-scaling can no longer manage machines. Turn it on again as someone who can.');
    expect(sentScaleJobs()).toHaveLength(1);
});

test('turning on auto-scaling is logged, and the Scaling tab shows the log with CPU a copy', async () => {
    const [workspace, machine, url] = await scaledApp();
    await runningCopies(machine, 1, 10.0);

    const response = (await actingAs(await ownerOf(workspace)).putJson(url, { mode: 'auto', min: 1, max: 5, cpu_target: 65 })).assertOk();
    expect(response.json('jobId')).toBeNull();
    expect(response.json('setting')).toMatchObject({ mode: 'auto', min: 1, max: 5, cpuTarget: 65, userId: null });
    expect(response.json('events.0.reason')).toBe('Auto-scaling is on: 1 to 5 copies, aiming for 65% CPU a copy.');
    expect(response.json('cpu')).toEqual(40);
    expect((await AppScaling.setting(await fresh(machine), 'shop')).userId).toBe(workspace.owner_id);
});

test('a scaled app’s copies are listed as the app, not as services of their own', async () => {
    expect(AppReleases.parse('serveros-shop-aaaaaaaaaaaa-c3')).toEqual({ app: 'shop', commit: 'aaaaaaaaaaaa', copy: 3 });
    expect(AppReleases.parse('serveros-shop-aaaaaaaaaaaa-b-c2')).toEqual({ app: 'shop', commit: 'aaaaaaaaaaaa', copy: 2 });
    expect(AppReleases.parse('serveros-shop-aaaaaaaaaaaa')).toEqual({ app: 'shop', commit: 'aaaaaaaaaaaa', copy: 1 });

    const [, machine] = await scaledApp();
    await runningCopies(machine, 3);
    const visible = await AppReleases.visible(await fresh(machine));
    expect(visible.map((service) => service.name)).toEqual(['serveros-shop-aaaaaaaaaaaa']);
    expect((await AppReleases.find(await fresh(machine), 'shop'))!.name).toBe('serveros-shop-aaaaaaaaaaaa');
    expect(await AppScaling.containers(await fresh(machine), 'shop')).toHaveLength(3);
});

test('a scale up that took a while isn’t followed by another for the same spike', async () => {
    const [workspace, machine] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 1, 8, 60);
    await runningCopies(machine, 4);
    // Asked for two minutes ago, done now: the copies' health checks were slow.
    const job = await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, kind: 'scale', service: 'shop', state: 'succeeded',
        log: [], result: { replicas: 4 }, finished_at: now(), command: { job: { type: 'scale', service: 'shop', replicas: 4 } },
    });
    await (await AppScaling.record(machine, 'shop', 'up', 2, 4, 'spike', null, job)).forceFill({ created_at: now().subMinutes(2) }).save();
    // Before it was done, 2 copies at 120%; since, 4 at 30%.
    const at = now().getTimestamp();
    for (let ts = at - 120; ts < at; ts += 15) {
        for (const id of ['000000000001', '000000000002']) await sample(machine, `docker:${id}`, ts, 30.0);
    }
    travel(61).seconds();
    await machine.forceFill({ last_seen_at: now() }).save();
    for (let ts = at; ts <= at + 61; ts += 15) {
        for (const id of ['000000000001', '000000000002', '000000000003', '000000000004']) await sample(machine, `docker:${id}`, ts, 7.5);
    }

    const decision = await decide(machine);
    expect(decision.action).toBe('hold');
    expect(decision.metrics!.cpu).toEqual(30);
});

test('after the machine says it hasn’t the memory, the autoscaler waits before asking again', async () => {
    const [workspace, machine] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 1, 6, 60);
    await setReplicas(machine, 2);
    await runningCopies(machine, 2, 30.0);
    const job = await failedScale(machine, 4);
    await AppScaling.record(machine, 'shop', 'up', 2, 4, 'spike', null, job);

    expect((await decide(machine)).reason.english()).toBe('Holding steady: web-1 said it hasn’t the memory for another copy.');
    travel(9).minutes();
    await machine.forceFill({ last_seen_at: now() }).save();
    await ServiceSample.query().delete();
    await runningCopies(await fresh(machine), 2, 30.0);
    expect((await decide(machine)).action).toBe('up');
});

test('a change that matches what runs still waits for a scale being made', async () => {
    const [workspace, machine, url] = await scaledApp();
    const owner = await ownerOf(workspace);
    await runningCopies(machine, 1);
    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 3 })).assertOk();

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 1 })).assertUnprocessable()
        .assertJsonValidationErrors({ scaling: 'shop is already being scaled. Try again once that’s finished.' });
    expect((await AppScaling.setting(await fresh(machine), 'shop')).replicas).toBe(3);
});

test('holds that differ only in their numbers count up one row', async () => {
    const [, machine] = await scaledApp();
    await AppScaling.record(machine, 'shop', 'hold', 3, 3, ScalingReason.of('CPU is :cpu% a copy, near the :target% target.', { cpu: 54.2, target: 60 }), { cpu: 54.2 });
    await AppScaling.record(machine, 'shop', 'hold', 3, 3, ScalingReason.of('CPU is :cpu% a copy, near the :target% target.', { cpu: 51.9, target: 60 }), { cpu: 51.9 });

    const event = await AppScalingEvent.query().sole();
    expect(event.repeats).toBe(2);
    expect(event.reason).toBe('CPU is 51.9% a copy, near the 60% target.');
    expect((event.metrics as Bag).cpu).toEqual(51.9);
});

test('the autoscaler waits on a memory refusal below the minimum too, and while another app on the machine scales', async () => {
    const [workspace, machine] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 3, 6, 60);
    await runningCopies(machine, 1, 1.0);
    const job = await failedScale(machine, 3, now().subMinutes(1));
    await AppScaling.record(machine, 'shop', 'up', 1, 3, 'Below the minimum of 3.', null, job);
    expect((await decide(machine)).reason.english()).toBe('Holding steady: web-1 said it hasn’t the memory for another copy.');

    travel(11).minutes();
    await machine.forceFill({ last_seen_at: now() }).save();
    await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, kind: 'scale', service: 'blog', state: 'running',
        log: [], command: { job: { type: 'scale', service: 'blog', replicas: 2 } },
    });
    expect((await decide(machine)).reason.english()).toBe('Below the minimum of 3. Holding steady: blog is being scaled on web-1.');
});

test('a deploy counts as a change, so new copies’ first minutes never scale an app down', async () => {
    const [workspace, machine, , live] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 1, 6, 60);
    await setReplicas(machine, 4);
    await runningCopies(machine, 4, 2.5);
    await live.forceFill({ finished_at: now().subMinutes(2), result: { replicas: 4 } }).save();

    expect((await decide(machine)).reason.english())
        .toBe('CPU peaked at 10% a copy, so one fewer would do, but the last change was under 10 minutes ago.');
});

test('a held deploy, and a deploy tried again, carry the copies the app should run now', async () => {
    const [workspace, machine, , live] = await scaledApp();
    const owner = await ownerOf(workspace);
    const settings: Bag = { shop: { scaling: { mode: 'manual', replicas: 3 } } };
    await machine.forceFill({ app_settings: settings }).save();
    const command = live.command as Bag;
    await live.forceFill({ command: { ...command, job: { ...command.job, replicas: 9 } } }).save();

    await DaemonJobQueue.make().retry((await live.fresh())!, owner);
    expect(sentScaleJobs('deploy')[0].replicas).toBe(3);

    const held = await DaemonJobQueue.make().deploy(await fresh(machine), owner, (live.command as Bag).job, { hold: true });
    settings.shop.scaling.replicas = 2;
    await machine.forceFill({ app_settings: settings }).save();
    await DaemonJobQueue.make().release((await held.fresh())!);
    expect(sentScaleJobs('deploy')[1].replicas).toBe(2);
});

test('one app’s failure is reported and the autoscaler carries on with the next', async () => {
    Exceptions.fake();
    const [workspace, first] = await scaledApp();
    await autoscaleOn(first, await ownerOf(workspace), 2, 4);
    const [other, second] = await scaledApp();
    await autoscaleOn(second, await ownerOf(other), 2, 4);
    DaemonJob.creating((job: DaemonJob) => {
        if (job.machine_id === first.id) throw new Error('boom');
    });

    try {
        const done = await Autoscaler.make().run();

        Exceptions.assertReported(Error);
        expect(done.up).toBe(1);
        expect(((await DaemonJob.query().where('kind', 'scale').where('machine_id', second.id).sole()).command as Bag).job.replicas).toBe(2);
    } finally {
        DaemonJob.flushEventListeners();
    }
});

test('a scale down needs usage over the whole ten minutes, and over its maximum goes down even after a memory refusal', async () => {
    const [workspace, machine] = await scaledApp();
    const owner = await ownerOf(workspace);
    await autoscaleOn(machine, owner, 1, 6, 60);
    await setReplicas(machine, 4);
    // Only the last two minutes reported, after a gap.
    await runningCopies(machine, 4, 2.5, 120);
    expect((await decide(machine)).reason.english())
        .toBe('Holding steady: usage doesn’t cover the last 10 minutes yet, so it can’t tell one fewer copy would do.');

    // From both ends of the window, with the minutes between missing.
    const at = now().getTimestamp();
    for (let n = 1; n <= 4; n++) {
        for (const ts of [at - 590, at - 575]) await sample(machine, `docker:${pad(n)}`, ts, 2.5);
    }
    expect((await decide(machine)).reason.english())
        .toBe('Holding steady: usage doesn’t cover the last 10 minutes yet, so it can’t tell one fewer copy would do.');

    await autoscaleOn(await fresh(machine), owner, 1, 3, 60);
    const job = await failedScale(machine, 5, now().subMinutes(1));
    await AppScaling.record(machine, 'shop', 'up', 4, 5, 'spike', null, job);
    expect(await decide(machine)).toMatchObject({ action: 'down', from: 4, to: 3 });
});

test('copies aren’t added by hand while another app on the machine is being scaled', async () => {
    const [workspace, machine, url] = await scaledApp();
    await runningCopies(machine, 1);
    await DaemonJob.query().create({
        id: crypto.randomUUID(), machine_id: machine.id, kind: 'scale', service: 'blog', state: 'running',
        log: [], command: { job: { type: 'scale', service: 'blog', replicas: 2 } },
    });

    (await actingAs(await ownerOf(workspace)).putJson(url, { mode: 'manual', replicas: 2 })).assertUnprocessable()
        .assertJsonValidationErrors({ scaling: 'blog is being scaled on web-1. Add copies once that’s finished.' });
});

test('with no daemon release set for scaling, no machine scales and apps have no Scaling tab', async () => {
    const [workspace, machine, url] = await scaledApp();
    expect((await AppPage.props(machine, 'shop'))!.canScale).toBe(true);

    config({ 'daemon.scaling_since': null });
    expect(DaemonJobQueue.canScale(machine)).toBe(false);
    expect((await AppPage.props(machine, 'shop'))!.canScale).toBe(false);
    (await actingAs(await ownerOf(workspace)).putJson(url, { mode: 'manual', replicas: 2 })).assertUnprocessable();
    expect(sentScaleJobs()).toEqual([]);
});

test('the workspace’s copy limit caps what can be set, and brings down an app set higher', async () => {
    const [workspace, machine, url] = await scaledApp();
    const owner = await ownerOf(workspace);
    await runningCopies(machine, 1);
    const plans = entitlements();
    app.instance('entitlements', {
        active: (w: Workspace) => plans.active(w),
        has: (w: Workspace, feature: Feature) => plans.has(w, feature),
        limit: (w: Workspace, limit: Limit) => (limit === Limit.AppCopies ? 3 : plans.limit(w, limit)),
    } satisfies Entitlements);

    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 4 })).assertUnprocessable()
        .assertJsonValidationErrors({ replicas: 'Run between 1 and 3 copies.' });
    (await actingAs(owner).getJson(url)).assertOk().assertJsonPath('max', 3);

    await autoscaleOn(machine, owner, 2, 8);
    expect(await AppScaling.setting(await fresh(machine), 'shop')).toMatchObject({ min: 2, max: 3 });
    await setReplicas(machine, 5);
    expect(await decide(machine)).toMatchObject({ action: 'down', from: 5, to: 3 });
});

test('a save waits for the autoscaler, and the autoscaler skips an app being saved', async () => {
    const [workspace, machine, url] = await scaledApp();
    const owner = await ownerOf(workspace);
    await autoscaleOn(machine, owner, 2, 4);
    await runningCopies(machine, 1);

    AppScaling.lockWait = 0;
    try {
        const lock = AppScaling.lock(machine, 'shop');
        expect(await lock.get()).toBe(true);
        await Autoscaler.make().run();
        expect(sentScaleJobs()).toEqual([]);
        (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 2 })).assertUnprocessable()
            .assertJsonValidationErrors({ scaling: 'shop is already being scaled. Try again once that’s finished.' });

        await lock.release();
    } finally {
        AppScaling.lockWait = 5;
    }
    await Autoscaler.make().run();
    expect(sentScaleJobs()[0].replicas).toBe(2);
});

test('copies that stopped are started again, for an app on auto and one scaled by hand', async () => {
    const [workspace, machine, url] = await scaledApp();
    const owner = await ownerOf(workspace);
    await autoscaleOn(machine, owner, 1, 6, 60);
    await setReplicas(machine, 3);
    await runningCopies(machine, 2, 30.0);

    // Too soon after the last change to tell: it may still be starting.
    await machine.forceFill({ inventory_scanned_at: now().subMinutes(59) }).save();
    expect((await decide(machine)).reason.english()).toBe('Holding steady: usage is missing for 1 of 3 copies.');

    await machine.forceFill({ inventory_scanned_at: now() }).save();
    expect(await decide(machine)).toMatchObject({ action: 'up', from: 2, to: 3 });

    // By hand: the number set is sent again, and logged.
    (await actingAs(owner).putJson(url, { mode: 'manual', replicas: 3 })).assertOk();
    expect(sentScaleJobs()).toEqual([]);
    expect((await AppScaling.setting(await fresh(machine), 'shop')).userId).toBe(workspace.owner_id);
    await artisan('apps:autoscale').expectsOutputToContain('Scaled 1 app(s) up').assertSuccessful();
    expect(sentScaleJobs()[0].replicas).toBe(3);
    expect(only(await latestEvent(), ['action', 'from_replicas', 'to_replicas', 'reason'])).toEqual({
        action: 'up', from_replicas: 2, to_replicas: 3, reason: '1 of the app’s copies stopped: starting one again.',
    });

    // While that runs, and once all run, nothing more is sent.
    await artisan('apps:autoscale').assertSuccessful();
    await scaleFinished(3);
    await runningCopies(await fresh(machine), 3);
    travel(3).minutes();
    await machine.forceFill({ inventory_scanned_at: now(), last_seen_at: now() }).save();
    await artisan('apps:autoscale').assertSuccessful();
    expect(sentScaleJobs()).toHaveLength(1);
});

test('copies that keep stopping are started again three times in half an hour, then it holds', async () => {
    const [workspace, machine] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 1, 6);
    await setReplicas(machine, 3);
    await runningCopies(machine, 2, 30.0);

    for (let attempt = 1; attempt <= 3; attempt++) {
        await machine.forceFill({ inventory_scanned_at: now(), last_seen_at: now() }).save();
        await Autoscaler.make().run();
        expect(sentScaleJobs()).toHaveLength(attempt);
        // It started, and the copy stopped again.
        await scaleFinished(3);
        travel(3).minutes();
    }
    await machine.forceFill({ inventory_scanned_at: now(), last_seen_at: now() }).save();
    await Autoscaler.make().run();
    expect(sentScaleJobs()).toHaveLength(3);
    expect((await latestEvent()).reason).toBe('Holding steady: copies stopped again after being started 3 times in 30 minutes. Check the app’s logs.');
});

test('a copy limit left empty in a self-hosted panel’s .env is no limit', async () => {
    config({ 'serveros.self_hosted.app_copies': '' });
    expect(new SelfHostedEntitlements().limit(await WorkspaceFactory.new().create(), Limit.AppCopies)).toBeNull();
    config({ 'serveros.self_hosted.app_copies': '4' });
    expect(new SelfHostedEntitlements().limit(await WorkspaceFactory.new().create(), Limit.AppCopies)).toBe(4);
});

test('copies set by hand are never started again over a limit lowered since', async () => {
    const [workspace, machine, url] = await scaledApp();
    await runningCopies(machine, 1);
    (await actingAs(await ownerOf(workspace)).putJson(url, { mode: 'manual', replicas: 5 })).assertOk();
    await DaemonJob.query().where('kind', 'scale').update({ state: 'succeeded', result: JSON.stringify({ replicas: 5 }), finished_at: now().subMinutes(10) });
    config({ 'serveros.self_hosted.app_copies': 3 });
    app.instance('entitlements', new SelfHostedEntitlements());
    await runningCopies(await fresh(machine), 2);
    await machine.forceFill({ inventory_scanned_at: now() }).save();

    await Autoscaler.make().run();
    expect(sentScaleJobs()[1].replicas).toBe(3);
});

test('a scale up that keeps failing waits longer each time, then holds', async () => {
    const [workspace, machine] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 3, 6);
    await runningCopies(machine, 1);
    const fail = () => DaemonJob.query().where('kind', 'scale').where('state', 'queued')
        .update({ state: 'failed', error: JSON.stringify({ phase: 'health', message: 'the copy never answered' }), finished_at: now() });
    const seen = () => machine.forceFill({ last_seen_at: now() }).save();

    await Autoscaler.make().run();
    expect(sentScaleJobs()).toHaveLength(1);
    await fail();

    // Failed once: it waits 2 minutes.
    travel(1).minutes();
    await seen();
    await Autoscaler.make().run();
    expect(sentScaleJobs()).toHaveLength(1);
    expect((await latestEvent()).reason).toBe('Below the minimum of 3. Holding steady: the last scale-up failed, so it waits 2 minutes before trying again.');
    travel(2).minutes();
    await seen();
    await Autoscaler.make().run();
    expect(sentScaleJobs()).toHaveLength(2);
    await fail();

    // Twice: 4 minutes.
    travel(3).minutes();
    await seen();
    await Autoscaler.make().run();
    expect(sentScaleJobs()).toHaveLength(2);
    travel(2).minutes();
    await seen();
    await Autoscaler.make().run();
    expect(sentScaleJobs()).toHaveLength(3);
    await fail();

    // Three in a row: it holds until they're half an hour old.
    travel(10).minutes();
    await seen();
    await Autoscaler.make().run();
    expect(sentScaleJobs()).toHaveLength(3);
    expect((await latestEvent()).reason).toBe('Below the minimum of 3. Holding steady: the last 3 scale-ups failed within 30 minutes. Check the failed jobs and the app’s logs.');
});

test('removing the app takes its scaling and log with it, and removing an older release doesn’t', async () => {
    const [workspace, machine] = await scaledApp();
    const owner = await ownerOf(workspace);
    await autoscaleOn(machine, owner, 2, 4);
    await runningCopies(machine, 2);
    await AppScaling.record(machine, 'shop', 'up', 1, 2, 'earlier');
    const remove = async (key: string) => {
        const job = await DaemonJobQueue.make().queue(await fresh(machine), owner, 'service_remove', { type: 'service_remove', service: key, delete_data: false, delete_adopted_volumes: false }, key);
        (await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, {
            envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: job.id, state: 'succeeded', log: ['ok'], result: [] } }],
        })).assertOk();
    };

    // An older release of it.
    const inventory = structuredClone((await fresh(machine)).inventory) as Bag;
    inventory.services.push({ key: 'docker:old', name: 'serveros-shop-bbbbbbbbbbbb', kind: 'app', manager: 'docker', status: 'exited', ports: [] });
    await machine.forceFill({ inventory }).save();
    await remove('docker:old');
    expect((await AppScaling.setting(await fresh(machine), 'shop')).mode).toBe('auto');
    expect(await AppScalingEvent.query().count()).toBe(1);

    // The app itself.
    await remove('docker:000000000001');
    expect(((await fresh(machine)).app_settings as Bag).shop ?? {}).not.toHaveProperty('scaling');
    expect(await AppScalingEvent.query().count()).toBe(0);
});

test('schedules can’t be added to a scaled app', async () => {
    const [workspace, machine] = await scaledApp();
    const owner = await ownerOf(workspace);
    await autoscaleOn(machine, owner, 2, 4);

    (await actingAs(owner).putJson(`${workspace.url()}/machines/${machine.id}/apps/shop/schedules`, { schedules: [{ command: 'php artisan report', cron: '@daily' }] }))
        .assertUnprocessable()
        .assertJsonValidationErrors({ schedules: 'This app runs as several copies, and each would run its schedules. Turn off its scaling first, or move them to an app of their own.' });
});

test('with no daemon release set for scaling, the autoscaler reads nothing', async () => {
    const [workspace, machine] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 2, 4);
    config({ 'daemon.scaling_since': null });

    const { result, queries } = await withQueryLog(() => Autoscaler.make().run());
    expect(result).toEqual({ up: 0, down: 0, held: 0 });
    expect(queries).toEqual([]);
});

test('a scaled app counts as one service, and a copy that stops raises no alert', async () => {
    Notification.fake();
    const [, created] = await scaledApp();
    await runningCopies(created, 3);
    const machine = await fresh(created);
    expect(ServiceLabels.shownCount(machine, (machine.inventory as Bag).services)).toBe(1);

    const state: Bag = { running: ['docker:000000000001', 'docker:000000000002', 'docker:000000000003'] };
    const inventory = structuredClone(machine.inventory) as Bag;
    inventory.services[2].status = 'stopped';
    await machine.forceFill({ inventory }).save();
    await new ServiceWatcher().check(machine, state as never);

    // PHP's empty array: the port keeps `down` as a keyed map.
    expect(state.down).toEqual({});
    Notification.assertNothingSent();
});

test('the scaling log reads in the reader’s language', async () => {
    const [workspace, machine, url] = await scaledApp();
    const owner = await ownerOf(workspace);
    await AppScaling.record(machine, 'shop', 'hold', 2, 2, ScalingReason.of('Holding steady: :machine isn’t reporting.', { machine: 'web-1' }));
    await owner.forceFill({ locale: 'es' }).save();
    setLocale('es');

    try {
        expect((await AppScalingEvent.query().sole()).reason).toBe('Holding steady: web-1 isn’t reporting.');
        (await actingAs(owner).getJson(url)).assertOk()
            .assertJsonPath('events.0.reason', __('Holding steady: :machine isn’t reporting.', { machine: 'web-1' }, 'es'))
            .assertJsonPath('events.0.reason', (reason: string) => reason !== 'Holding steady: web-1 isn’t reporting.');
    } finally {
        setLocale('en');
    }
});

pestTest<[string]>('a deploy, or saving the settings again, starts the count of failed scale ups over', [['deployed again'], ['saved again']], async (how) => {
    const [workspace, machine, , live] = await scaledApp();
    const owner = await ownerOf(workspace);
    await autoscaleOn(machine, owner, 3, 6);
    await runningCopies(machine, 1);
    // Three scale ups failed in the last few minutes.
    for (let n = 1; n <= 3; n++) {
        const job = await DaemonJob.query().create({ id: crypto.randomUUID(), machine_id: machine.id, kind: 'scale', service: 'shop', state: 'failed',
            log: [], error: { phase: 'health', message: 'the copy never answered' }, finished_at: now().subMinutes(10 - n),
            command: { job: { type: 'scale', service: 'shop', replicas: 3 } } });
        await (await AppScaling.record(machine, 'shop', 'up', 1, 3, 'Below the minimum of 3.', null, job)).forceFill({ created_at: now().subMinutes(11 - n) }).save();
    }
    expect((await decide(machine)).reason.english())
        .toBe('Below the minimum of 3. Holding steady: the last 3 scale-ups failed within 30 minutes. Check the failed jobs and the app’s logs.');

    if (how === 'deployed again') {
        await DaemonJob.query().create({ ...only(live, ['machine_id', 'user_id', 'kind', 'service', 'state', 'log', 'result', 'command']), id: crypto.randomUUID(), finished_at: now() });
    } else {
        await AppScaling.record(machine, 'shop', 'manual', 1, 1, 'Auto-scaling is on: 3 to 6 copies, aiming for 60% CPU a copy.', null, null, owner);
    }
    expect(await decide(machine)).toMatchObject({ action: 'up', from: 1, to: 3 });
});

test('an app whose containers went without a removal has its scaling turned off, once its machine’s list is complete and late enough', async () => {
    const [workspace, machine] = await scaledApp();
    await autoscaleOn(machine, await ownerOf(workspace), 2, 4);
    const other = { key: 'docker:other0000001', name: 'redis', kind: 'container', manager: 'docker', status: 'running', ports: [], origin: 'found', details: [] };
    const list = (complete: boolean) => machine.forceFill({ inventory: { scanned_at: now().getTimestamp(), complete, listeners: [], services: [other] }, inventory_scanned_at: now() }).save();

    // A list that isn't complete, or comes just after a deploy, says nothing.
    await list(false);
    expect(await Autoscaler.vanished(await fresh(machine), 'shop')).toBe(false);
    await list(true);
    const deploy = await DaemonJob.query().where('kind', 'deploy').sole();
    await deploy.forceFill({ finished_at: now().subMinutes(1) }).save();
    expect(await Autoscaler.vanished(await fresh(machine), 'shop')).toBe(false);
    await deploy.forceFill({ finished_at: now().subHours(1) }).save();

    await Autoscaler.make().run();
    expect(sentScaleJobs()).toEqual([]);
    expect(((await fresh(machine)).app_settings as Bag).shop ?? {}).not.toHaveProperty('scaling');
    expect(only(await latestEvent(), ['action', 'reason']))
        .toEqual({ action: 'refused', reason: 'Scaling was turned off: web-1 no longer runs any container of shop. Deploy it again to scale it.' });
});

test('one machine’s odd app settings never stop the autoscaler for the others', async () => {
    const [, first] = await scaledApp();
    await first.forceFill({ app_settings: { junk: 'text', other: { scaling: 'on' } } }).save();
    const [other, second] = await scaledApp();
    await autoscaleOn(second, await ownerOf(other), 2, 4);

    const done = await Autoscaler.make().run();

    expect(done.up).toBe(1);
    expect(((await DaemonJob.query().where('kind', 'scale').where('machine_id', second.id).sole()).command as Bag).job.replicas).toBe(2);
});
