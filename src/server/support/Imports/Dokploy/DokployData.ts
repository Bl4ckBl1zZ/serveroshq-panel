/**
 * App\Support\Imports\Dokploy\DokployData (app/Support/Imports/Dokploy/DokployData.php).
 *
 * Copies a moved database's data from Dokploy's copy into ServerOS's. The script runs in
 * Dokploy's container (adopted for the copy, which changes nothing about it, and let go again
 * after): the dump streams from there straight into the ServerOS container over the Docker
 * bridge, so nothing is written to Dokploy's disk. Before it empties anything, the database on
 * the other end has to say it's in the ServerOS container the machine reported, in the same
 * session that empties and loads it. The rows of every table, as the dump had them, are then
 * checked against ServerOS's copy alone. It replaces what the ServerOS copy holds, so it can run
 * again right before the domains switch: Dokploy keeps taking writes until then.
 *
 * Differences from PHP: everything that reads the database is async.
 */
import { transaction } from '@/server/db';
import { rawurlencode } from '@/server/httpClient/php';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { intval } from '@/server/laravel/php';
import { __ } from '@/server/laravel/translator';
import { ServiceView } from '@/server/mcp/tools/Service/ServiceView';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Import } from '@/server/models/Import';
import { ImportItem } from '@/server/models/ImportItem';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { DaemonFacts } from '@/server/support/DaemonFacts';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { Platform } from '@/server/support/Imports/Platform';
import { mbSubstr } from '@/server/support/Integrations/php';
import { Placement } from '@/server/support/Projects/Placement';
import { DokployMove } from './DokployMove';
import { DATABASES } from './DokployPreview';
import type { Snapshot, SnapshotEnvironment, SnapshotProject, SnapshotService } from './DokploySnapshot';

type Bag = Record<string, unknown>;

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
const mbStrlen = (value: string): number => [...value].length;

/** PHP's (array) cast: a list as it is, a map's values, nothing for null, anything else alone. */
function asList(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    if (isRecord(value)) return Object.values(value);
    return value === null || value === undefined ? [] : [value];
}

/** PHP's array_filter() !== []: any value PHP calls truthy. */
function anyTruthy(value: unknown): boolean {
    return asList(value).some((v) => !(v === null || v === undefined || v === false || v === 0 || v === '' || v === '0' || (Array.isArray(v) && v.length === 0)));
}

/** PHP's strtr() with an array: every key at once, the longest first, never replacing what it put in. */
function strtr(text: string, pairs: Record<string, string>): string {
    const keys = Object.keys(pairs).sort((a, b) => b.length - a.length);
    const pattern = new RegExp(keys.map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');

    return text.replace(pattern, (key) => pairs[key]);
}

function commandJob(job: DaemonJob | null | undefined): Bag {
    const command = job?.command;

    return isRecord(command) && isRecord(command.job) ? command.job : {};
}

function errorOf(job: DaemonJob): Bag {
    return isRecord(job.error) ? job.error : {};
}

function resultOf(job: DaemonJob): Bag {
    return isRecord(job.result) ? job.result : {};
}

/** The machine's inventory as it reported it. */
function inventoryServices(machine: Machine): unknown[] {
    const inventory = (machine as unknown as { inventory?: unknown }).inventory;

    return isRecord(inventory) ? asList(inventory.services) : [];
}

export class DokployData {
    static readonly KEY = 'App\\Support\\Imports\\Dokploy\\DokployData';

    /** Dokploy's kinds whose data copies, and how. Redis is a cache here and starts empty. */
    static readonly ENGINES = ['postgres', 'mysql', 'mariadb', 'mongo'];

    /** Partway through a copy. */
    static readonly BUSY = ['adopting', 'copying'];

    /** How long a copy may run, in seconds, whatever imports.dokploy.copy_timeout says: from 10 minutes to a day. */
    static readonly TIMEOUT_MIN = 600;

    static readonly TIMEOUT_MAX = 86400;

    /**
     * The script stops itself this long before its time is up, before the job's own timeout, so
     * a job that timed out has nothing left running.
     */
    private static readonly MARGIN = 120;

    constructor(private readonly queueOverride: DaemonJobQueue | null = null) {}

    /** app(DokployData::class) */
    static make(): DokployData {
        return app.make<DokployData>(DokployData.KEY, () => new DokployData());
    }

    private get queue(): DaemonJobQueue {
        return this.queueOverride ?? DaemonJobQueue.make();
    }

    /** How long one database's copy may run, in seconds. */
    static timeout(): number {
        return Math.max(DokployData.TIMEOUT_MIN, Math.min(DokployData.TIMEOUT_MAX, intval(config('imports.dokploy.copy_timeout', 3600))));
    }

    /** Whether Copy data is switched on here: off, its route, API endpoint, MCP tool and button aren't there. */
    static enabled(): boolean {
        return Boolean(config('imports.dokploy.copy'));
    }

    /**
     * Starts copying every moved database's data that isn't copying already. Returns how many it
     * started.
     */
    async start(record: Import, user: User): Promise<number> {
        const machine = await record.related<Machine | null>('machine');
        const snapshot = record.snapshot as Snapshot | null;
        if (machine === null || snapshot === null) {
            throw new RuntimeException('That import has nothing moved to copy into.');
        }
        DokployMove.assertOwnMachine(record, machine);
        const reason = await this.queue.unavailable(machine);
        if (reason !== null) {
            throw new RuntimeException(reason);
        }
        // The copy's logins reach the container as settings, which older daemons can't take.
        if (!DaemonJobQueue.canExecEnv(machine)) {
            throw new RuntimeException(
                __(':machine’s daemon is too old to copy data. It updates itself, or run “sudo serverosd update” on the machine.', { machine: machine.name }),
            );
        }
        const services = DokployData.services(snapshot);
        const platform = Platform.name(record.platform);
        let started = 0;
        for (const item of (await record.items().where('state', ImportItem.DONE).whereNotNull('service').orderBy('id').get()) as ImportItem[]) {
            const [kind] = item.key.split(':', 1);
            const service = services[item.key] ?? null;
            if (service === null || DokployMove.DATABASES[kind] === undefined) {
                continue;
            }
            // Claimed in one statement, so two copies started at once can't both run. One whose job is
            // over without word reaching the item (stopped, or the machine went quiet) can be claimed
            // again; one whose job may still run can't. Only as it was read: a claim renews updated_at,
            // so of two that read it, one wins.
            const stale = await DokployData.stale(item);
            const jobId = item.data_job_id;
            const updatedAt = item.getRawOriginal('updated_at');
            const claimed = await ImportItem.query()
                .whereKey(item.id)
                .where((q) => {
                    q.whereNull('data_state').orWhereNotIn('data_state', DokployData.BUSY);
                    if (stale) {
                        q.orWhere((q2) => {
                            q2.where((q3) => (jobId === null ? q3.whereNull('data_job_id') : q3.where('data_job_id', jobId)));
                            q2.where((q3) => (updatedAt === null || updatedAt === undefined ? q3.whereNull('updated_at') : q3.where('updated_at', updatedAt)));
                        });
                    }
                })
                .update({ data_state: 'copying', data_job_id: null, updated_at: now() });
            if (claimed === 0) {
                continue;
            }
            await item.refresh();
            if (!DokployData.ENGINES.includes(kind)) {
                const engine = DATABASES[kind];
                await item
                    .forceFill({
                        data_state: 'skipped',
                        data_note:
                            DokployMove.DATABASES[kind].kind === 'cache'
                                ? __(':engine starts empty: it’s a cache. Copy it yourself if it holds more.', { engine })
                                : __(':engine starts empty: ServerOS doesn’t copy its data yet. Copy it yourself.', { engine }),
                    })
                    .save();

                continue;
            }
            // Once apps that use it serve from ServerOS, its copy there holds data Dokploy's doesn't.
            const live = await DokployData.live(item, machine, snapshot);
            if (live.length > 0) {
                await item.forceFill({ data_state: 'skipped', data_note: DokployData.liveWhy(live, platform) }).save();

                continue;
            }
            const source = DokployData.container(machine, service.appName);
            if (source === null) {
                await item
                    .forceFill({
                        data_state: 'failed',
                        data_note: __(':platform’s :name isn’t running on :machine, so there’s nothing to copy from.', { name: service.name, machine: machine.name, platform }),
                    })
                    .save();

                continue;
            }
            try {
                const key = String(source.key);
                if ((isRecord(source.details) ? source.details.managed : null) === 'true') {
                    if (!(await this.copy(item, user, machine, key, service))) {
                        continue;
                    }
                } else {
                    await this.send(item, 'adopting', () => this.queue.queue(machine, user, 'adopt', { type: 'adopt', service: key, dry_run: false }, key));
                }
                started++;
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                await this.fail(item, e.message);
            }
        }

        return started;
    }

    /**
     * A copy's job finished: the adopt that lets it run in Dokploy's container (then the copy
     * starts), the copy itself, or the unadopt that lets go of the container after. Only the
     * first word of it counts, whether from the machine or from settle().
     */
    async jobFinished(job: DaemonJob): Promise<void> {
        if (job.kind === 'unadopt') {
            // Let go of only once the machine says so: imports:tidy asks again until then.
            if (job.state === 'succeeded' && job.service !== null) {
                await ImportItem.query()
                    .where('data_adopted', job.service)
                    .whereHas('import', (q) => q.where('machine_id', job.machine_id))
                    .update({ data_adopted: null });
            }

            return;
        }
        if (!['adopt', 'service_exec'].includes(job.kind)) {
            return;
        }
        const item = await ImportItem.query().where('data_job_id', job.id).with('import.machine').first();
        if (item === null || !DokployData.BUSY.includes(String(item.data_state))) {
            return;
        }
        const record = await item.related<Import>('import');
        const user = (await job.related<User | null>('user')) ?? (await record.related<User | null>('user'));
        const machine = await record.related<Machine | null>('machine');
        const platform = Platform.name(record.platform);

        if (job.kind === 'adopt') {
            const adopted = job.state === 'succeeded';
            // On to the copy in one statement, so the machine's word and settle() can't both start one.
            const won = await ImportItem.query()
                .whereKey(item.id)
                .where('data_job_id', job.id)
                .where('data_state', 'adopting')
                .update({ data_state: 'copying', data_job_id: null, updated_at: now(), ...(adopted ? { data_adopted: job.service } : {}) });
            if (won === 0) {
                return;
            }
            await item.refresh();
            const service = DokployData.services(((await item.related<Import>('import')).snapshot as Snapshot | null) ?? null)[item.key] ?? null;
            if (!adopted || service === null || user === null || machine === null) {
                const message = errorOf(job).message;
                await this.fail(item, typeof message === 'string' ? message : __('ServerOS couldn’t take over :platform’s container to copy from it.', { platform }));
                await this.release(item, user, machine);

                return;
            }
            try {
                await this.copy(item, user, machine, String(job.service), service);
            } catch (e) {
                if (!(e instanceof RuntimeException)) throw e;
                await this.fail(item, e.message);
                await this.release(item, user, machine);
            }

            return;
        }

        if (DokployData.lingering(job)) {
            // Still copying, as far as anyone can tell: imports:tidy settles it once the script's time is up.
            await ImportItem.query()
                .whereKey(item.id)
                .where('data_job_id', job.id)
                .whereIn('data_state', DokployData.BUSY)
                .update({
                    data_note: __(
                        'ServerOS stopped waiting on the copy, but it may still be running in :platform’s container. It counts as copying until it has stopped itself, within :minutes minutes.',
                        {
                            minutes: String(DokployData.minutes(job)),
                            platform,
                        },
                    ),
                });

            return;
        }
        const output = ServiceView.output(job);
        // Only the script's own exit code of 0: a job that reports none didn't copy.
        const copied = job.state === 'succeeded' && resultOf(job).exit_code === 0;
        const note = copied ? DokployData.checked(item, output, platform) : DokployData.why(item, job, output, platform);
        const won = await ImportItem.query()
            .whereKey(item.id)
            .where('data_job_id', job.id)
            .where('data_state', 'copying')
            .update({ data_state: copied ? 'copied' : 'failed', data_note: mbSubstr(note, 0, 1000), updated_at: now(), ...(copied ? { data_at: now() } : {}) });
        if (won === 0) {
            return;
        }
        await item.refresh();
        await this.release(item, user, machine);
        if (copied) {
            await Activity.system(record.workspace_id, 'import.data', item.service, machine, { note: item.data_note, platform: record.platform });
        }
    }

    /**
     * Runs the copy in Dokploy's container, now ServerOS may, aimed at the ServerOS container the
     * machine reports for the moved database. False when it's skipped instead, since an app that
     * uses the database serves from ServerOS with a domain now: what it adopted is let go of.
     */
    private async copy(item: ImportItem, user: User, machine: Machine, source: string, service: SnapshotService): Promise<boolean> {
        // Checked again here, since an adopt's word or imports:tidy starts it too: the machine may have
        // moved to another workspace, or an app been given a domain, while the adopt was on its way.
        const record = await item.related<Import>('import');
        DokployMove.assertOwnMachine(record, machine);
        const live = await DokployData.live(item, machine, (record.snapshot as Snapshot | null) ?? null);
        if (live.length > 0) {
            await item.forceFill({ data_state: 'skipped', data_note: DokployData.liveWhy(live, Platform.name(record.platform)) }).save();
            await this.release(item, user, machine);

            return false;
        }
        const target = await DokployData.target(item, machine);
        if (`docker:${target.id}` === source) {
            throw new RuntimeException(__('ServerOS’s :name and :platform’s are the same container, so nothing was copied.', { name: String(item.service), platform: Platform.name(record.platform) }));
        }
        const env = DokployData.env(service, DaemonFacts.dockerBridge((machine.facts ?? {}) as never), target.port, target.id);
        const timeout = DokployData.timeout();
        await this.send(item, 'copying', () =>
            this.queue.queue(
                machine,
                user,
                'service_exec',
                {
                    type: 'service_exec',
                    service: source,
                    command: DokployData.command(service.kind, timeout),
                    timeout_secs: timeout,
                    env,
                },
                source,
                timeout + 60,
            ),
        );

        return true;
    }

    /**
     * Queues a copy's job and links it to the item in one transaction, and sends it to the
     * machine only once both are saved: however the request ends after, the machine's word on
     * it, or imports:tidy, finds the item. One the gateway refused never reached the machine, so
     * it fails as it would have straight away.
     */
    private async send(item: ImportItem, state: string, queue: () => Promise<DaemonJob>): Promise<void> {
        const job = await DaemonJobQueue.afterCommit(() =>
            transaction(async () => {
                const queued = await queue();
                // Written straight to the row, so the item doesn't keep a link that rolled back.
                await ImportItem.query().whereKey(item.id).update({ data_state: state, data_job_id: queued.id, data_note: null, updated_at: now() });

                return queued;
            }),
        );
        await item.refresh();
        await job.refresh();
        if (job.state === 'refused') {
            const message = errorOf(job).message;
            throw new RuntimeException(typeof message === 'string' ? message : __('The copy didn’t start. Copy the data again.'));
        }
        await this.settle(job);
    }

    /**
     * The ServerOS container of a moved database, as the machine last reported it, and the port
     * its latest deploy publishes: running, or there's nothing to copy into.
     */
    private static async target(item: ImportItem, machine: Machine): Promise<{ id: string; port: number }> {
        const name = String(item.service);
        const running = Placement.containers(machine, name).filter((c) => String(c.key ?? '').startsWith('docker:') && (c.status ?? 'running') === 'running');
        if (running.length === 0) {
            throw new RuntimeException(__('ServerOS’s :name isn’t running on :machine. Start it, then copy the data again.', { name, machine: machine.name }));
        }
        // Docker names a container's host after the first 12 characters of its id, which the key carries.
        const id = String(running[0].key).slice('docker:'.length);
        if (!/^[0-9a-f]{12}$/.test(id)) {
            throw new RuntimeException(__('ServerOS can’t tell which container :name is. Copy the data again once :machine has reported it.', { name, machine: machine.name }));
        }
        let port = commandJob(await Placement.latestDeploy(machine, name)).port;
        if (port === null || port === undefined) port = commandJob(await item.related<DaemonJob | null>('job')).port;
        if (!isInt(port)) {
            throw new RuntimeException(__('ServerOS can’t tell which port :name is on. Move it again.', { name }));
        }

        return { id, port };
    }

    /** The moved apps that may use the database and serve from ServerOS with a domain. Their database there may hold writes Dokploy's doesn't. */
    private static async live(item: ImportItem, machine: Machine, snapshot: Snapshot | null): Promise<string[]> {
        const live: string[] = [];
        for (const app of await DokployData.users(item, snapshot)) {
            if (anyTruthy(commandJob(await Placement.latestDeploy(machine, String(app.service))).domains)) live.push(String(app.service));
        }

        return live;
    }

    /** The moved apps that may use the database: those of its project, and those of any project that moving pointed at it (DokployMove.uses). */
    private static async users(item: ImportItem, snapshot: Snapshot | null): Promise<ImportItem[]> {
        const appName = DokployData.services(snapshot)[item.key]?.appName ?? null;
        // Each service with the project and environment its env is read with.
        const found = new Map<string, [SnapshotProject, SnapshotEnvironment, SnapshotService]>();
        for (const project of asList(snapshot?.projects) as SnapshotProject[]) {
            for (const environment of asList(project.environments) as SnapshotEnvironment[]) {
                for (const service of asList(environment.services) as SnapshotService[]) {
                    found.set(`${service.kind}:${service.id}`, [project, environment, service]);
                }
            }
        }
        const apps = (await ImportItem.query()
            .where('import_id', item.import_id)
            .where('state', ImportItem.DONE)
            .whereNotNull('service')
            .whereKeyNot(item.id)
            .orderBy('id')
            .get()) as ImportItem[];

        return apps.filter((app) => {
            if (DokployMove.DATABASES[app.key.split(':', 1)[0]] !== undefined) {
                return false;
            }
            const source = found.get(app.key) ?? null;

            return app.project_id === item.project_id || (source !== null && appName !== null && DokployMove.uses(source[0], source[1], source[2], appName));
        });
    }

    private static liveWhy(live: string[], platform: string): string {
        return __('Not copied: :apps serve from ServerOS with a domain, so ServerOS’s copy may hold newer data than :platform’s. Copying would replace it.', {
            apps: live.join(', '),
            platform,
        });
    }

    /**
     * Why a deploy would give a domain to a moved app while a database it may use is copying from
     * Dokploy, or null: writes through the domain would land in ServerOS's copy, which the copy then
     * replaces. Every job is asked as it's sent to the machine.
     */
    static async refusal(machine: Machine, kind: string, job: Bag): Promise<string | null> {
        const service = job.service ?? null;
        if (kind !== 'deploy' || typeof service !== 'string' || !anyTruthy(job.domains ?? [])) {
            return null;
        }
        const copying = (await ImportItem.query()
            .whereIn('data_state', DokployData.BUSY)
            .whereHas('import', (q) => q.where('machine_id', machine.id))
            .with('import')
            .orderBy('id')
            .get()) as ImportItem[];
        for (const database of copying) {
            if (await DokployData.stale(database)) continue;
            const record = await database.related<Import>('import');
            const snapshot = (record.snapshot as Snapshot | null) ?? null;
            if ((await DokployData.users(database, snapshot)).some((app) => app.service === service)) {
                return __(
                    ':app may use :database, whose data is copying from :platform now. The copy would replace what a domain writes to it. Add the domain once the copy has finished.',
                    {
                        app: service,
                        database: String(database.service),
                        platform: Platform.name(record.platform),
                    },
                );
            }
        }

        return null;
    }

    /** A job already over by the time the request that sent it reads it again. Finished, it's handled now: only the first word counts, this or the machine's. */
    private async settle(job: DaemonJob): Promise<void> {
        await job.refresh();
        if (!job.isActive()) {
            await this.jobFinished(job);
        }
    }

    /**
     * Lets go of Dokploy's container once a copy that adopted it is over, so it isn't a service the
     * panel can stop or remove. The item keeps the container it adopted until the machine says it
     * let go (jobFinished), so imports:tidy asks again when the machine couldn't be asked, or the
     * unadopt failed there.
     *
     * It's asked even when the machine has moved to another workspace since: it only undoes
     * ServerOS's own adopt and changes nothing about the data, and kept, Dokploy's database would
     * stay a service the machine's new workspace could stop or remove with its data.
     */
    private async release(item: ImportItem, user: User | null, machine: Machine | null): Promise<void> {
        const source = item.data_adopted;
        if (source === null || user === null || machine === null) {
            return;
        }
        const last = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'unadopt').where('service', source).orderByDesc('created_at').first();
        // One on its way is waited for. One that failed is asked again, but not every few minutes.
        if (last !== null && (last.isActive() ? !DokployData.unheard(last) : last.state !== 'succeeded' && (last.updated_at?.gt(now().subMinutes(30)) ?? false))) {
            return;
        }
        try {
            await this.queue.queue(machine, user, 'unadopt', { type: 'unadopt', service: source }, source);
        } catch (e) {
            // The machine can't be asked now: imports:tidy asks again.
            if (!(e instanceof RuntimeException)) throw e;
        }
    }

    /**
     * Whether an item said to be adopting or copying isn't: its job is gone, over without the item
     * hearing, or the machine stopped reporting on it for longer than it may run. A copy whose
     * script may still run on the machine (lingering) counts only once its time is up, since the
     * script stops itself by then. Until that, it's copying: it can't be copied again, and whatever
     * waits for copies to finish waits for it.
     */
    private static async stale(item: ImportItem): Promise<boolean> {
        if (!DokployData.BUSY.includes(String(item.data_state))) {
            return false;
        }
        const job = item.data_job_id === null ? null : await DaemonJob.query().find(item.data_job_id);
        if (job === null) {
            // Claimed but not queued yet: give the request that claimed it time to finish.
            return item.updated_at === null || item.updated_at.lt(now().subMinutes(5));
        }
        if (job.isActive()) {
            return DokployData.unheard(job);
        }

        return !DokployData.lingering(job);
    }

    /**
     * Whether a job is over but what it started may still run on the machine. Stopping a copy, the
     * daemon restarting under it, or the daemon giving up on it at its own limit (an hour for a
     * command, today) ends only the `docker exec` client: the script in Dokploy's container goes on
     * until it stops itself, by its deadline. Only an exit code says the script ended. An adopt that
     * was stopped may still go through.
     */
    private static lingering(job: DaemonJob): boolean {
        if (job.isActive()) {
            return false;
        }
        const error = errorOf(job);
        const phase = error.phase ?? null;
        const unsure =
            job.kind === 'service_exec'
                ? !isInt(resultOf(job).exit_code) &&
                  (['cancelled', 'timed_out'].includes(job.state) ||
                      phase === 'interrupted' ||
                      phase === 'timeout' ||
                      (phase === 'exec' && String(error.message ?? '').startsWith('the command was still running after')))
                : job.state === 'cancelled';

        // The job's own timeout is the script's, and a minute: it has stopped itself by then.
        return unsure && (job.updated_at?.gte(now().subSeconds(job.timeoutSecs())) ?? false);
    }

    /** How long a copy's job gave its script, in minutes. */
    private static minutes(job: DaemonJob): number {
        const limit = commandJob(job).timeout_secs;

        return Math.floor((isInt(limit) && limit > 0 ? limit : DokployData.timeout()) / 60);
    }

    /** A job still said to run that the machine hasn't said a word about for longer than it may run. */
    private static unheard(job: DaemonJob): boolean {
        return job.isActive() && job.isStale() && (job.updated_at?.lt(now().subSeconds(job.timeoutSecs() + 120)) ?? true);
    }

    /**
     * Copies said to be adopting or copying whose job is over without word reaching them, that
     * never went out, or whose machine went quiet: settled, so the page doesn't wait on them for
     * ever. Containers a copy adopted and couldn't let go of yet are let go of. Returns how many it
     * settled.
     */
    async settleStuck(): Promise<number> {
        let settled = 0;
        const items = (await ImportItem.query()
            .whereIn('data_state', DokployData.BUSY)
            .where('updated_at', '<', now().subMinutes(10))
            .with('import.machine')
            .get()) as ImportItem[];
        for (const item of items) {
            if (!(await DokployData.stale(item))) {
                continue;
            }
            const record = await item.related<Import>('import');
            const machine = await record.related<Machine | null>('machine');
            const job = item.data_job_id === null ? null : await DaemonJob.query().find(item.data_job_id);
            if (job !== null && DokployData.unheard(job)) {
                const won = await ImportItem.query()
                    .whereKey(item.id)
                    .where('data_job_id', job.id)
                    .whereIn('data_state', DokployData.BUSY)
                    .update({
                        data_state: 'failed',
                        data_note: DokployData.partly(__(':machine stopped reporting on the copy.', { machine: machine?.name ?? '' }), item),
                        updated_at: now(),
                    });
                if (won === 1) {
                    const user = (await job.related<User | null>('user')) ?? (await record.related<User | null>('user'));
                    await this.release(await item.refresh(), user, machine);
                }
                settled++;

                continue;
            }
            if (job !== null) {
                // As if its word had come: copied, failed, or on to the copy after its adopt.
                await this.jobFinished(job);
            }
            // Unless its job's word moved it on, to a copy of its own.
            const fresh = await item.fresh();
            if (fresh !== null && DokployData.BUSY.includes(String(fresh.data_state)) && fresh.data_job_id === item.data_job_id) {
                await this.fail(fresh, __('The copy didn’t start. Copy the data again.'));
            }
            settled++;
        }

        const adopted = (await ImportItem.query()
            .whereNotNull('data_adopted')
            .where((q) => q.whereNull('data_state').orWhereNotIn('data_state', DokployData.BUSY))
            .with('import.machine')
            .get()) as ImportItem[];
        for (const item of adopted) {
            const record = await item.related<Import>('import');
            await this.release(item, await record.related<User | null>('user'), await record.related<Machine | null>('machine'));
        }

        return settled;
    }

    private async fail(item: ImportItem, why: string): Promise<void> {
        await item.forceFill({ data_state: 'failed', data_note: mbSubstr(why, 0, 1000) }).save();
    }

    /**
     * What a copy that worked says: that the rows match the dump's, which is all it checks, since
     * Dokploy's database keeps taking writes; how far the dump was one moment; and what it didn't
     * copy (Dokploy's other databases on the same server).
     */
    private static checked(item: ImportItem, output: string[], platform: string): string {
        let tables: number | null = null;
        const others: string[] = [];
        for (const line of output) {
            const m = /^serveros-copy rows (\d+)$/.exec(line);
            if (m) {
                tables = Number(m[1]);
            } else if (line.startsWith('serveros-copy other ')) {
                others.push(line.slice('serveros-copy other '.length));
            }
        }
        const [kind] = item.key.split(':', 1);
        let note =
            tables === null
                ? __('Copied.')
                : kind === 'mongo'
                  ? tables === 1
                      ? __('Documents match in 1 collection.')
                      : __('Documents match in :count collections.', { count: String(tables) })
                  : tables === 1
                    ? __('Rows match in 1 table.')
                    : __('Rows match in :count tables.', { count: String(tables) });
        if (tables !== null) {
            note += ' ' + __('Counts are from the dump: :platform keeps taking writes.', { platform });
        }
        // mysqldump's --single-transaction holds only InnoDB still, and mongodump runs without --oplog.
        if (kind === 'mysql' || kind === 'mariadb') {
            note += ' ' + __('Only InnoDB tables are dumped at a single moment.');
        } else if (kind === 'mongo') {
            note += ' ' + __('Each collection is dumped at its own moment.');
        }
        if (others.length > 0) {
            note += ' ' + __('Not copied: :names, also on :platform’s server. Move them yourself if apps use them.', { names: others.join(', '), platform });
        }

        return note;
    }

    /**
     * Why a copy didn't work, from how its script stopped. Unless it stopped before emptying
     * anything, or its load rolled back (Postgres loads in one transaction), it says ServerOS's copy
     * may now be empty or partial: MySQL's and MongoDB's loads can't be undone.
     */
    private static why(item: ImportItem, job: DaemonJob, output: string[], platform: string): string {
        const code = resultOf(job).exit_code ?? null;
        const name = String(item.service);
        // Only Postgres's load is one transaction.
        const partly =
            item.key.startsWith('postgres:') && output.map((line) => line.trim()).includes(DokployData.ROLLED_BACK)
                ? (why: string) => DokployData.unchanged(why, item)
                : (why: string) => DokployData.partly(why, item);
        const elsewhere = __(
            'Nothing changed: the database on :name’s port isn’t ServerOS’s :name, so ServerOS didn’t empty it. Check :name is running, then copy the data again.',
            { name },
        );
        if (job.state === 'succeeded' && isInt(code)) {
            switch (code) {
                case 3: {
                    let from: number | null = null;
                    output.forEach((line, i) => {
                        if (line.startsWith('The row counts differ.')) from = i;
                    });
                    if (from !== null) {
                        return partly(output.slice(from, from + 24).join('\n'));
                    }
                    break;
                }
                case 4:
                    return elsewhere;
                case 5:
                    return __('An earlier copy from :platform’s database is still running. Wait for it to finish, then copy the data again.', { platform });
                case 6:
                    return __('Nothing changed: :platform’s container has no timeout command that works, and without one nothing would stop the copy at its time limit.', { platform });
                case 124:
                    return partly(__('The copy took longer than :minutes minutes and stopped itself.', { minutes: String(DokployData.minutes(job)) }));
            }
        }
        const said = DokployData.said(output);
        for (const line of said) {
            // The session that loads it found it's somewhere else, and stopped before emptying anything:
            // Postgres raises this, and MySQL's check is the first line it runs.
            if (line.includes('isn’t in ServerOS’s container, so nothing changed.') || line.startsWith('ERROR 1242 (21000) at line 1:')) {
                return elsewhere;
            }
        }
        const message = errorOf(job).message;

        return partly(
            typeof message === 'string'
                ? message
                : said.join('\n') || (isInt(code) ? __('The copy stopped (exit code :code).', { code: String(code) }) : __('The copy stopped without an exit code.')),
        );
    }

    /** A failure's note, then that ServerOS's copy may be part loaded, within the note's length. */
    private static partly(why: string, item: ImportItem): string {
        return DokployData.tail(why, __('ServerOS’s :name may now be empty or hold only part of the data. Copy the data again.', { name: String(item.service) }));
    }

    /** A failure's note, then that ServerOS's copy is as it was: its load rolled back. */
    private static unchanged(why: string, item: ImportItem): string {
        return DokployData.tail(why, __('Nothing changed in ServerOS’s :name: the load rolled back. Copy the data again.', { name: String(item.service) }));
    }

    private static tail(why: string, tail: string): string {
        return mbSubstr(why, 0, 999 - mbStrlen(tail)) + '\n' + tail;
    }

    /**
     * What a copy's output says went wrong: the script's own lines and the clients' errors, never the
     * rows they quote. Postgres puts the row it failed on in CONTEXT and DETAIL lines, and the
     * statement in LINE and QUERY ones, so those go, and a value quoted in an error is blanked.
     */
    private static said(output: string[]): string[] {
        const said: string[] = [];
        for (const raw of output) {
            let line = raw.trim();
            if (/^(The copy (ran out|stopped)|An earlier copy |ServerOS couldn’t tell |The database on port \d+ isn’t )/u.test(line)) {
                said.push(line);

                continue;
            }
            if (!/\b(ERROR|FATAL|PANIC)\b|\berror\b|\bFailed:/i.test(line) || /^(\S+:\d+:\s+)?(CONTEXT|DETAIL|HINT|LINE \d+|QUERY|STATEMENT|WHERE):/.test(line)) {
                continue;
            }
            line = line
                .replace(/'(?:[^'\\]|\\.|'')*'/g, "'…'")
                .replace(/: "(?:[^"]|"")*"$/g, ': "…"')
                .replace(/dup key: \{.*\}/g, 'dup key: { … }');
            said.push(mbSubstr(line, 0, 300));
        }

        return said.slice(-6);
    }

    /**
     * Dokploy's running container for a service, as the machine reported it: a Swarm task, named
     * `<appName>.<slot>.<task>`. Swarm keeps the tasks that exited before it, under the same name.
     */
    static container(machine: Machine, appName: string): Bag | null {
        for (const found of inventoryServices(machine)) {
            if (!isRecord(found)) continue;
            const name = String(found.name ?? '').replace(/^\/+/, '');
            if (
                appName !== '' &&
                String(found.key ?? '').startsWith('docker:') &&
                (name === appName || name.startsWith(`${appName}.`)) &&
                (found.status ?? 'running') === 'running'
            ) {
                return found;
            }
        }

        return null;
    }

    /**
     * The settings the copy runs with: both sides' logins, by name, so they stay out of the command
     * line and the job's log, and the container ServerOS's side has to be in.
     */
    static env(service: SnapshotService, host: string, port: number, targetId: string): Record<string, string> {
        const d = (service.database ?? {}) as Record<string, string | null | undefined>;
        const target = { TARGET_HOST: host, TARGET_PORT: String(port), TARGET_ID: targetId };
        switch (service.kind) {
            case 'postgres':
                return {
                    ...target,
                    SOURCE_USER: d.user ?? 'postgres',
                    SOURCE_PASSWORD: d.password ?? '',
                    SOURCE_DB: d.name ?? 'postgres',
                    TARGET_USER: d.user ?? 'postgres',
                    TARGET_PASSWORD: d.password ?? '',
                    TARGET_DB: d.name ?? 'postgres',
                };
            case 'mysql':
            case 'mariadb':
                if (String(d.name ?? '').includes('`')) {
                    // The script names it in SQL, between backticks.
                    throw new RuntimeException(__('ServerOS can’t copy a database whose name has a backtick in it.'));
                }

                return { ...target, SOURCE_PASSWORD: d.rootPassword ?? '', SOURCE_DB: d.name ?? '', TARGET_PASSWORD: d.rootPassword ?? '', TARGET_DB: d.name ?? '' };
            case 'mongo': {
                const login = `${rawurlencode(d.user ?? 'mongo')}:${rawurlencode(d.password ?? '')}`;

                return {
                    ...target,
                    SOURCE_URI: `mongodb://${login}@127.0.0.1:27017/?authSource=admin`,
                    TARGET_URI: `mongodb://${login}@${host}:${port}/?authSource=admin`,
                };
            }
            default:
                throw new RuntimeException(`${service.kind} data can’t be copied.`);
        }
    }

    /**
     * The copy, as a shell script run in Dokploy's container:
     *
     * - One at a time per container (a lock in /tmp, or TMPDIR), each in its own folder. Every
     *   client runs under `timeout` with what's left of the script's own deadline, since stopping
     *   the job only stops the client that started it, not the script.
     * - Nothing runs in the background, and every process is waited for: Dokploy's container runs
     *   the database as its first process, which would be left to reap them, and Postgres takes a
     *   child it doesn't know ending on a signal for a crash.
     * - It asks the database on ServerOS's port which container it's in, and stops unless it's the
     *   one the panel named (TARGET_ID).
     * - The dump streams through a pipe into ServerOS's copy, never to a file. The session that
     *   loads it first checks the container again, then empties the copy (so tables Dokploy no
     *   longer has don't stay behind), so neither can reach another database. It starts only once
     *   the dump has, so a dump that can't start changes nothing.
     * - Postgres empties and loads it in one transaction, which commits only once the dump has said
     *   it's complete: a load or dump that stops part way rolls back, and ServerOS's copy is as it
     *   was. MySQL's and MongoDB's can't be undone, so a failed copy there may leave it empty or
     *   partial.
     * - Rows are counted as they pass, from the dump itself, so the numbers are the dump's own
     *   snapshot, and Dokploy's database is read once. They're then checked against ServerOS's
     *   copy, which takes no writes.
     *
     * Exit codes: 3 the rows differ, 4 the other end isn't ServerOS's copy, 5 a copy is running
     * already, 6 no timeout to hold it to its deadline, 124 out of time.
     */
    static command(kind: string, timeout: number | null = null): string {
        let body: string;
        switch (kind) {
            case 'postgres':
                body = DokployData.postgres();
                break;
            case 'mysql':
                body = DokployData.mysql('mysqldump', 'mysql');
                break;
            case 'mariadb':
                body = DokployData.mysql('mariadb-dump --skip-ssl', 'mariadb --skip-ssl');
                break;
            case 'mongo':
                body = DokployData.mongo();
                break;
            default:
                throw new RuntimeException(`${kind} data can’t be copied.`);
        }

        return (
            strtr(DokployData.HEAD, { '{DEADLINE}': String((timeout ?? DokployData.timeout()) - DokployData.MARGIN) }) +
            '\n' +
            body +
            '\n' +
            strtr(DokployData.STREAMED, { '{ROLLED_BACK}': DokployData.ROLLED_BACK }) +
            '\n' +
            DokployData.CHECK
        );
    }

    private static readonly HEAD = [
        'set -e',
        'umask 077',
        "case \"$TARGET_ID\" in ''|*[!0-9a-f]*) echo 'ServerOS couldn’t tell which container its copy is in.' >&2; exit 4 ;; esac",
        '# Every client runs under timeout: without it, nothing would stop the copy at its deadline.',
        "if ! timeout -k 10 5 true >/dev/null 2>&1; then echo 'This container has no timeout command that works, so the copy didn’t start.' >&2; exit 6; fi",
        'now=$(date +%s)',
        'end=$((now + {DEADLINE}))',
        "# T runs a client under timeout with what's left until the deadline; call deadline right before each.",
        'deadline() {',
        '  left=$((end - $(date +%s)))',
        '  if [ "$left" -le 0 ]; then echo \'The copy ran out of time and stopped.\' >&2; exit 124; fi',
        '  T="timeout -k 10 $left"',
        '}',
        'L="${TMPDIR:-/tmp}/serveros-import-copy.lock"',
        'if ! mkdir "$L" 2>/dev/null; then',
        "  # A copy that's running holds the lock until its deadline, which it noted.",
        '  held=$(cat "$L/until" 2>/dev/null || echo 0)',
        '  if [ "$now" -lt $((held + 60)) ]; then echo \'An earlier copy from this database is still running.\' >&2; exit 5; fi',
        '  rm -rf "$L"',
        '  mkdir "$L"',
        'fi',
        'D=',
        'trap \'rm -rf "$L" ${D:+"$D"}\' EXIT',
        'echo "$end" > "$L/until"',
        'D=$(mktemp -d "${TMPDIR:-/tmp}/serveros-import-copy.XXXXXX")',
        ': > "$D/dumped.raw"',
    ].join('\n');

    /** How each side of the stream ended, the load first: a dump that stopped part way can still load what it sent. */
    private static readonly STREAMED = [
        'for s in load dump count; do',
        '  r=$(cat "$D/$s.rc" 2>/dev/null || echo 1)',
        '  # Postgres loads in one transaction, which a load that stopped rolls back.',
        '  if [ "$s" = load ] && [ "$r" != 0 ] && [ -n "${ATOMIC:-}" ]; then echo \'{ROLLED_BACK}\' >&2; fi',
        '  case "$r" in',
        '    0) ;;',
        "    124|137|143) echo 'The copy ran out of time and stopped.' >&2; exit 124 ;;",
        '    *) echo "The copy stopped: the $s ended with exit code $r." >&2; exit 1 ;;',
        '  esac',
        'done',
    ].join('\n');

    /** The dump's rows against ServerOS's copy's, listing only those that differ. Plain shell: some images have no cmp or diff. */
    private static readonly CHECK = [
        'LC_ALL=C sort "$D/dumped.raw" > "$D/dumped.txt"',
        'LC_ALL=C sort "$D/target.raw" > "$D/target.txt"',
        'if [ "$(cat "$D/dumped.txt")" != "$(cat "$D/target.txt")" ]; then',
        "  echo 'The row counts differ. In Dokploy’s dump:'",
        '  LC_ALL=C awk \'FILENAME == ARGV[1] { t[$0] = 1; next } !($0 in t)\' "$D/target.txt" "$D/dumped.txt"',
        "  echo 'In ServerOS:'",
        '  LC_ALL=C awk \'FILENAME == ARGV[1] { t[$0] = 1; next } !($0 in t)\' "$D/dumped.txt" "$D/target.txt"',
        '  exit 3',
        'fi',
        'echo "serveros-copy rows $(wc -l < "$D/dumped.txt" | tr -d \' \')"',
    ].join('\n');

    /** What a Postgres copy says when its load stopped: in one transaction, it rolled back. */
    private static readonly ROLLED_BACK = 'The load rolled back, so ServerOS’s copy is as it was.';

    /** What a copy says, and how it stops, when the other end isn't ServerOS's container. */
    private static readonly ELSEWHERE = 'echo "The database on port $TARGET_PORT isn’t in ServerOS’s container, so nothing changed." >&2; exit 4';

    private static postgres(): string {
        const source = 'PGPASSWORD="$SOURCE_PASSWORD" $T psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U "$SOURCE_USER" -d "$SOURCE_DB"';
        // Warnings only: emptying the copy notes every table it drops.
        const target =
            'PGOPTIONS=\'-c client_min_messages=warning\' PGPASSWORD="$TARGET_PASSWORD" $T psql -X -v ON_ERROR_STOP=1 -h "$TARGET_HOST" -p "$TARGET_PORT" -U "$TARGET_USER" -d "$TARGET_DB"';

        // The load is one transaction. pg_dump wraps large objects' data in a BEGIN and COMMIT of its own,
        // which would commit it part way, so those two lines go. The dump's last line says it's complete:
        // a stream that ends without it (pg_dump stopped, or was stopped) ends on an error, which rolls back.
        return strtr(
            [
                'deadline',
                "seen=$({TARGET} -tAc \"select btrim(pg_read_file('/etc/hostname'), E' \\r\\n')\")",
                'if [ "$seen" != "$TARGET_ID" ]; then {ELSEWHERE}; fi',
                'deadline',
                "{SOURCE} -tAc \"select 'serveros-copy other ' || datname from pg_database where datallowconn and not datistemplate and datname not in (current_database(), 'postgres') order by 1\"",
                'cat > "$D/pre.sql" <<\'SQL\'',
                "select set_config('serveros.copy_target', :'serveros_copy_target', false);",
                'do $$ begin',
                "  if btrim(pg_read_file('/etc/hostname'), E' \\r\\n') is distinct from current_setting('serveros.copy_target') then",
                "    raise exception 'This database isn’t in ServerOS’s container, so nothing changed.';",
                '  end if;',
                'end $$;',
                'do $$ declare s text; begin',
                "  for s in select nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema' loop",
                "    execute format('drop schema %I cascade', s);",
                '  end loop;',
                '  -- What the dump makes outside a schema, which dropping them leaves.',
                '  for s in select subname from pg_subscription where subdbid = (select oid from pg_database where datname = current_database()) loop',
                "    execute format('alter subscription %I disable', s);",
                "    execute format('alter subscription %I set (slot_name = none)', s);",
                "    execute format('drop subscription %I', s);",
                '  end loop;',
                '  for s in select pubname from pg_publication loop',
                "    execute format('drop publication %I', s);",
                '  end loop;',
                '  perform lo_unlink(oid) from pg_largeobject_metadata;',
                'end $$;',
                'create schema if not exists public;',
                'SQL',
                'cat > "$D/count.awk" <<\'AWK\'',
                'NR == 1 { while ((getline l < pre) > 0) print l; close(pre) }',
                'c != "" { print; if ($0 == "\\\\.") { print c " " n > out; c = "" } else n++; next }',
                '/^-- Data for Name: .*; Type: BLOBS; / { lo = 1 }',
                'lo == 1 && $0 == "BEGIN;" { lo = 2; next }',
                'lo == 1 && $0 !~ /^(--.*)?$/ { lo = 0 }',
                'lo == 2 && $0 == "COMMIT;" { lo = 0; next }',
                '{ print }',
                '$0 == "-- PostgreSQL database dump complete" { done = 1; next }',
                '$0 !~ /^(--.*|\\\\unrestrict .*)?$/ { done = 0 }',
                '/^COPY .* FROM stdin;$/ { c = substr($0, 6); sub(/ \\(.*\\) FROM stdin;$/, "", c); sub(/ FROM stdin;$/, "", c); n = 0 }',
                'END {',
                '  if (done) exit',
                '  if (c != "") print "\\\\."',
                '  print "do $$ begin raise exception \'The dump stopped before it finished, so nothing changed.\'; end $$;"',
                '}',
                'AWK',
                'ATOMIC=1',
                '{ deadline; rc=0; PGPASSWORD="$SOURCE_PASSWORD" $T pg_dump -h 127.0.0.1 -U "$SOURCE_USER" -d "$SOURCE_DB" --no-owner --no-privileges || rc=$?; echo "$rc" > "$D/dump.rc"; } \\',
                '  | { rc=0; LC_ALL=C awk -v pre="$D/pre.sql" -v out="$D/dumped.raw" -f "$D/count.awk" || rc=$?; echo "$rc" > "$D/count.rc"; } \\',
                '  | { deadline; rc=0; {TARGET} --single-transaction -q -o /dev/null -v serveros_copy_target="$TARGET_ID" -f - || rc=$?; echo "$rc" > "$D/load.rc"; }',
                'cat > "$D/q.sql" <<\'SQL\'',
                "select format('select %L || '' '' || count(*) from only %I.%I;', format('%I.%I', n.nspname, c.relname), n.nspname, c.relname)",
                'from pg_class c join pg_namespace n on n.oid = c.relnamespace',
                "where c.relkind = 'r' and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'",
                "  and not exists (select from pg_depend d where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')",
                'order by 1;',
                'SQL',
                'deadline',
                '{TARGET} -tA -f "$D/q.sql" > "$D/qt.sql"',
                'deadline',
                '{TARGET} -tA -f "$D/qt.sql" > "$D/target.raw"',
            ].join('\n'),
            { '{SOURCE}': source, '{TARGET}': target, '{ELSEWHERE}': DokployData.ELSEWHERE },
        );
    }

    private static mysql(dump: string, client: string): string {
        const source = `MYSQL_PWD="$SOURCE_PASSWORD" $T ${client} -h 127.0.0.1 -u root`;
        const target = `MYSQL_PWD="$TARGET_PASSWORD" $T ${client} -h "$TARGET_HOST" -P "$TARGET_PORT" -u root`;

        // Rows are counted as the brackets that open them, once the dump's strings are taken out: an INSERT
        // has its rows on one line (mysqldump) or one row a line (MariaDB 11), and a string never spans lines.
        // The load's first statement fails unless it's in ServerOS's container, which stops the client before
        // anything is dropped. A plain select into a variable, so it prints nothing: MariaDB's `do` drops the error.
        // The dump has no --databases, so it doesn't make the database: it's made with the source's default
        // character set and collation, which new tables and later migrations take.
        return strtr(
            [
                'deadline',
                "seen=$({TARGET} -N -B -r -e 'select @@hostname')",
                'if [ "$seen" != "$TARGET_ID" ]; then {ELSEWHERE}; fi',
                'deadline',
                "{SOURCE} -N -B -r -e \"select concat('serveros-copy other ', schema_name) from information_schema.schemata where schema_name not in ('mysql', 'information_schema', 'performance_schema', 'sys') and schema_name <> database() order by 1\" \"$SOURCE_DB\"",
                'deadline',
                'defaults=$({SOURCE} -N -B -r -e "select concat(default_character_set_name, \' \', default_collation_name) from information_schema.schemata where schema_name = database()" "$SOURCE_DB")',
                'cs=${defaults%% *}',
                'co=${defaults#* }',
                'case "$cs" in \'\'|*[!A-Za-z0-9_]*) cs= ;; esac',
                'case "$co" in \'\'|*[!A-Za-z0-9_]*) co= ;; esac',
                'if [ -z "$cs" ] || [ -z "$co" ] || [ "$defaults" != "$cs $co" ]; then echo \'ServerOS couldn’t tell the character set of Dokploy’s database, so the copy stopped.\' >&2; exit 1; fi',
                'printf \'%s\\n\' "select (select 1 from (select 1 union all select 2) serveros_check where @@hostname <> \'$TARGET_ID\') into @serveros_check;" > "$D/pre.sql"',
                'printf \'drop database if exists `%s`;\\ncreate database `%s` character set %s collate %s;\\nuse `%s`;\\n\' "$TARGET_DB" "$TARGET_DB" "$cs" "$co" "$TARGET_DB" >> "$D/pre.sql"',
                'cat > "$D/count.awk" <<\'AWK\'',
                'NR == 1 { while ((getline l < pre) > 0) print l; close(pre) }',
                '{ print }',
                '!ins && /^CREATE TABLE `/ { t = substr($0, 15); sub(/` \\($/, "", t); gsub(/``/, "`", t); if (!(t in n)) { n[t] = 0; o[++k] = t }; next }',
                '!ins && /^INSERT INTO `/ { i = index($0, "` VALUES"); t = substr($0, 14, i - 14); gsub(/``/, "`", t); if (!(t in n)) { n[t] = 0; o[++k] = t }',
                '  ins = 1; s = substr($0, i + 8); r = 1 }',
                'ins && !r { s = $0 }',
                'ins { r = 0; gsub(/\'([^\'\\\\]|\\\\.)*\'/, "", s); n[t] += gsub(/\\(/, "", s); if (s ~ /;[ \\t\\r]*$/) ins = 0 }',
                'END { for (i = 1; i <= k; i++) print o[i] " " n[o[i]] > out }',
                'AWK',
                '{ deadline; rc=0; MYSQL_PWD="$SOURCE_PASSWORD" $T {DUMP} -h 127.0.0.1 -u root --single-transaction --no-tablespaces --routines --triggers --events "$SOURCE_DB" || rc=$?; echo "$rc" > "$D/dump.rc"; } \\',
                '  | { rc=0; LC_ALL=C awk -v pre="$D/pre.sql" -v out="$D/dumped.raw" -f "$D/count.awk" || rc=$?; echo "$rc" > "$D/count.rc"; } \\',
                '  | { deadline; rc=0; {TARGET} || rc=$?; echo "$rc" > "$D/load.rc"; }',
                'cat > "$D/q.sql" <<\'SQL\'',
                "select concat('select concat(''', replace(replace(table_name, '\\\\', '\\\\\\\\'), '''', ''''''), ' '', count(*)) from `', replace(table_name, '`', '``'), '`;') from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE' order by table_name;",
                'SQL',
                'deadline',
                '{TARGET} -N -B -r "$TARGET_DB" < "$D/q.sql" > "$D/qt.sql"',
                'deadline',
                '{TARGET} -N -B -r "$TARGET_DB" < "$D/qt.sql" > "$D/target.raw"',
            ].join('\n'),
            { '{SOURCE}': source, '{TARGET}': target, '{DUMP}': dump, '{ELSEWHERE}': DokployData.ELSEWHERE },
        );
    }

    private static mongo(): string {
        return strtr(
            [
                'printf \'uri: %s\\n\' "$SOURCE_URI" > "$D/source.yaml"',
                'printf \'uri: %s\\n\' "$TARGET_URI" > "$D/target.yaml"',
                'cat > "$D/guard.js" <<\'JS\'',
                'const m = new Mongo(process.env.URI);',
                'const h = String(m.getDB("admin").runCommand({ hostInfo: 1 }).system.hostname).split(":")[0];',
                'if (h !== process.env.TARGET_ID) quit(4);',
                'if (process.env.EMPTY === "1") {',
                '  for (const d of m.getDBNames()) {',
                '    if (["admin", "config", "local"].includes(d)) continue;',
                '    m.getDB(d).dropDatabase();',
                '  }',
                '}',
                'JS',
                'cat > "$D/count.js" <<\'JS\'',
                'const m = new Mongo(process.env.URI);',
                'for (const d of m.getDBNames()) {',
                '  if (["admin", "config", "local"].includes(d)) continue;',
                '  for (const c of m.getDB(d).getCollectionInfos()) {',
                '    if (c.name.startsWith("system.") || !["collection", "view"].includes(c.type)) continue;',
                '    // A view restores as its definition: mongorestore counts it as 0 documents.',
                '    print(d + "." + c.name + " " + (c.type === "view" ? 0 : m.getDB(d).getCollection(c.name).countDocuments({})));',
                '  }',
                '}',
                'JS',
                'cat > "$D/count.awk" <<\'AWK\'',
                '/finished restoring .* \\([0-9]+ documents?(, [0-9]+ failures?)?\\)/ {',
                '  s = $0; sub(/.*finished restoring /, "", s)',
                '  i = match(s, / \\([0-9]+ documents?(, [0-9]+ failures?)?\\)/)',
                '  ns = substr(s, 1, i - 1); sub(/^`/, "", ns); sub(/`$/, "", ns); split(substr(s, i + 2), a, /[^0-9]+/)',
                '  c = ns; sub(/^[^.]*\\./, "", c)',
                '  if (c !~ /^system\\./) print ns " " (a[1] + a[2]) > out',
                '  next',
                '}',
                '/[Ee]rror|Failed:/ { print > "/dev/stderr" }',
                'AWK',
                'deadline',
                'st=0',
                'URI="$TARGET_URI" EMPTY=0 $T mongosh --nodb --quiet "$D/guard.js" > /dev/null || st=$?',
                'if [ "$st" = 4 ]; then {ELSEWHERE}; fi',
                'if [ "$st" != 0 ]; then exit "$st"; fi',
                'deadline',
                'URI="$SOURCE_URI" $T mongosh --nodb --quiet --eval \'new Mongo(process.env.URI).getDBNames()\' > /dev/null',
                'deadline',
                'URI="$TARGET_URI" EMPTY=1 $T mongosh --nodb --quiet "$D/guard.js" > /dev/null || st=$?',
                'if [ "$st" = 4 ]; then {ELSEWHERE}; fi',
                'if [ "$st" != 0 ]; then exit "$st"; fi',
                '{ deadline; rc=0; $T mongodump --config="$D/source.yaml" --archive --quiet || rc=$?; echo "$rc" > "$D/dump.rc"; } \\',
                '  | { deadline; rc=0; $T mongorestore --config="$D/target.yaml" --archive --nsExclude=\'admin.*\' --nsExclude=\'config.*\' --nsExclude=\'local.*\' 2>&1 > /dev/null || rc=$?; echo "$rc" > "$D/load.rc"; } \\',
                '  | { rc=0; LC_ALL=C awk -v out="$D/dumped.raw" -f "$D/count.awk" || rc=$?; echo "$rc" > "$D/count.rc"; }',
                'deadline',
                'URI="$TARGET_URI" $T mongosh --nodb --quiet "$D/count.js" > "$D/target.raw"',
            ].join('\n'),
            { '{ELSEWHERE}': DokployData.ELSEWHERE },
        );
    }

    /** The snapshot's services by their preview key. */
    private static services(snapshot: Snapshot | null): Record<string, SnapshotService> {
        const services: Record<string, SnapshotService> = {};
        for (const project of asList(snapshot?.projects) as SnapshotProject[]) {
            for (const environment of asList(project.environments) as SnapshotEnvironment[]) {
                for (const service of asList(environment.services) as SnapshotService[]) {
                    services[`${service.kind}:${service.id}`] = service;
                }
            }
        }

        return services;
    }
}
