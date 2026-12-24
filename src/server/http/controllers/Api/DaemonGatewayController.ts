/**
 * App\Http\Controllers\Api\DaemonGatewayController (app/Http/Controllers/Api/DaemonGatewayController.php):
 * what serveros-gateway tells the panel about the machines it holds connections for
 * (port/FACTS.md §3). Every call carries `X-Gateway-Secret`.
 *
 *   hello   POST api/gateway/hello                  a daemon (re)connected: facts, settings it runs with
 *   ingest  POST api/gateway/machines/{uid}/ingest  envelopes: heartbeat, logs, facts, telemetry, inventory, job_update
 *   closed  POST api/gateway/machines/{uid}/closed  the connection closed
 *
 * The follow-ups of a finished job (afterJob) run once the response is ready (PHP's defer()).
 * Calls into later domains go through their stub modules, which keep PHP's guards and throw
 * NotPortedError past them (port/STUBS.md).
 */
import { timingSafeEqual } from 'node:crypto';
import { ApplyMachinePolicy } from '@/server/jobs/ApplyMachinePolicy';
import { PointCloudflareDomains } from '@/server/jobs/PointCloudflareDomains';
import { SyncGitLabHooks } from '@/server/jobs/SyncGitLabHooks';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { defer } from '@/server/laravel/defer';
import { isNumeric, mbSubstr } from '@/server/laravel/validation/support';
import { report } from '@/server/log';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Machine, type OtherProcesses, type OtherProcessGroup } from '@/server/models/Machine';
import { MachineSample } from '@/server/models/MachineSample';
import { ServiceSample } from '@/server/models/ServiceSample';
import { StatusPage } from '@/server/models/StatusPage';
import { TrafficRollup } from '@/server/models/TrafficRollup';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { NotPortedError } from '@/server/models/hooks/notPorted';
import { BackupRunner } from '@/server/support/Backups/BackupRunner';
import { DaemonFacts } from '@/server/support/DaemonFacts';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DatabaseConsole } from '@/server/support/Databases/DatabaseConsole';
import { AppNodes } from '@/server/support/Deploys/AppNodes';
import { AppScaling } from '@/server/support/Deploys/AppScaling';
import { DeployOnPush } from '@/server/support/Deploys/DeployOnPush';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { FileJobs } from '@/server/support/Files/FileJobs';
import { FixRunner } from '@/server/support/Fixes/FixRunner';
import { JobAlerts } from '@/server/support/Health/JobAlerts';
import { ImageUpdates } from '@/server/support/Images/ImageUpdates';
import { DokployData } from '@/server/support/Imports/Dokploy/DokployData';
import { Imports } from '@/server/support/Imports/Imports';
import { GitLabHooks } from '@/server/support/Integrations/GitLab/GitLabHooks';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
import { SecretRotation } from '@/server/support/Integrations/OpenBao/SecretRotation';
import { SentryReleases } from '@/server/support/Integrations/Sentry/SentryReleases';
import { SlackChat } from '@/server/support/Integrations/Slack/SlackChat';
import { LogIngest } from '@/server/support/Logs/LogIngest';
import { LogSkipRules } from '@/server/support/Logs/LogSkipRules';
import { CloudflareTunnel } from '@/server/support/Machines/CloudflareTunnel';
import { DaemonUpdateNotices } from '@/server/support/Machines/DaemonUpdateNotices';
import { MachineClones } from '@/server/support/Machines/MachineClones';
import { MachineMoves } from '@/server/support/Machines/MachineMoves';
import { InventoryShape } from '@/server/support/Machines/InventoryShape';
import { MachineDisks, type Disk } from '@/server/support/Machines/MachineDisks';
import { MachineMetadata } from '@/server/support/Machines/MachineMetadata';
import { MachineVitals, type Reading } from '@/server/support/Machines/MachineVitals';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';
import { MachineReadmes } from '@/server/support/Machines/Readme/MachineReadmes';
import { SshAccess } from '@/server/support/Machines/SshAccess';
import { StaleServices } from '@/server/support/Machines/StaleServices';
import { ProjectData } from '@/server/support/Projects/ProjectData';
import { ProjectLinks } from '@/server/support/Projects/ProjectLinks';
import { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';
import { ExistingSites } from '@/server/support/Traffic/ExistingSites';
import { TrafficSwitch } from '@/server/support/Traffic/TrafficSwitch';
import { WorkflowEngine } from '@/server/support/Workflows/WorkflowEngine';
import { WorkflowEvents } from '@/server/support/Workflows/WorkflowEvents';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { json } from '../../responses';
import type { Handler } from '../../types';

type Bag = Record<string, unknown>;

/** A group of other processes is listed once it uses this much CPU (percent of the machine) or memory. */
const OTHER_PROCESS_CPU = 0.5;

const OTHER_PROCESS_MEMORY = 64 * 1024 * 1024;

const FINISHED_JOB_STATES = ['succeeded', 'failed', 'cancelled', 'timed_out', 'refused'];

const RESCAN_AFTER = ['deploy', 'rollback', 'service_remove', 'service_repair', 'service_action', 'service_clone', 'adopt', 'unadopt', 'image_update', 'docker_prune', 'docker_install'];

/** is_array() of a decoded JSON value (a list or an object). */
const isRecord = (v: unknown): v is Bag => typeof v === 'object' && v !== null;

/** A PHP array's values (array_values). */
const values = (v: unknown): unknown[] => (Array.isArray(v) ? v : isRecord(v) ? Object.values(v) : []);

/** PHP (int) of a numeric value. */
const int = (v: unknown): number => Math.trunc(Number(v));

/** PHP (int) round($x): half away from zero. */
const roundInt = (x: number): number => Math.trunc(Math.sign(x) * Math.round(Math.abs(x)));

/** PHP round($x, 2) on a non-negative float. */
const round2 = (x: number): number => Number(`${Math.round(Number(`${Number(x.toPrecision(15))}e2`))}e-2`);

/** substr($s, 0, $n): bytes, as PHP counts them. */
const cutBytes = (s: string, n: number): string => Buffer.from(s).subarray(0, n).toString();

/** Resolve a support class from the container under its PHP name (a test can bind a fake there). */
function make<T>(phpClass: string, factory: () => T): T {
    return app.make<T>(phpClass, factory);
}

function hashEquals(known: string, user: string): boolean {
    const a = Buffer.from(known);
    const b = Buffer.from(user);
    return a.length === b.length && timingSafeEqual(a, b);
}

function authorised(req: Parameters<Handler>[0]): boolean {
    const secret = config('daemon.gateway_secret');

    return typeof secret === 'string' && secret !== '' && hashEquals(secret, String(req.header('X-Gateway-Secret') ?? ''));
}

const unauthorised = () => json({ error: 'Gateway authentication failed.', code: 'gateway_unauthorised' }, 401);

export const hello: Handler = async (req) => {
    if (!authorised(req)) return unauthorised();
    const data = await req.validate({
        serial: ['required', 'string', 'regex:/^[a-f0-9]{1,40}$/'],
        hello: ['required', 'array'],
        'hello.machine_id': ['required', 'uuid'],
        'hello.daemon_version': ['required', 'string', 'max:80'],
        'hello.supported_majors': ['required', 'array'],
        'hello.supported_majors.*': ['integer'],
        'hello.facts': ['required', 'array'],
        'hello.log_ip_masking': ['nullable', 'string', 'in:off,partial,hash'],
        'hello.log_skip': ['nullable', 'array'],
        'hello.security_watch': ['nullable', 'boolean'],
        'hello.error_reports': ['nullable', 'boolean'],
        'hello.discovery': ['nullable', 'boolean'],
        'hello.logs': ['nullable', 'boolean'],
        'hello.updates_automatic': ['nullable', 'boolean'],
        'hello.pinned_version': ['nullable', 'string', 'max:40'],
        'hello.proxy': ['nullable', 'string', 'in:caddy,nginx,apache,traefik,none'],
        'hello.deploy_secrets': ['nullable', 'boolean'],
        'hello.deploy_secrets_path': ['nullable', 'boolean'],
    });
    const said = data.hello as Bag;
    let machine = await Machine.query().where('certificate_serial', data.serial).where('uid', said.machine_id).first();
    if (machine === null) {
        return json({ error: 'No machine enrolled with that certificate.', code: 'certificate_unknown' }, 403);
    }
    if (!values(said.supported_majors).some((major) => major === 1)) {
        return json({ error: 'The daemon protocol is unsupported.', code: 'protocol_unsupported' }, 422);
    }

    await AppNodes.reported();
    const facts = said.facts as Bag;
    const versionBefore = machine.daemon_version;
    const set = (key: string) => said[key] !== undefined && said[key] !== null;
    await machine
        .forceFill({
            name: nameAfterHello(machine, facts),
            ...MachineMetadata.fromFacts(machine, facts, DaemonFacts.provider(facts)),
            daemon_version: said.daemon_version,
            // Older daemons leave it out, and would deploy without the settings `secrets` fills.
            deploy_secrets: said.deploy_secrets === true,
            // Older daemons leave it out, and would unwrap without asking OpenBao where a token was made.
            deploy_secrets_path: said.deploy_secrets_path === true,
            facts,
            ip_address: DaemonFacts.address(facts, machine.ip_address),
            last_seen_at: now(),
            connected_at: now(),
            disconnected_at: null,
            ...(set('log_skip') ? { log_skip: LogSkipRules.fromDaemon(said.log_skip as Bag) } : {}),
            ...(set('proxy') ? { proxy: said.proxy } : {}),
            ...(rebooted(machine, facts) ? { net_rx_bytes: null, net_tx_bytes: null } : {}),
        })
        .save();

    if (typeof versionBefore === 'string' && versionBefore !== machine.daemon_version) {
        await make('App\\Support\\Machines\\DaemonUpdateNotices', () => new DaemonUpdateNotices()).updated(machine, versionBefore, machine.daemon_version as string);
    }

    // A machine back from restarting with another's copy takes that machine's row now,
    // before it reports anything, so its reports land there.
    try {
        machine = await MachineMoves.make().saidHello(machine);
    } catch (e) {
        report(e);
    }

    const reported: Bag = {};
    for (const key of ['log_ip_masking', 'security_watch', 'error_reports', 'discovery', 'logs', 'updates_automatic']) {
        if (said[key] !== undefined && said[key] !== null) reported[key] = said[key];
    }
    const input = req.input('hello', {});
    if (isRecord(input) && 'pinned_version' in input) {
        reported.pinned_version = said.pinned_version ?? null;
    }
    await ApplyMachinePolicy.dispatch(machine.id, reported).delay(now().addSeconds(5));

    return json({
        machine_id: machine.uid,
        ack: {
            major: 1,
            panel_version: config('app.name'),
            last_seen_seq: null,
            mode: config('daemon.commands_enabled') ? 'managed' : 'read_only',
        },
    });
};

function rebooted(machine: Machine, facts: Bag): boolean {
    const before = (machine.facts as Bag | null)?.boot_ts ?? null;
    const current = facts.boot_ts ?? null;

    return isNumeric(before) && isNumeric(current) && Number(before) > 0 && Number(current) > 0 && Math.abs(int(current) - int(before)) > 60;
}

function nameAfterHello(machine: Machine, facts: Bag): string {
    const hostname = typeof facts.hostname === 'string' ? facts.hostname.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '') : '';
    const previous = (machine.facts as Bag | null)?.hostname ?? null;

    return hostname !== '' && machine.name === previous ? hostname : machine.name;
}

/** DaemonGatewayController::disks(): a sample's filesystems, cleaned like the machine page shows them. */
function disks(samples: unknown[], facts: unknown): Disk[] {
    const found = new Map<string, Disk>();
    for (const disk of samples.slice(0, 64)) {
        if (!isRecord(disk) || typeof disk.mount !== 'string' || !isNumeric(disk.used_bytes) || !isNumeric(disk.free_bytes)) {
            continue;
        }
        if (Number(disk.used_bytes) + Number(disk.free_bytes) >= MachineDisks.ABSURD) {
            continue;
        }
        const mount = cutBytes(disk.mount, 200);
        const used = Math.max(0, int(disk.used_bytes));
        found.set(mount, { mount, used, total: used + Math.max(0, int(disk.free_bytes)) });
    }

    return MachineDisks.clean([...found.values()], facts);
}

/** DaemonGatewayController::machineReading(). */
function machineReading(sample: Bag, facts: unknown): Reading {
    const current = now().getTimestamp();
    const ts = isNumeric(sample.ts) ? int(sample.ts) : current;
    const found = isRecord(sample.disks) ? disks(values(sample.disks), facts) : [];
    const count = (key: string) => (isNumeric(sample[key]) ? Math.max(0, int(sample[key])) : null);
    const load = isRecord(sample.load) ? values(sample.load) : [];

    return {
        ts: ts > current ? current : ts,
        cpu: isNumeric(sample.cpu_percent) ? round2(Math.max(0, Math.min(100, Number(sample.cpu_percent)))) : null,
        mem: isNumeric(sample.mem_used) ? Math.max(0, int(sample.mem_used)) : null,
        disk: MachineDisks.fullest(found),
        load:
            load.length === 3 && isNumeric(load[0]) && isNumeric(load[1]) && isNumeric(load[2])
                ? [round2(Math.max(0, Number(load[0]))), round2(Math.max(0, Number(load[1]))), round2(Math.max(0, Number(load[2])))]
                : null,
        processes: count('process_count'),
        rxBytes: count('net_rx_bytes'),
        txBytes: count('net_tx_bytes'),
    };
}

type ServiceStat = Record<'cpu' | 'memUsed' | 'memLimit' | 'pids' | 'netRx' | 'netTx' | 'startedAt' | 'restarts' | 'at', number | null>;

/** DaemonGatewayController::serviceStat(). */
function serviceStat(sample: Bag): ServiceStat {
    const count = (key: string) => (isNumeric(sample[key]) ? Math.max(0, int(sample[key])) : null);

    return {
        cpu: isNumeric(sample.cpu_percent) ? round2(Math.max(0, Math.min(100, Number(sample.cpu_percent)))) : null,
        memUsed: count('mem_used'),
        memLimit: count('mem_total'),
        pids: count('process_count'),
        netRx: count('net_rx_bytes'),
        netTx: count('net_tx_bytes'),
        startedAt: count('started_at'),
        restarts: count('restarts'),
        at: count('ts'),
    };
}

/** DaemonGatewayController::otherProcesses(). */
function otherProcesses(other: Bag): OtherProcesses {
    const usage = (from: Bag) => ({
        cpu: isNumeric(from.cpu_percent) ? round2(Math.max(0, Math.min(100, Number(from.cpu_percent)))) : 0,
        memUsed: isNumeric(from.mem_used) ? Math.max(0, int(from.mem_used)) : 0,
        processes: isNumeric(from.processes) ? Math.max(0, int(from.processes)) : 0,
    });

    const top: OtherProcessGroup[] = [];
    for (const group of values(other.top).slice(0, 30)) {
        if (!isRecord(group) || typeof group.name !== 'string' || group.name === '') continue;
        const row: OtherProcessGroup = {
            name: mbSubstr(group.name, 0, 64),
            user: typeof group.user === 'string' ? mbSubstr(group.user, 0, 64) : '',
            kernel: group.kernel === true,
            ...usage(group),
        };
        // Idle shells and session helpers say nothing about what is using the machine.
        if (row.cpu >= OTHER_PROCESS_CPU || row.memUsed >= OTHER_PROCESS_MEMORY) {
            top.push(row);
        }
    }

    return { ...usage(other), at: now().getTimestamp(), top };
}

async function recordServiceHistory(machine: Machine, services: Record<string, ServiceStat>): Promise<void> {
    if (!(await ServiceSample.due(machine))) return;

    const rows = Object.entries(services).map(([key, stat]) => ({
        machine_id: machine.id,
        service: key,
        ts: stat.at ?? now().getTimestamp(),
        cpu: stat.cpu,
        mem_used: stat.memUsed,
        net_rx: stat.netRx,
        net_tx: stat.netTx,
        pids: stat.pids,
    }));

    await ServiceSample.query().insert(rows);
}

function withoutService(inventory: Bag, key: string): Bag {
    const services = values(inventory.services).filter(isRecord);
    const removed = services.find((service) => (service.key ?? null) === key);
    const details = (service: Bag) => (isRecord(service.details) ? service.details : {});
    const project = removed !== undefined ? (details(removed).compose_project ?? null) : null;

    return {
        ...inventory,
        services: services.filter((service) => (service.key ?? null) !== key && (project === null || (details(service).compose_project ?? null) !== project)),
    };
}

function withAdopted(inventory: Bag, key: string): Bag {
    return {
        ...inventory,
        services: values(inventory.services).map((service) => {
            if (isRecord(service) && (service.key ?? null) === key) {
                return { ...service, details: { ...(isRecord(service.details) ? service.details : {}), managed: 'true' } };
            }
            return service;
        }),
    };
}

async function owner(machine: Machine): Promise<User | null> {
    const workspace = await machine.related<Workspace | null>('workspace');
    return workspace === null ? null : await workspace.related<User | null>('owner');
}

async function rescan(machine: Machine, after: DaemonJob): Promise<void> {
    const user = (await after.related<User | null>('user')) ?? (await owner(machine));
    const queue = DaemonJobQueue.make();

    if (user === null || (await queue.unavailable(machine)) !== null) {
        await machine.forceFill({ rescan_wanted_at: now() }).save();
        return;
    }

    try {
        await queue.queue(machine, user, 'discover', { type: 'discover' }, null, 120);
        if (machine.rescan_wanted_at != null) {
            await machine.forceFill({ rescan_wanted_at: null }).save();
        }
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        report(e);
        await machine.forceFill({ rescan_wanted_at: now() }).save();
    }
}

async function rescanIfStillWanted(machine: Machine): Promise<void> {
    const user = await owner(machine);
    const queue = DaemonJobQueue.make();
    if (machine.rescan_wanted_at!.lt(now().subHour()) || user === null) {
        await machine.forceFill({ rescan_wanted_at: null }).save();
        return;
    }
    if ((await queue.unavailable(machine)) !== null) return;

    try {
        await queue.queue(machine, user, 'discover', { type: 'discover' }, null, 120);
        await machine.forceFill({ rescan_wanted_at: null }).save();
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        report(e);
    }
}

async function startSetupScan(machine: Machine): Promise<void> {
    const user = await owner(machine);
    const queue = DaemonJobQueue.make();
    if (user === null || (await queue.unavailable(machine)) !== null) return;

    try {
        await queue.queue(machine, user, 'package_updates', { type: 'package_updates', apply: false, security_only: false }, null, 180);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
    }
}

/** What a finished job sets going, once the response is ready (PHP's defer()). */
async function afterJob(job: DaemonJob): Promise<void> {
    // Always, not only when the whole report was taken: the job is saved already, and the machine doesn't send a report
    // the panel turned down again, so what follows the job would never run.
    await defer(async () => {
        await DaemonJobQueue.make().followUp(job);
        if (job.kind === 'network') {
            await make('App\\Support\\Projects\\ProjectNetwork', () => new ProjectNetwork()).jobFinished(job);
        }
        const machine = await job.related<Machine>('machine');
        if (['deploy', 'rollback'].includes(job.kind) && typeof job.service === 'string') {
            await make('App\\Support\\Deploys\\DeployOnPush', () => DeployOnPush).release(machine, job.service);
        }
        // Copies on other machines move on; their trouble never stops what follows.
        if (['deploy', 'rollback', 'scale', 'upstreams', 'retire'].includes(job.kind)) {
            try {
                await make('App\\Support\\Deploys\\AppNodes', () => new AppNodes()).jobFinished(job);
            } catch (e) {
                report(e);
            }
        }
        if (job.kind === 'deploy') {
            await make('App\\Support\\Projects\\ProjectLinks', () => new ProjectLinks()).deployFinished(job);
            await make('App\\Support\\Projects\\ProjectData', () => new ProjectData()).deployFinished(job);
            await Imports.jobFinished(job);
        }
        if (job.kind === 'service_exec') {
            await make('App\\Support\\Projects\\ProjectData', () => new ProjectData()).jobFinished(job);
        }
        if (['service_exec', 'adopt', 'unadopt'].includes(job.kind)) {
            await DokployData.make().jobFinished(job);
        }
        // A move moves on, and its trouble never stops what follows either.
        if (['backup_receiver', 'deploy', 'backup_to', 'restore', 'service_action', 'service_remove', 'firewall_rule', 'tunnel', ...MachineClones.KINDS].includes(job.kind)) {
            try {
                await MachineMoves.make().jobFinished(job);
            } catch (e) {
                report(e);
            }
        }
        await PointCloudflareDomains.afterJob(job);
        await make('App\\Support\\Integrations\\Sentry\\SentryReleases', () => new SentryReleases()).jobFinished(job);
        await make('App\\Support\\Integrations\\Slack\\SlackChat', () => new SlackChat()).jobFinished(job);
        if (job.workflow_run_id != null) {
            await make('App\\Support\\Workflows\\WorkflowEngine', () => new WorkflowEngine()).jobFinished(job);
        }
        if (job.agent_fix_id != null) {
            await make('App\\Support\\Fixes\\FixRunner', () => new FixRunner()).jobFinished(job);
        }
        if (job.kind === 'deploy' && typeof job.service === 'string') {
            const outcome = job.state === 'succeeded' ? 'succeeded' : 'failed';
            await make('App\\Support\\Workflows\\WorkflowEvents', () => new WorkflowEvents()).dispatch(
                machine.workspace_id,
                'deploy.finished',
                `${job.service} on ${machine.name} ${outcome === 'succeeded' ? 'deployed' : 'failed to deploy'}`,
                { machine_id: machine.id, machine: machine.name, service: job.service, outcome, job_id: job.id },
            );
            await JobAlerts.make().deployFinished(job);
        }
    }, { always: true });
}

export const ingest: Handler = async (req) => {
    if (!authorised(req)) return unauthorised();
    const machine = await Machine.query().where('uid', String(req.routeParameter('uid'))).first();
    if (machine === null) {
        return json({ error: 'Machine not found.', code: 'machine_unknown' }, 404);
    }
    const data = await req.validate({
        envelopes: ['required', 'array', 'max:200'],
        'envelopes.*.v': ['required', 'integer', 'in:1'],
        'envelopes.*.kind': ['required', 'string', 'max:40'],
        'envelopes.*.payload': ['required', 'array'],
    });

    // After a gap in every machine's reports, all get time to come back.
    await AppNodes.reported();
    let changes: Bag = { last_seen_at: now(), disconnected_at: null };
    let traffic: unknown[] = [];
    let rescanFor: DaemonJob | null = null;
    const firstInventory = machine.inventory == null;
    const vitals = MachineVitals.of(machine);
    for (const envelope of values(data.envelopes) as Bag[]) {
        const payload = envelope.payload as Bag;
        switch (envelope.kind) {
            case 'heartbeat':
                if (typeof payload.daemon_version === 'string') {
                    changes.daemon_version = cutBytes(payload.daemon_version, 80);
                }
                break;
            case 'logs':
                await LogIngest.store(machine, payload);
                break;
            case 'event':
                if (payload.kind === SecretReferences.TOKEN_USED) await SecretReferences.tokenUsed(machine, payload);
                else if (payload.kind === SecretReferences.TOKEN_MISMATCH) await SecretReferences.tokenMismatch(machine, payload);
                else if (payload.kind === SecretReferences.TOKEN_INVALID) await SecretReferences.tokenInvalid(machine, payload);
                break;
            case 'facts':
                changes.facts = payload;
                changes = { ...changes, ...MachineMetadata.fromFacts(machine, payload, DaemonFacts.provider(payload)) };
                changes.ip_address = DaemonFacts.address(payload, machine.ip_address);
                break;
            case 'telemetry': {
                const services: Record<string, ServiceStat> = {};
                const readings: Reading[] = [];
                for (const sample of values(payload.samples)) {
                    if (!isRecord(sample)) continue;
                    if (typeof sample.service === 'string') {
                        services[cutBytes(sample.service, 300)] = serviceStat(sample);
                        continue;
                    }
                    if (sample.cpu_percent !== undefined && sample.cpu_percent !== null && isNumeric(sample.cpu_percent)) {
                        changes.cpu_percent = Math.max(0, Math.min(100, roundInt(Number(sample.cpu_percent))));
                    }
                    if (sample.mem_used !== undefined && sample.mem_used !== null && isNumeric(sample.mem_used)) {
                        changes.memory_used_mb = Math.max(0, Math.floor(Number(sample.mem_used) / 1048576));
                    }
                    if (isRecord(sample.disks)) {
                        const found = disks(values(sample.disks), changes.facts ?? machine.facts);
                        changes.disks = found;
                        changes.disk_percent = MachineDisks.fullest(found);
                    }
                    readings.push(machineReading(sample, changes.facts ?? machine.facts));
                }
                await MachineSample.record(machine, vitals.count(readings));
                changes = { ...changes, ...vitals.changes() };
                if (isRecord(payload.traffic)) {
                    // Each site's minutes, counted from the proxy's access logs: stored together below.
                    traffic = [...traffic, ...values(payload.traffic).slice(0, Math.max(0, TrafficRollup.MAX_PER_REQUEST - traffic.length))];
                }
                if (isRecord(payload.traffic_sites)) {
                    // The sites the machine's own web server configs serve, all of them.
                    changes.traffic_sites = ExistingSites.stored(payload.traffic_sites as unknown[] | Bag);
                }
                if (isRecord(payload.other)) {
                    // What runs outside the services, measured beside them.
                    changes.other_processes = otherProcesses(payload.other);
                }
                const keys = Object.keys(services);
                if (keys.length > 0) {
                    const kept = Object.fromEntries(keys.slice(0, 200).map((key) => [key, services[key]]));
                    changes.service_stats = kept;
                    await recordServiceHistory(machine, kept);

                    const statusPage = await StatusPage.recordingFor(machine);
                    if (statusPage !== null) {
                        await statusPage.recordSnapshot(Object.keys(kept));
                    }
                }
                break;
            }
            case 'inventory': {
                // Kept as the protocol says it is, whatever was sent: everything that reads an inventory relies on its shape.
                const inventory = InventoryShape.clean(payload);
                if (inventory === null) {
                    return json({ error: 'Invalid inventory report.', code: 'inventory_invalid' }, 422);
                }
                const scannedAt = inventory.scanned_at ?? 0;
                if (Number(scannedAt) >= (machine.inventory_scanned_at == null ? 0 : machine.inventory_scanned_at.getTimestamp())) {
                    await ServiceLabels.followGroups(machine, changes.inventory ?? machine.inventory, inventory);
                    changes.inventory = inventory;
                    changes.inventory_scanned_at = now().setTimestamp(int(inventory.scanned_at ?? Math.floor(Date.now() / 1000)));
                    changes.rescan_wanted_at = null;
                    changes.services_count = ServiceLabels.shownCount(machine, values(inventory.services));
                }
                break;
            }
            case 'job_update': {
                const jobId = payload.job_id ?? null;
                let state = payload.state ?? null;
                state = state === 'accepted' ? 'queued' : state;
                if (typeof jobId !== 'string' || typeof state !== 'string' || !['queued', 'running', 'succeeded', 'failed', 'cancelled', 'timed_out', 'refused'].includes(state)) {
                    return json({ error: 'Invalid job update.', code: 'job_update_invalid' }, 422);
                }
                const job = await DaemonJob.query().where('machine_id', machine.id).whereKey(jobId).first();
                if (job === null) {
                    return json({ error: 'Job not found for this machine.', code: 'job_unknown' }, 404);
                }
                job.setRelation('machine', machine);
                const finished = FINISHED_JOB_STATES.includes(state);
                // Someone stopped waiting on it, but the machine kept going:
                // its final word is how it really went, so that's kept.
                let late = false;
                if (FINISHED_JOB_STATES.includes(job.state)) {
                    if (!job.stoppedWaiting() || !finished) break;
                    late = true;
                }
                let lines = values(payload.log).filter((line): line is string => typeof line === 'string');
                if (late) {
                    lines.push(
                        state === 'cancelled'
                            ? 'The machine cancelled it after ServerOS stopped waiting.'
                            : 'The machine finished it after ServerOS stopped waiting: this is how it went.',
                    );
                }
                if (job.kind === 'database_query' && lines.length > 0) {
                    // The database's rows, and the query itself: kept encrypted until read.
                    lines = [DatabaseConsole.seal(lines)];
                }
                const log = [...(job.log ?? []), ...lines].slice(-500);
                const result = isRecord(payload.result) ? payload.result : null;
                await job
                    .forceFill({
                        state,
                        phase: typeof payload.phase === 'string' ? cutBytes(payload.phase, 80) : job.phase,
                        progress: isNumeric(payload.progress) ? Math.max(0, Math.min(100, int(payload.progress))) : job.progress,
                        log,
                        result: result !== null ? FileJobs.seal(job, result) : job.result,
                        error: isRecord(payload.error) ? payload.error : late && state === 'succeeded' ? null : job.error,
                        finished_at: finished ? now() : null,
                        acknowledged_at: job.acknowledged_at ?? now(),
                    })
                    .save();

                if (finished) {
                    await FileJobs.forgetContent(job);
                    await afterJob(job);
                    if (state === 'succeeded' && PackageUpdates.KINDS.includes(job.kind)) {
                        await PackageUpdates.ingest(job);
                    }
                    if (job.kind === 'image_update') {
                        await ImageUpdates.finished(job);
                    }
                    try {
                        await SecretRotation.deployed(job);
                    } catch (e) {
                        // The job is already saved as finished, so a resend would be dropped: what follows still has to run.
                        report(e);
                    }
                    if (job.kind === SshAccess.KIND) {
                        await SshAccess.finished(job);
                    }
                    await StaleServices.ingest(job);
                }

                if (job.kind === 'backup_to') {
                    await BackupRunner.record(job);
                } else if (job.kind === 'backup_receiver') {
                    await BackupRunner.recordReceiver(job);
                } else if (job.kind === 'restore') {
                    await BackupRunner.recordRestore(job);
                } else if (job.kind === 'deploy') {
                    await BackupRunner.recordPreDeploy(job);
                } else if (job.kind === 'rollback') {
                    await BackupRunner.recordRollback(job);
                }

                if (state === 'succeeded' && job.kind === 'docker_install' && typeof result?.version === 'string') {
                    await machine.forceFill({ facts: { ...((machine.facts as Bag | null) ?? {}), docker_version: cutBytes(result.version, 40) } }).save();
                }

                if (state === 'succeeded' && RESCAN_AFTER.includes(job.kind)) {
                    rescanFor = job;
                }

                if (['failed', 'timed_out'].includes(state) && job.kind === 'firewall_rule') {
                    rescanFor = job;
                }

                if (state === 'succeeded' && job.kind === 'service_remove' && typeof job.service === 'string') {
                    const inventory = (changes.inventory ?? machine.inventory) as Bag | null;
                    if (isRecord(inventory)) {
                        const left = withoutService(inventory, job.service);
                        changes.inventory = left;
                        changes.services_count = ServiceLabels.shownCount(machine, values(left.services));
                        const user = await job.related<User | null>('user');
                        try {
                            await AppScaling.removed(machine, job.service, inventory, user);
                        } catch (e) {
                            if (e instanceof NotPortedError) throw e;
                            report(e);
                        }
                        try {
                            if (await make('App\\Support\\Integrations\\GitLab\\GitLabHooks', () => new GitLabHooks()).removed(machine, job.service, inventory, left)) {
                                await SyncGitLabHooks.dispatch(machine.workspace_id);
                            }
                        } catch (e) {
                            if (e instanceof NotPortedError) throw e;
                            report(e);
                        }
                    }
                }

                const proxy = result?.proxy ?? '';
                if (state === 'succeeded' && job.kind === 'deploy' && typeof proxy === 'string' && Object.hasOwn(Machine.PROXIES, proxy)) {
                    changes.proxy = proxy;
                }

                const firewall = state === 'succeeded' && job.kind === 'firewall_rule' ? InventoryShape.firewall(result?.firewall) : null;
                if (firewall !== null) {
                    const inventory = (changes.inventory ?? machine.inventory) as Bag | null;
                    if (isRecord(inventory)) {
                        changes.inventory = { ...inventory, firewall };
                    }
                }

                if (job.kind === CloudflareTunnel.KIND && finished) {
                    // The token has done its job: it doesn't stay in the panel.
                    const command = job.command as Bag | null;
                    const spec = isRecord(command?.job) ? command.job : null;
                    if (command !== null && spec !== null && spec.token !== undefined && spec.token !== null) {
                        const { token: _gone, ...rest } = spec;
                        job.forceFill({ command: { ...command, job: rest } });
                        await job.saveQuietly();
                    }
                    if (state === 'succeeded') {
                        const tunnelSpec = isRecord((job.command as Bag | null)?.job) ? ((job.command as Bag).job as Bag) : {};
                        changes.tunnel = (tunnelSpec.action ?? null) === 'up' ? CloudflareTunnel.fromResult(result ?? {}) : null;
                    }
                }

                if (job.kind === TrafficSwitch.KIND && finished) {
                    const kept = await TrafficSwitch.finished(machine, job, state, result);
                    if (kept !== null) {
                        changes.traffic = kept;
                    }
                }

                if (state === 'succeeded' && job.kind === 'adopt' && typeof job.service === 'string') {
                    const inventory = (changes.inventory ?? machine.inventory) as Bag | null;
                    if (isRecord(inventory)) {
                        changes.inventory = withAdopted(inventory, job.service);
                    }
                }
                break;
            }
        }
    }
    await machine.forceFill(changes).save();
    if (traffic.length > 0) {
        await TrafficRollup.ingest(machine, traffic);
    }

    if (rescanFor !== null) {
        await rescan(machine, rescanFor);
    } else if (machine.rescan_wanted_at != null) {
        await rescanIfStillWanted(machine);
    }

    if (firstInventory && machine.inventory != null) {
        await startSetupScan(machine);
        await MachineReadmes.queue(machine);
    } else if ((changes.inventory ?? null) !== null || (changes.facts ?? null) !== null) {
        await MachineReadmes.changed(machine);
    }

    return json({ ok: true });
};

export const closed: Handler = async (req) => {
    if (!authorised(req)) return unauthorised();
    const machine = await Machine.query().where('uid', String(req.routeParameter('uid'))).first();
    if (machine === null) {
        return json({ error: 'Machine not found.', code: 'machine_unknown' }, 404);
    }
    await machine.forceFill({ disconnected_at: now() }).save();

    return json({ ok: true });
};
