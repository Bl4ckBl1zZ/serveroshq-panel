/**
 * App\Support\DaemonJobQueue (app/Support/DaemonJobQueue.php): the daemon_jobs state
 * machine every machine action goes through (port/FACTS.md §4).
 *
 *   const queue = DaemonJobQueue.make();          // app(DaemonJobQueue::class)
 *   await queue.unavailable(machine, 'deploy');   // why it can't take the job now, or null
 *   await queue.queue(machine, user, 'discover', { type: 'discover' }, null, 120);
 *   await DaemonJobQueue.afterCommit(() => transaction(async () => ...));
 *
 * A job is recorded, then sent to its machine through the gateway (DaemonGatewayClient);
 * one that can't be sent is marked refused and the RuntimeException is thrown. Secrets
 * (repository token, registry logins, one-off env) are added as the job is sent, never stored.
 * PHP's named arguments are the `options` object of queue() and deploy().
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterCommit as dbAfterCommit } from '@/server/db';
import { Event } from '@/server/events';
import { DeployQueued } from '@/server/events/DeployQueued';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { ltrim, strval } from '@/server/laravel/php';
import { Str } from '@/server/laravel/str';
import { __ } from '@/server/laravel/translator';
import { report } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { AppRemote } from '@/server/models/AppRemote';
import type { ContainerRegistry } from '@/server/models/ContainerRegistry';
import { DaemonJob, type DaemonJobThen } from '@/server/models/DaemonJob';
import { DaemonRelease } from '@/server/models/DaemonRelease';
import { DeploySource } from '@/server/models/DeploySource';
import { ImpersonationView } from '@/server/models/ImpersonationView';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { DaemonGatewayClient, DispatchUnconfirmed } from '@/server/support/DaemonGatewayClient';
import { HostControl } from '@/server/support/Deploys/HostControl';
import { SettingNames } from '@/server/support/Deploys/SettingNames';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

type Bag = Record<string, unknown>;
/** How a job was sent, for the activity log: sent again, or once the deploy before it finished. */
type SendHow = { retry?: true; held?: true };

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);

/** PHP's (array) cast of a decoded JSON value. */
const asArray = (value: unknown): Bag | unknown[] => (Array.isArray(value) ? value : isRecord(value) ? value : value === null || value === undefined ? [] : [value]);

/** mb_substr($s, 0, $length). */
const mbCut = (s: string, length: number): string => Array.from(s).slice(0, length).join('');

/** A PHP list or assoc array's values. */
const values = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []);

export interface QueueOptions {
    then?: DaemonJobThen | null;
    /** What the activity log keeps instead of the job itself. */
    meta?: Bag;
    hold?: boolean;
    trigger?: string | null;
    audit?: boolean;
    /** Settings added to the job's env as it's sent, never stored (a one-off key). */
    secretEnv?: Record<string, string>;
    /**
     * Fields set on the job as it's sent, never stored: an agent run's checkout
     * with the token the daemon clones with.
     */
    secretJob?: Bag;
}

export interface DeployOptions {
    hold?: boolean;
    trigger?: string | null;
    noCache?: boolean;
    meta?: Bag;
    snapshot?: boolean | null;
}

/** Jobs recorded inside afterCommit(), sent once the transaction commits (PHP's static $deferred). */
// One per process (globalThis), so every route bundle's copy of this module shares it.
const deferred = ((globalThis as unknown as Record<symbol, unknown>)[Symbol.for('serveros.daemonJobQueue.deferred')] ??= new AsyncLocalStorage<(() => Promise<void>)[]>()) as AsyncLocalStorage<(() => Promise<void>)[]>;

export class DaemonJobQueue {
    static readonly phpClass = 'App\\Support\\DaemonJobQueue';

    static readonly DEPLOY_TIMEOUT_SECS = 1800;

    static readonly NEEDS_PLAN = ['deploy', 'release', 'rollback', 'scale', 'service_exec', 'agent_run', 'service_clone', 'database_query'];

    private static readonly READS = ['database_query', 'service_logs', 'service_inspect', 'discover', 'file_list', 'file_read', 'package_updates', 'disk_usage', 'docker_resources', 'image_packages', 'repo_inspect'];

    private static readonly MAPS = ['files', 'env'];

    constructor(private readonly gateway: DaemonGatewayClient = app.make<DaemonGatewayClient>('App\\Support\\DaemonGatewayClient', () => new DaemonGatewayClient())) {}

    /** app(DaemonJobQueue::class): a test can bind a fake under the PHP class name. */
    static make(): DaemonJobQueue {
        return app.make<DaemonJobQueue>(DaemonJobQueue.phpClass, () => new DaemonJobQueue());
    }

    /**
     * Runs `work` (which opens the transaction) with the jobs it queues recorded now and
     * sent to their machines only once the transaction commits: none goes out for changes
     * rolled back. One that can't be sent then is marked refused, as it would have been
     * straight away.
     */
    static async afterCommit<T>(work: () => Promise<T>): Promise<T> {
        const sends: (() => Promise<void>)[] = [];
        const result = await deferred.run(sends, work);
        await dbAfterCommit(async () => {
            for (const send of sends) {
                try {
                    await send();
                } catch (e) {
                    if (!(e instanceof RuntimeException)) throw e;
                    report(e);
                }
            }
        });

        return result;
    }

    async unavailable(machine: Machine, kind: string | null = null, job: Bag = {}): Promise<string | null> {
        const reason = await this.unavailableReason(machine, kind, job);

        return reason === null ? null : reason[0].replaceAll(':machine', () => machine.name);
    }

    /**
     * What unavailable() says, as the sentence and its values (:machine), so
     * a caller can put it in the reader's language.
     */
    async unavailableReason(machine: Machine, kind: string | null = null, job: Bag = {}): Promise<[string, Record<string, string>] | null> {
        if (!config('daemon.commands_enabled')) {
            return ['Sending work to machines isn’t turned on for this panel.', {}];
        }

        if (kind !== null) {
            const reason = await DaemonJobQueue.needsPlan(machine, kind, job);
            if (reason !== null) return [reason, {}];
        }

        if (machine.uid == null || machine.disconnected_at != null || machine.last_seen_at == null || machine.last_seen_at.lt(now().subSeconds(60))) {
            return [':machine is offline, so it can’t take work right now. Check the machine is on and the ServerOS daemon is running.', { machine: machine.name }];
        }

        return null;
    }

    static async needsPlan(machine: Machine, kind: string, job: Bag = {}): Promise<string | null> {
        // A package's own machine is paid for by the package (agent time on ServerOS's machines).
        if (!DaemonJobQueue.NEEDS_PLAN.includes(kind) || machine.hosted_by != null || (await machine.related<Workspace>('workspace')).isActive()) {
            return null;
        }
        // Fewer of an app's copies for another machine (stopping them, or
        // draining some) is clean-up, never new work.
        if (kind === 'scale' && job.elsewhere === true && Number.isInteger(job.replicas)) {
            const replicas = job.replicas as number;
            const most = await AppRemote.query()
                .where('node_machine_id', machine.id)
                .where('service', typeof job.service === 'string' ? job.service : '')
                .max('replicas');
            if (replicas === 0 || replicas < Math.trunc(Number(most ?? 0))) {
                return null;
            }
        }

        switch (kind) {
            case 'service_exec':
            case 'agent_run':
                return 'The console needs a plan. Choose one in Billing to run commands again.';
            case 'database_query':
                return 'The Database tab needs a plan. Choose one in Billing to run queries again.';
            default:
                return 'Deploys need a plan. Choose one in Billing to deploy again. Everything that’s already running keeps running.';
        }
    }

    /** @throws RuntimeException */
    async deploy(machine: Machine, user: User, job: Bag, options: DeployOptions = {}): Promise<DaemonJob> {
        const { hold = false, trigger = null, noCache = false, meta = {}, snapshot = null } = options;
        const { SentryReleases } = await import('@/server/support/Integrations/Sentry/SentryReleases');
        const { AppScaling } = await import('@/server/support/Deploys/AppScaling');
        const { AppLimits } = await import('@/server/support/Deploys/AppLimits');
        const { AppDatabase } = await import('@/server/support/Deploys/AppDatabase');
        job = { ...(await SentryReleases.withRelease(machine, await AppScaling.forJob(machine, AppLimits.forJob(machine, { ...job })))) };
        // Building from scratch is for the one deploy that asks for it: the
        // next deploy copies this spec, so it's never left in.
        if (isRecord(job.build)) {
            const { no_cache: _dropped, ...build } = job.build;
            job = { ...job, build };
        }
        if (noCache) {
            job = { ...job, build: { ...(isRecord(job.build) ? job.build : { method: 'dockerfile' }), no_cache: true } };
        }
        // A caller whose service holds no data (copies for another machine) says so; others follow the app's setting.
        job.snapshot_before = snapshot ?? machine.snapshotsBeforeDeploy(strval(job.service));
        const database = job.snapshot_before ? AppDatabase.for(machine, strval(job.service), asArray(job.env) as Bag) : null;
        job.snapshot_also = database === null ? [] : [database.key];

        const kept = Object.fromEntries(Object.entries({ ...meta, trigger, no_cache: noCache || null }).filter(([, value]) => value !== null));
        const record = await this.queue(machine, user, 'deploy', job, job.service as string | null, DaemonJobQueue.DEPLOY_TIMEOUT_SECS, { meta: kept, hold, trigger });
        await Event.dispatch(new DeployQueued(machine as never, record as never, values(job.domains)));

        return record;
    }

    /**
     * Send a job that was held in the panel (a push deploy waiting for the
     * deploy before it) to its machine now.
     */
    async release(record: DaemonJob): Promise<void> {
        if (!record.held || record.state !== 'queued' || record.command == null) return;
        await record.forceFill({ held: false, phase: null, log: [...(record.log ?? []), 'The deploy before it finished: starting now.'] }).save();

        const machine = await record.related<Machine>('machine');
        const { MachineMoves } = await import('@/server/support/Machines/MachineMoves');
        const reason = (await DaemonJobQueue.needsPlan(machine, record.kind)) ?? (record.kind === 'deploy' ? await MachineMoves.deployRefusal(machine, record.service) : null);
        if (reason !== null) {
            await record.forceFill({ state: 'refused', error: { phase: 'queue', message: reason }, finished_at: now() }).save();
            return;
        }

        // How many copies is decided now, not when it was held.
        let command = record.command as Bag;
        if (record.kind === 'deploy' && isRecord(command.job)) {
            const { AppScaling } = await import('@/server/support/Deploys/AppScaling');
            command = { ...command, job: await AppScaling.forJob(machine, command.job) };
            await record.forceFill({ command }).save();
        }

        try {
            await DaemonJobQueue.recordSecretRead(machine, record, await this.send(machine, record, command, {}, {}, { held: true }), { held: true });
        } catch (e) {
            // send() has marked it refused, with why.
            if (!(e instanceof RuntimeException)) throw e;
        }
    }

    /** @throws RuntimeException */
    async queue(machine: Machine, user: User, kind: string, job: Bag, service: string | null, timeoutSecs = 300, options: QueueOptions = {}): Promise<DaemonJob> {
        const { then = null, meta = {}, hold = false, trigger = null, audit = true, secretEnv = {}, secretJob = {} } = options;
        let reason = await DaemonJobQueue.needsPlan(machine, kind, job);
        if (reason !== null) throw new RuntimeException(reason);
        if (kind === 'docker_prune' || then?.kind === 'docker_prune') {
            const { MachinePolicies } = await import('@/server/support/Machines/MachinePolicies');
            if (!(await MachinePolicies.for(machine)).docker_cleanup) throw new RuntimeException(MachinePolicies.KEEPS_DOCKER);
        }
        // Copies of another machine's app change only with that app.
        const { AppNodes } = await import('@/server/support/Deploys/AppNodes');
        if (trigger !== AppNodes.TRIGGER) {
            reason = (await AppNodes.copyRefusal(machine, kind, job, service)) ?? (then !== null ? await AppNodes.copyRefusal(machine, then.kind, then.job, then.service) : null);
            if (reason !== null) throw new RuntimeException(reason);
        }
        // An app a move is switching over from here would start again: pushes,
        // deploy hooks and Docker Hub redeploys all come through here.
        // Nor are its copies changed while a move switches it over, on either machine.
        if (kind === 'deploy' || kind === 'scale') {
            const { MachineMoves } = await import('@/server/support/Machines/MachineMoves');
            reason = kind === 'deploy' ? await MachineMoves.deployRefusal(machine, service) : await MachineMoves.scalingRefusal(machine, service);
            if (reason !== null) throw new RuntimeException(reason);
        }
        if (hold && (Object.keys(secretEnv).length > 0 || Object.keys(secretJob).length > 0)) {
            throw new RuntimeException('A job with secrets is sent straight away, never held.');
        }
        reason = DaemonJobQueue.fieldRefusal(machine, kind, job) ?? (then !== null ? DaemonJobQueue.fieldRefusal(machine, then.kind, then.job) : null);
        if (reason !== null) throw new RuntimeException(reason);
        // Every deploy is checked here, whatever queued it: a tool, a workflow step, a retry.
        if (kind === 'deploy') {
            await DaemonJobQueue.keepResourceName(machine, job, service);
            HostControl.guard(job, service);
        }
        if (then !== null && then.kind === 'deploy') {
            HostControl.guard(then.job, then.service);
        }

        const session = AuditContext.viewAsSession(user);
        const command: Bag = {
            actor: DaemonJobQueue.actor(user, session),
            confirmed: true,
            timeout_secs: timeoutSecs,
            job,
        };

        const record = new DaemonJob();
        record.forceFill({
            id: Str.uuid(),
            machine_id: machine.id,
            user_id: user.id,
            impersonation_session_id: session,
            kind,
            command,
            service,
            state: 'queued',
            phase: hold ? 'waiting' : null,
            log: hold ? ['Waiting for the deploy before it to finish.'] : [],
            mcp_call_id: DaemonJobQueue.callId(),
            trigger,
            held: hold,
        });
        record.setAttribute('then', then);
        await record.save();

        const read = hold ? null : await this.send(machine, record, command, secretEnv, secretJob);
        // A scheduled command is recorded once, when it's saved, not every run.
        if (audit) {
            await this.recordActivity(machine, user, kind, job, service, meta);
        }
        // After the deploy's own line, so newest first the hand-off reads above "deployed".
        await DaemonJobQueue.recordSecretRead(machine, record, read, {});

        return record;
    }

    async followUp(job: DaemonJob): Promise<DaemonJob | null> {
        const then = job.attr<DaemonJobThen | null>('then');
        if (then == null || job.state !== 'succeeded') return null;
        job.setAttribute('then', null);
        await job.saveQuietly();

        const user = await job.related<User | null>('user');
        if (user === null) return null;

        const from = job.mcp_call_id == null ? {} : { via: 'mcp', call: job.mcp_call_id };

        try {
            const machine = await job.related<Machine>('machine');
            return await AuditContext.within(from, () => this.queue(machine, user, then.kind, then.job, then.service));
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            report(e);
            return null;
        }
    }

    private async recordActivity(machine: Machine, user: User, kind: string, job: Bag, service: string | null, meta: Bag = {}): Promise<void> {
        let action: string | null;
        switch (kind) {
            case 'deploy':
            case 'release':
                action = 'service.deploy';
                break;
            case 'rollback':
                action = 'service.rollback';
                break;
            case 'service_action':
                action = typeof job.action === 'string' && ['start', 'stop', 'restart', 'reload'].includes(job.action) ? `service.${job.action}` : null;
                break;
            case 'service_exec':
            case 'agent_run':
                action = 'console.command';
                break;
            // A query is audited by what it asked; a listing of tables isn't.
            case 'database_query':
                action = Object.keys(meta).length === 0 ? null : 'console.command';
                break;
            case 'adopt':
                action = 'service.adopt';
                break;
            case 'service_remove':
                action = 'service.remove';
                break;
            case 'service_repair':
                action = 'service.repair';
                break;
            case 'service_clone':
                action = 'service.clone';
                break;
            case 'image_update':
                action = 'service.image_update';
                break;
            case 'file_write':
                action = 'file.write';
                break;
            case 'file_delete':
                action = 'file.delete';
                break;
            default:
                action = null;
        }
        if (action === null) {
            if (DaemonJobQueue.READS.includes(kind) && !job.apply) {
                AuditContext.nothingChanged();
            }
            const session = AuditContext.viewAsSession(user);
            if (['file_list', 'file_read'].includes(kind) && session !== null) {
                await ImpersonationView.query().create({
                    impersonation_session_id: session,
                    route: 'workspace.machines.files',
                    parameters: { machine: String(machine.id), path: mbCut(strval(job.path ?? ''), 500) },
                });
            }

            return;
        }

        if (kind.startsWith('file_')) {
            const bytes = job.content_b64 !== undefined && job.content_b64 !== null ? Buffer.from(strval(job.content_b64), 'base64').length : null;
            await Activity.record(machine.workspace_id, action, strval(job.path ?? ''), machine, user, bytes === null ? {} : { bytes });

            return;
        }

        let name = service;
        let found: Bag | null = null;
        for (const candidate of values(machine.inventory?.services)) {
            if (isRecord(candidate) && (candidate.key ?? null) === service && typeof candidate.name === 'string') {
                name = candidate.name;
                found = candidate;
                break;
            }
        }

        meta = { ...meta };
        const upload = kind === 'deploy' ? /\/api\/deploy-sources\/(\w+)\.git\n?$/.exec(strval(job.repo ?? '')) : null;
        if (upload !== null) {
            const file = await DeploySource.query().where('token', upload[1]).value('filename');
            if (typeof file === 'string') meta.upload = file;
        }
        if (kind === 'service_clone') {
            for (const [key, value] of Object.entries({ as: job.name ?? null, data: Boolean(job.copy_data ?? false) })) {
                if (value !== null && !(key in meta)) meta[key] = value;
            }
        }
        if (kind === 'rollback') {
            meta.commit = strval(job.release ?? '').slice(0, 7);
            meta.data = values(job.restore).length > 0 || (job.restore !== undefined && job.restore !== null && !Array.isArray(job.restore) && !isRecord(job.restore));
        }
        if (kind === 'release') {
            meta.commit = strval(job.commit ?? '').slice(0, 7);
        }
        const details = isRecord(found?.details) ? found.details : null;
        if (kind === 'image_update' && typeof details?.image === 'string') {
            meta.image = details.image;
        }
        if (kind === 'service_exec' || kind === 'agent_run') {
            meta.command = mbCut(strval(job.command ?? ''), 500);
        }
        if (kind === 'agent_run') {
            meta.isolated = true;
            meta.allowed = values(job.allow_hosts).filter((host): host is string => typeof host === 'string');
        }
        if (kind === 'service_remove' && job.delete_data) {
            meta.deleted_data = true;
        }
        if (kind === 'service_remove' && found !== null && (found.origin ?? null) !== 'created') {
            meta.adopted = true;
        }

        await Activity.record(machine.workspace_id, action, name, machine, user, meta);
    }

    private static actor(user: User, viewAs: number | null): Record<string, string> {
        const from = AuditContext.via();
        const workflow = (from.via ?? null) === 'workflow';
        const actor: Record<string, string | null> = {
            kind: 'user',
            name: viewAs === null ? user.email : AuditContext.SUPPORT,
            id: String(user.id),
            via: DaemonJobQueue.text(from.via ?? null),
            client: DaemonJobQueue.text(workflow ? (from.workflow ?? null) : (from.client ?? null)),
            tool: DaemonJobQueue.text(from.tool ?? null),
            call: DaemonJobQueue.text(workflow && from.run !== undefined && from.run !== null ? `run-${strval(from.run)}` : (from.call ?? null)),
        };

        return Object.fromEntries(Object.entries(actor).filter((entry): entry is [string, string] => entry[1] !== null && entry[1] !== ''));
    }

    private static text(value: unknown): string | null {
        return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? mbCut(strval(value), 120) : null;
    }

    private static callId(): string | null {
        const from = AuditContext.via();

        return ['mcp', 'api'].includes(from.via as string) && typeof from.call === 'string' ? from.call : null;
    }

    /**
     * Stops waiting on a queued or running job: it's marked cancelled here,
     * and a job the machine has is cancelled there too (every daemon takes
     * cancel_job). If the machine finishes it anyway, that's still recorded.
     */
    async stopWaiting(job: DaemonJob): Promise<void> {
        const held = job.held;
        let sent = false;
        const machine = await job.related<Machine>('machine');
        if (!held && machine.uid != null) {
            try {
                await this.gateway.control(machine, { type: 'cancel_job', job_id: job.id });
                sent = true;
            } catch (e) {
                // Offline, or no gateway: the panel stops waiting all the same.
                if (!(e instanceof RuntimeException)) throw e;
            }
        }
        await job.forceFill({
            state: 'cancelled',
            held: false,
            error: held
                ? { phase: 'panel', message: 'Cancelled before it was sent to the machine.' }
                : { phase: 'panel', message: sent ? DaemonJob.STOPPED : DaemonJob.STOPPED_WAITING, stopped: true },
            finished_at: now(),
        }).save();
        if (!held && (DaemonJob.LONG_KINDS as readonly string[]).includes(job.kind) && typeof job.service === 'string') {
            const { DeployOnPush } = await import('@/server/support/Deploys/DeployOnPush');
            await app.make<typeof DeployOnPush>('App\\Support\\Deploys\\DeployOnPush', () => DeployOnPush).release(machine, job.service);
        }
    }

    /** @throws RuntimeException */
    async retry(job: DaemonJob, user: User): Promise<DaemonJob> {
        if (job.command == null) throw new RuntimeException('This deploy can’t be retried.');
        let command = { ...(job.command as Bag) };
        const machine = await job.related<Machine>('machine');
        const spec = asArray(command.job) as Bag;
        const { AppNodes } = await import('@/server/support/Deploys/AppNodes');
        const reason = (await DaemonJobQueue.needsPlan(machine, job.kind, spec)) ?? (await AppNodes.copyRefusal(machine, job.kind, spec, job.service));
        if (reason !== null) throw new RuntimeException(reason);
        // A retry would start an app again that a move has stopped for its final copy.
        if (job.kind === 'deploy' || job.kind === 'scale') {
            const { MachineMoves } = await import('@/server/support/Machines/MachineMoves');
            const moving = job.kind === 'deploy' ? await MachineMoves.deployRefusal(machine, job.service) : await MachineMoves.scalingRefusal(machine, job.service);
            if (moving !== null) throw new RuntimeException(moving);
        }
        // Sending a stack that controls its machine again can bring back one that was removed, with empty data.
        if (job.kind === 'deploy') {
            await DaemonJobQueue.keepResourceName(machine, spec, job.service);
            HostControl.guard(spec, job.service);
        }
        const session = AuditContext.viewAsSession(user);
        command.actor = DaemonJobQueue.actor(user, session);
        // An old deploy's copies are what the app should run now.
        if (job.kind === 'deploy' && isRecord(command.job)) {
            const { AppScaling } = await import('@/server/support/Deploys/AppScaling');
            command = { ...command, job: await AppScaling.forJob(machine, command.job) };
        }
        // What started the deploy before it still did: a push, a hook, a copy kept in step. Not a move's mark
        // (Imports.trigger()): tidying takes a deploy with it for the move's own, and takes a failed one off with its data.
        const trigger = strval(job.trigger).startsWith('import:') ? null : job.trigger;

        const record = await DaemonJob.query().create({
            id: Str.uuid(),
            machine_id: job.machine_id,
            user_id: user.id,
            impersonation_session_id: session,
            kind: job.kind,
            command,
            service: job.service,
            state: 'queued',
            log: [],
            mcp_call_id: DaemonJobQueue.callId(),
            trigger,
        });

        const read = await this.send(machine, record, command, {}, {}, { retry: true });
        await this.recordActivity(machine, user, job.kind, isRecord(command.job) ? command.job : {}, job.service, { retry: true, ...(trigger ? { trigger } : {}) });
        await DaemonJobQueue.recordSecretRead(machine, record, read, { retry: true });

        return record;
    }

    /**
     * A project's database or cache keeps its name: its port is offered to the project's network,
     * so an app can't be deployed in its place.
     *
     * @throws RuntimeException
     */
    private static async keepResourceName(machine: Machine, job: Bag, service: string | null): Promise<void> {
        const name = service !== null && service.trim() !== '' ? service : typeof job.service === 'string' ? job.service : '';
        const { AppDeploys } = await import('@/server/support/Deploys/AppDeploys');
        if (name === '' || !AppDeploys.isApp(job)) return;
        const { ProjectNode } = await import('@/server/models/ProjectNode');
        if (await ProjectNode.query().where('machine_id', machine.id).where('name', name).where('kind', '!=', 'app').exists()) {
            throw new RuntimeException(`${name} is the name of a project’s database or service on ${machine.name}. Choose another name for this app.`);
        }
    }

    /** A job's `files` and `env` go as JSON objects, even when empty (PHP's (object) cast). */
    private static withMaps(command: Bag): Bag {
        if (!isRecord(command.job)) return command;
        const job = { ...command.job };
        for (const field of DaemonJobQueue.MAPS) {
            const value = job[field];
            if (Array.isArray(value)) job[field] = Object.assign({}, value);
        }

        return { ...command, job };
    }

    // Added as the job is sent, never stored: the database must never hold the token.
    private async withRepoToken(machine: Machine, command: Bag): Promise<Bag> {
        const job = isRecord(command.job) ? command.job : {};
        const repo = job.repo ?? null;
        if (!['deploy', 'repo_inspect'].includes(job.type as string) || typeof repo !== 'string') return command;
        const workspace = await machine.related<Workspace>('workspace');
        const m = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?\n?$/.exec(repo);
        if (m === null) {
            // Only ever for an address on the account's own GitLab, so the token can't be sent anywhere else.
            const { GitLabRepositories } = await import('@/server/support/Integrations/GitLab/GitLabRepositories');
            const gitlab = await app.make<InstanceType<typeof GitLabRepositories>>('App\\Support\\Integrations\\GitLab\\GitLabRepositories', () => new GitLabRepositories()).find(workspace, repo);
            if (gitlab !== null && DaemonJobQueue.canFetchPrivate(machine)) {
                return { ...command, job: { ...job, repo_token: gitlab[0].credential('token') } };
            }

            return command;
        }

        const { GitHubApp } = await import('@/server/support/GitHub/GitHubApp');
        const token = await app.make<InstanceType<typeof GitHubApp>>('App\\Support\\GitHub\\GitHubApp', () => new GitHubApp()).tokenFor(workspace, m[1], m[2]);
        if (token === null) return command;
        if (!DaemonJobQueue.canFetchPrivate(machine)) {
            throw new RuntimeException(`${machine.name}’s daemon is too old to deploy private repositories. Update it with “sudo serverosd update”, then deploy again.`);
        }

        return { ...command, job: { ...job, repo_token: token } };
    }

    // Added as the job is sent, never stored, like the repository token: the
    // workspace's registry logins, for a deploy that pulls private images.
    private async withRegistryLogins(machine: Machine, command: Bag): Promise<Bag> {
        const job = isRecord(command.job) ? command.job : {};
        if (!['deploy', 'image_update'].includes(job.type as string) || !DaemonJobQueue.canUseRegistryLogins(machine)) return command;
        const workspace = await machine.related<Workspace>('workspace');
        const registries: ContainerRegistry[] = await workspace.containerRegistries().orderBy('host').get();
        const logins = registries.map((registry) => ({ host: registry.host, username: registry.username, password: registry.password }));
        if (logins.length === 0) return command;

        return { ...command, job: { ...job, registries: logins } };
    }

    /**
     * A deploy's settings that point at a secret in OpenBao (bao://…) leave its env and go as
     * `secrets`: one single-use token per secret, asked for as the job is sent and never
     * stored. The machine unwraps them, so the values never pass through here.
     *
     * Also says what was asked for, for the activity log once the job is on its way (null
     * when nothing was).
     *
     * @throws RuntimeException
     */
    private async withSecrets(machine: Machine, command: Bag): Promise<[Bag, Bag | null]> {
        const job = isRecord(command.job) ? command.job : {};
        if (job.type !== 'deploy') return [command, null];
        const workspace = await machine.related<Workspace>('workspace');
        // With no OpenBao connected, bao:// is only text: nothing to fetch, so a plain value that starts with it isn't refused.
        const { SecretReferences } = await import('@/server/support/Integrations/OpenBao/SecretReferences');
        if (!(await SecretReferences.usedBy(workspace))) return [command, null];
        const out = SecretReferences.outOfBuild(job);
        command = { ...command, job: out };
        const env = asArray(out.env) as Bag;
        if (Object.keys(SecretReferences.in(Array.isArray(env) ? Object.assign({}, env) : env)).length === 0) return [command, null];
        if (!DaemonJobQueue.canFetchSecrets(machine)) {
            throw new RuntimeException(DaemonJobQueue.whyNoSecrets(machine));
        }
        const fetched = await new SecretReferences().forDeploy(workspace, Array.isArray(env) ? Object.assign({}, env) : env, DaemonJobQueue.checksSecretPaths(machine));

        return [{ ...command, job: { ...out, env: fetched.env, secrets: fetched.secrets } }, fetched.read];
    }

    /**
     * Who was handed which secret, and when, once the gateway took the job (or may have, without
     * an answer: then `unconfirmed` says so): OpenBao's own audit log has the other half, the
     * machine unwrapping it. Nothing when `read` is null (no secrets, or the send was deferred and
     * records this itself once it goes).
     *
     * What started the deploy goes with it, since a push or a deploy hook runs as the person
     * who turned it on (or the workspace's owner).
     *
     * A held deploy is sent when something else lets it go (the deploy before it finishing, or
     * someone cancelling that deploy), so it's recorded apart from the request that happened to do
     * it: the source, client, address and browser of a cancel don't belong to this entry.
     */
    private static async recordSecretRead(machine: Machine, record: DaemonJob, read: Bag | null, how: SendHow): Promise<void> {
        if (read === null) return;
        const meta = Object.fromEntries(Object.entries({ ...read, ...how, trigger: record.trigger, job: record.id }).filter(([, value]) => value !== null && value !== undefined && value !== ''));
        const user = record.user_id === null ? null : await record.related<User>('user');
        const write = async (): Promise<void> => {
            if (user === null) await Activity.system(machine.workspace_id, 'secret.read', record.service, machine, meta);
            else await Activity.record(machine.workspace_id, 'secret.read', record.service, machine, user, meta);
        };
        await (how.held ? AuditContext.detached(write) : write());
        // A deploy that reported finished before its read was written was skipped by SecretRotation.deployed().
        try {
            const { SecretRotation } = await import('@/server/support/Integrations/OpenBao/SecretRotation');
            await SecretRotation.deployed(await record.refresh());
        } catch (e) {
            report(e);
        }
    }

    /**
     * Whether the daemon fetches a deploy's secret settings from OpenBao itself: it says so in
     * its hello. One that doesn't would ignore `secrets` and deploy without those settings.
     */
    static canFetchSecrets(machine: Machine): boolean {
        return machine.deploy_secrets === true;
    }

    /**
     * Whether the daemon asks OpenBao where each token was made before it unwraps it, so it can
     * be sent the path: it says so in its hello. One that doesn't would ignore `path` and unwrap
     * without asking.
     */
    static checksSecretPaths(machine: Machine): boolean {
        return machine.deploy_secrets_path === true;
    }

    /**
     * Why a machine isn't sent secrets. The gateway passes the daemon's hello on, and one older
     * than deploy_secrets drops it, so a missing deploy_secrets can be either side. With the first
     * daemon release that says it set (daemon.deploy_secrets_since), a daemon at or past it points
     * at the gateway. Otherwise the panel can't tell, and says both.
     */
    private static whyNoSecrets(machine: Machine): string {
        const since = config('daemon.deploy_secrets_since');
        if (typeof since !== 'string' || since === '' || !DaemonJobQueue.versionKnown(machine)) {
            return __('This machine’s daemon, or the gateway between it and ServerOS, is too old to fetch secrets from OpenBao. Update whichever is older, then deploy again.');
        }

        return DaemonJobQueue.atLeast(machine, since)
            ? __('This machine’s daemon can fetch secrets from OpenBao, but the gateway between it and ServerOS is older and leaves that out. Update the gateway, then deploy again.')
            : __('This machine’s daemon can’t fetch secrets from OpenBao yet. Update it, then deploy again.');
    }

    static canFetchPrivate(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.repo_token_since')));
    }

    static canInspect(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.inspect_since')));
    }

    static canSkipLogs(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.log_skip_since')));
    }

    /**
     * Whether the daemon restores a snapshot another machine sent to its
     * receiver, and takes the receiver's keys as an exact list: v0.1.1-pre.60
     * and later (daemon.move_since). Set empty, no move with data starts.
     */
    static canReceiveMoves(machine: Machine): boolean {
        const since = config('daemon.move_since');

        return typeof since === 'string' && since !== '' && DaemonJobQueue.atLeast(machine, since);
    }

    /**
     * Whether the daemon copies a whole machine to another (the clone_*
     * jobs): daemon.machine_clone_since and later. Set empty, none does.
     */
    static canCloneMachine(machine: Machine): boolean {
        const since = config('daemon.machine_clone_since');

        return typeof since === 'string' && since !== '' && DaemonJobQueue.atLeast(machine, since);
    }

    static canRunTunnel(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.tunnel_since')));
    }

    static canBuildFromFolder(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.base_dir_since')));
    }

    static canResolveRef(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.resolve_ref_since')));
    }

    /** Whether any daemon release can keep a number of backups other than 7 (DAEMON_BACKUP_KEEP_SINCE is set). */
    static backupKeepReleased(): boolean {
        const since = config('daemon.backup_keep_since');

        return typeof since === 'string' && since !== '';
    }

    /** Whether the daemon keeps as many backups of each service as the machine's backup_keep says, not always 7. */
    static canChooseBackupKeep(machine: Machine): boolean {
        return DaemonJobQueue.backupKeepReleased() && DaemonJobQueue.atLeast(machine, strval(config('daemon.backup_keep_since')));
    }

    static canLimitResources(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.resource_limits_since')));
    }

    static canDeployBuild(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.deploy_build_since')));
    }

    static canUseRegistryLogins(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.registry_logins_since')));
    }

    static canComposeFromRepo(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.compose_repo_since')));
    }

    static canFollowPolicy(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.policy_since')));
    }

    static canMaskIps(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.log_ip_masking_since')));
    }

    static canRemoveSystemd(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.systemd_remove_since')));
    }

    static canProjectData(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.project_data_since')));
    }

    /** Whether the daemon runs each coding agent run in a fresh container of its own (agent_run). */
    static canRunIsolatedAgents(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.agent_run_since')));
    }

    static canExecEnv(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.exec_env_since')));
    }

    static canClone(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.clone_since')));
    }

    static canInstallVersions(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.package_versions_since')));
    }

    static canAddPackages(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.package_add_since')));
    }

    static canQueryHostDatabases(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.host_database_since')));
    }

    static canChooseProxy(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.proxy_choice_since')));
    }

    static canUseExternalProxy(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.external_proxy_since')));
    }

    static canChooseHttps(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.https_choice_since')));
    }

    static canSetSiteOptions(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.site_options_since')));
    }

    static canCollectTraffic(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.traffic_since')));
    }

    static canCountExistingSites(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.existing_sites_traffic_since')));
    }

    static canCountAnySite(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.any_site_traffic_since')));
    }

    static canWildcard(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.wildcard_domains_since')));
    }

    static canScanDisk(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.disk_usage_since')));
    }

    static canManageImages(machine: Machine): boolean {
        return DaemonJobQueue.atLeast(machine, strval(config('daemon.images_since')));
    }

    static canRunElsewhere(machine: Machine): boolean {
        const since = config('daemon.multi_server_since');
        return typeof since === 'string' && since !== '' && DaemonJobQueue.atLeast(machine, since);
    }

    /** Whether the daemon can serve a scaled app's domains on secondary or edge machines. */
    static canRunMultiEntry(machine: Machine): boolean {
        return DaemonJobQueue.since(machine, 'daemon.multi_entry_since');
    }

    /** Whether the daemon can scale a named service inside a Compose app. */
    static canScaleCompose(machine: Machine): boolean {
        return DaemonJobQueue.since(machine, 'daemon.compose_scaling_since');
    }

    /** Whether the daemon mounts a volume read-only (`read_only` on a deploy's volumes). */
    static canMountReadOnly(machine: Machine): boolean {
        return DaemonJobQueue.since(machine, 'daemon.read_only_volumes_since');
    }

    /** Whether the daemon runs copies of an app whose read-write volumes are on shared storage (`shared_storage`). */
    static canShareStorage(machine: Machine): boolean {
        return DaemonJobQueue.since(machine, 'daemon.shared_storage_since');
    }

    /** Whether the daemon takes part in a coordinated rollout, `retire` with `rollback` included. */
    static canCoordinateRollout(machine: Machine): boolean {
        return DaemonJobQueue.since(machine, 'daemon.coordinated_rollout_since');
    }

    private static since(machine: Machine, key: string): boolean {
        const since = config(key);
        return typeof since === 'string' && since !== '' && DaemonJobQueue.atLeast(machine, since);
    }

    /**
     * The gate, and both refusals, for each feature a job field carries: one for while no daemon
     * release has it (updating can't help), one for a machine whose daemon is older than the
     * release that does.
     */
    private static readonly FIELD_FEATURES: Record<string, [string, string, string]> = {
        read_only_volumes: [
            'daemon.read_only_volumes_since',
            'Read-only volumes aren’t available yet: no ServerOS daemon release has them.',
            ':machine’s daemon can’t mount a volume read-only yet. It updates itself, or run “sudo serverosd update” on the server.',
        ],
        shared_storage: [
            'daemon.shared_storage_since',
            'Copies on shared storage aren’t available yet: no ServerOS daemon release has them.',
            ':machine’s daemon can’t run copies on shared storage yet. It updates itself, or run “sudo serverosd update” on the server.',
        ],
        coordinated_rollout: [
            'daemon.coordinated_rollout_since',
            'Staging a release on every machine first isn’t available yet: no ServerOS daemon release has it.',
            ':machine’s daemon can’t take a staged release back yet. It updates itself, or run “sudo serverosd update” on the server.',
        ],
        multi_entry: [
            'daemon.multi_entry_since',
            'Serving an app from other machines isn’t available yet: no ServerOS daemon release has it.',
            ':machine’s daemon can’t serve another machine’s app yet. It updates itself, or run “sudo serverosd update” on the server.',
        ],
    };

    /** Why this machine can't use a feature a job field carries (FIELD_FEATURES), in the reader's language, or null when it can. */
    static featureRefusal(machine: Machine, feature: string): string | null {
        const [key, unreleased, outdated] = DaemonJobQueue.FIELD_FEATURES[feature];
        const since = config(key);
        if (typeof since !== 'string' || since === '') return __(unreleased);

        return DaemonJobQueue.atLeast(machine, since) ? null : __(outdated, { machine: machine.name });
    }

    /**
     * Why a job can't go to this machine because it carries a field its daemon doesn't have yet,
     * or null. A daemon ignores a field it doesn't know, so the job would do something else than
     * asked: a read-only volume mounted writable, a retire that stops the live release.
     */
    static fieldRefusal(machine: Machine, kind: string, job: Bag): string | null {
        const volumes = Array.isArray(job.volumes) ? job.volumes : isRecord(job.volumes) ? Object.values(job.volumes) : [];
        let feature: string | null = null;
        if (kind === 'deploy' && DaemonJobQueue.hasReadOnlyVolume(volumes)) feature = 'read_only_volumes';
        else if ((kind === 'deploy' || kind === 'scale') && job.shared_storage === true) feature = 'shared_storage';
        else if (kind === 'retire' && job.rollback === true) feature = 'coordinated_rollout';
        else if (kind === 'upstreams' && job.edge === true) feature = 'multi_entry';

        return feature === null ? null : DaemonJobQueue.featureRefusal(machine, feature);
    }

    /** @param volumes a deploy's volumes */
    static hasReadOnlyVolume(volumes: unknown[]): boolean {
        return volumes.some((v) => isRecord(v) && v.read_only === true);
    }

    static canScale(machine: Machine): boolean {
        const since = config('daemon.scaling_since');
        return typeof since === 'string' && since !== '' && DaemonJobQueue.atLeast(machine, since);
    }

    async rescan(machine: Machine, user: User): Promise<DaemonJob | null> {
        if ((await this.unavailable(machine)) !== null) return null;

        const running = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'discover')
            .whereIn('state', ['queued', 'running'])
            .where('created_at', '>', now().subMinutes(2))
            .latest()
            .first();

        try {
            return running ?? (await this.queue(machine, user, 'discover', { type: 'discover' }, null, 120));
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            return null;
        }
    }

    static async inspectReleased(): Promise<boolean> {
        const latest = (await DaemonRelease.latest('stable', 'amd64'))?.version ?? null;

        return latest !== null && DaemonRelease.compare(latest, strval(config('daemon.inspect_since'))) >= 0;
    }

    // A release's number says what it can do; a build made on the machine (-local) doesn't say how old its code is.
    private static versionKnown(machine: Machine): boolean {
        const version = ltrim(strval(machine.daemon_version), 'v');

        return !version.endsWith('-local') && /^\d+\.\d+\.\d+/.test(version);
    }

    private static atLeast(machine: Machine, since: string): boolean {
        const version = ltrim(strval(machine.daemon_version), 'v');
        if (version.endsWith('-local')) return true;

        return /^\d+\.\d+\.\d+/.test(version) && DaemonRelease.compare(version, since) >= 0;
    }

    /**
     * `secretJob`: job fields sent but never stored. `how`: sent again, or after waiting for the
     * deploy before it, for the activity log. Returns what the job was handed from OpenBao, for the
     * caller to record (null when it was deferred, which records it), with `unconfirmed` when the
     * gateway didn't answer.
     */
    private async send(machine: Machine, record: DaemonJob, command: Bag, secretEnv: Record<string, string> = {}, secretJob: Bag = {}, how: SendHow = {}): Promise<Bag | null> {
        const sends = deferred.getStore();
        if (sends !== undefined) {
            // Recorded now, sent once the transaction commits (afterCommit()).
            sends.push(() => deferred.exit(async () => DaemonJobQueue.recordSecretRead(machine, record, await this.send(machine, record, command, secretEnv, secretJob, how), how)));
            return null;
        }
        if (Object.keys(secretEnv).length > 0 && isRecord(command.job)) {
            command = { ...command, job: { ...command.job, env: { ...(asArray(command.job.env) as Bag), ...secretEnv } } };
        }
        if (Object.keys(secretJob).length > 0 && isRecord(command.job)) {
            command = { ...command, job: { ...command.job, ...secretJob } };
        }

        if (isRecord(command.job)) {
            command = { ...command, job: SettingNames.strip(command.job) };
        }

        let read: Bag | null = null;
        let unconfirmed = false;
        try {
            // Asked of every deploy however it's sent (queued, retried, or released after waiting), so none gives a domain to an app whose database is copying.
            // Imported here: DokployData imports this file.
            const { DokployData } = await import('@/server/support/Imports/Dokploy/DokployData');
            const refused = await DokployData.refusal(machine, record.kind, isRecord(command.job) ? command.job : {});
            if (refused !== null) {
                throw new RuntimeException(refused);
            }
            command = await this.withRegistryLogins(machine, await this.withRepoToken(machine, DaemonJobQueue.withMaps(command)));
            // OpenBao's one-time tokens last, right before the job goes: one minted for a deploy refused above would never be used.
            [command, read] = await this.withSecrets(machine, command);
            // withMaps again, so settings that were all references still go as an empty map.
            await this.gateway.dispatch(machine, record.id, DaemonJobQueue.withMaps(command));
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            // A report, even just an acknowledgement, takes precedence over a lost gateway answer.
            unconfirmed = e instanceof DispatchUnconfirmed;
            const refused = unconfirmed ? 0 : await DaemonJob.query().whereKey(record.id).where('state', 'queued').whereNull('acknowledged_at').update({
                state: 'refused', error: JSON.stringify({ phase: 'queue', message: e.message }), finished_at: now().format(DaemonJob.dateFormat),
            });
            await record.refresh();
            if (refused > 0) throw e;
            if (unconfirmed) {
                await DaemonJob.query().whereKey(record.id).where('updated_at', record.getRawOriginal('updated_at')).update({
                    log: JSON.stringify([...(record.log ?? []), e.message]),
                });
            }
        }

        // Only a job the gateway took (or may have) was handed its tokens: the caller records it.
        return read !== null && unconfirmed ? { ...read, unconfirmed: true } : read;
    }
}
