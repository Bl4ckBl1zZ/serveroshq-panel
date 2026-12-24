/**
 * App\Support\Imports\Imports (app/Support/Imports/Imports.php): starting an import and showing
 * one, for the import page and the MCP tools alike.
 */
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Import } from '@/server/models/Import';
import { ImportItem } from '@/server/models/ImportItem';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { ProjectNode } from '@/server/models/ProjectNode';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { mbSubstr } from '@/server/support/Integrations/php';
import { Placement } from '@/server/support/Projects/Placement';
import { ProjectNetwork } from '@/server/support/Projects/ProjectNetwork';
import type { Preview } from './Dokploy/DokployPreview';
import { Platform } from './Platform';

export type ImportCredentials = { url: string; key: string } | { bundle: string; passphrase: string };

export interface ImportPresent {
    id: number;
    platform: string;
    source: string;
    label: string;
    status: string;
    error: string | null;
    errorField: string | null;
    version: string | null;
    machine: number | null;
    cleared: boolean;
    moving: boolean;
    readAt: string | null;
    createdAt: string | null;
}

export interface ImportMove {
    state: string;
    service: string | null;
    error: string | null;
    project: string | null;
    /** For a database: where copying its data from the platform stands. */
    data: { state: string; note: string | null; at: string | null } | null;
}

export const Imports = {
    /** How long an import is kept: what it read includes every app's secrets, and it's a step on the way to moving, not a record. */
    KEEP_DAYS: 7,

    /** How long a moved import keeps what it read (every app's env and passwords) for the steps after moving. */
    KEEP_MOVED_DAYS: 30,

    /** How long a read may say it's reading before it counts as stopped. */
    READ_MINUTES: 10,

    /**
     * What a deploy an import's move sends is marked with (daemon_jobs.trigger, 16 characters), so
     * it's told apart from anyone's own deploy of a service with the same name.
     */
    trigger(record: Import | number): string {
        return `import:${typeof record === 'number' ? record : record.id}`;
    },

    /** Whether the workspace has a read underway: one at a time, since each can be large. */
    reading(workspace: Workspace): Promise<boolean> {
        return Import.query()
            .where('workspace_id', workspace.id)
            .where('status', Import.READING)
            .where('updated_at', '>=', now().subMinutes(Imports.READ_MINUTES))
            .exists();
    },

    /**
     * Keeps what the import was given and reads it in the background. The caller records it, as the
     * page or the MCP tool it came from.
     *
     * @param platform one of Platform.ALL
     */
    async start(
        workspace: Workspace,
        user: User | null,
        machine: Machine | null,
        source: string,
        label: string,
        credentials: ImportCredentials,
        platform: string = Platform.DOKPLOY,
    ): Promise<Import> {
        const created = await Import.query().forceCreate({
            workspace_id: workspace.id,
            user_id: user?.id ?? null,
            machine_id: machine?.id ?? null,
            platform,
            source,
            label: mbSubstr(label, 0, 255),
            status: Import.READING,
            credentials,
        });
        const { ReadImport } = await import('@/server/jobs/ReadImport');
        await ReadImport.dispatch(created.id);

        return created.refresh();
    },

    /**
     * Reads an import again with what it's given anew (the key or the passphrase isn't kept once
     * it's read), keeping what it read until the new read is in. Changes made on the platform since show in
     * what would move.
     */
    async readAgain(record: Import, credentials: ImportCredentials): Promise<Import> {
        await record.forceFill({ status: Import.READING, credentials, error: null, error_field: null }).save();
        const { ReadImport } = await import('@/server/jobs/ReadImport');
        await ReadImport.dispatch(record.id);

        return record.refresh();
    },

    /** The workspace's recent imports, newest first. */
    async recent(workspace: Workspace): Promise<ImportPresent[]> {
        const imports = await Import.query().where('workspace_id', workspace.id).latest('id').limit(5).get();

        return Promise.all(imports.map((record) => Imports.present(record)));
    },

    async present(record: Import): Promise<ImportPresent> {
        const { MoveImport } = await import('@/server/jobs/MoveImport');

        return {
            id: record.id,
            platform: record.platform,
            source: record.source,
            label: record.label,
            status: record.status,
            error: record.error,
            errorField: record.error_field,
            version: record.version,
            machine: record.machine_id,
            cleared: Imports.cleared(record),
            // A move queued or running, before any of its services is deploying: the page keeps looking until it's over.
            moving: await MoveImport.underway(record),
            readAt: record.read_at?.toIso8601String() ?? null,
            createdAt: record.created_at?.toIso8601String() ?? null,
        };
    },

    /**
     * Whether what a read import read has been cleared (a month after it moved: it holds every
     * app's secrets), so it has to be read again before anything more moves. Asked of the stored
     * column, so the snapshot isn't decrypted to find out.
     */
    cleared(record: Import): boolean {
        return record.status === Import.READY && (record.getRawOriginal('snapshot') ?? null) === null;
    },

    clearedMessage(): string {
        return __('What it read was cleared after :days days, since it holds every app’s secrets. Read it again, then move the rest.', { days: String(Imports.KEEP_MOVED_DAYS) });
    },

    /** What would move, once the import is read. */
    async preview(record: Import): Promise<Preview | null> {
        if (record.status !== Import.READY || record.snapshot === null) return null;
        const { DokployPreview } = await import('./Dokploy/DokployPreview');

        return new DokployPreview(
            record.snapshot,
            await record.related<Workspace>('workspace'),
            await record.related<Machine | null>('machine'),
            await Imports.own(record),
            await Imports.pinned(record),
            Platform.name(record.platform),
        ).build();
    },

    /**
     * The name each service this import is moving, or has moved, has on the machine, by its
     * preview key: it keeps that name on every run, and nothing else in the import gets it. One
     * that failed keeps its name too, so trying it again replaces what it left rather than making a
     * "-2" beside it, unless the name isn't its own any more.
     */
    async pinned(record: Import): Promise<Record<string, string>> {
        const machine = await record.related<Machine | null>('machine');
        const pinned: Record<string, string> = {};
        const items = (await record
            .items()
            .whereNotNull('service')
            .whereIn('state', [ImportItem.DEPLOYING, ImportItem.DONE, ImportItem.FAILED])
            .where('key', 'not like', 'project:%')
            .where('key', 'not like', 'environment:%')
            .get()) as ImportItem[];
        for (const item of items) {
            if (typeof item.service === 'string' && (item.state !== ImportItem.FAILED || (machine !== null && (await stillItsName(machine, item))))) {
                pinned[item.key] = item.service;
            }
        }

        return pinned;
    },

    /** The apps an import has put on its machine, or is putting there. */
    async own(record: Import): Promise<string[]> {
        const services = await record.items().whereNotNull('service').where('state', '!=', ImportItem.FAILED).pluck<unknown>('service');

        return services.filter((service): service is string => typeof service === 'string');
    },

    /** Where each service of an import stands in moving, by its preview key. */
    async moves(record: Import): Promise<Record<string, ImportMove>> {
        const moves: Record<string, ImportMove> = {};
        for (const item of (await record.items().whereNotNull('service').with('project').get()) as ImportItem[]) {
            const project = await item.related<Project | null>('project');
            moves[item.key] = {
                state: item.state,
                service: item.service,
                error: item.error,
                project: (project?.uid as string | undefined) ?? null,
                data:
                    item.data_state === null
                        ? null
                        : {
                              state: item.data_state,
                              note: item.data_note,
                              at: item.data_at?.toIso8601String() ?? null,
                          },
            };
        }

        return moves;
    },

    /**
     * Whether a deploy was cancelled too recently to be sure it stopped: the panel may have stopped
     * waiting while the machine kept going, so it's not taken off until its time is up.
     */
    justCancelled(job: DaemonJob): boolean {
        return job.state === 'cancelled' && job.updated_at?.gt(now().subSeconds(DaemonJobQueue.DEPLOY_TIMEOUT_SECS + 60)) === true;
    },

    /**
     * A deploy an import started has finished: the service has moved, or it failed and is taken
     * back off its project and the machine, so Dokploy's copy stays the only one and running the
     * import again retries it.
     *
     * A deploy of the service sent since (a retry from the job page, once this one was cancelled)
     * carries the move on, and says how it went: one that worked has moved it, and nothing is taken
     * off; one still going, or cancelled too recently to be sure it stopped, is waited for.
     */
    async jobFinished(job: DaemonJob): Promise<void> {
        const item = (await ImportItem.query().where('daemon_job_id', job.id).first()) as ImportItem | null;
        if (item === null || item.state !== ImportItem.DEPLOYING) {
            return;
        }
        if (job.state !== 'succeeded') {
            const later = (await DaemonJob.query()
                .where('machine_id', job.machine_id)
                .where('kind', 'deploy')
                .where('service', job.service)
                .whereKeyNot(job.id)
                .where('created_at', '>=', job.created_at)
                .latest()
                .get()) as DaemonJob[];
            const next = later.find((candidate) => candidate.state === 'succeeded') ?? later.find((candidate) => candidate.isActive()) ?? later[0] ?? null;
            if (next !== null && (next.isActive() || Imports.justCancelled(next))) {
                // Its word settles it, or, cancelled moments ago and maybe still running, a later tidy does.
                await item.forceFill({ daemon_job_id: next.id }).save();

                return;
            }
            job = next ?? job;
        }
        if (job.state === 'succeeded') {
            // Its error was cleared when it went out: one given since (its database moved port) stays.
            await item.forceFill({ state: ImportItem.DONE, daemon_job_id: job.id }).save();

            return;
        }

        const reason = job.error?.message;
        const message = typeof reason === 'string' ? reason : __('The deploy didn’t finish.');
        // Followed from the last deploy that went out, so trying it again keeps its name.
        await item.forceFill({ state: ImportItem.FAILED, daemon_job_id: job.id, error: mbSubstr(message, 0, 1000) }).save();
        const record = (await item.related<Import>('import')) as Import;
        const workspace = await record.related<Workspace>('workspace');
        const user = (await job.related<User | null>('user')) ?? (await record.related<User | null>('user')) ?? (await workspace.related<User | null>('owner'));
        const node = await item.related<ProjectNode | null>('node');
        const machine = node === null ? null : await node.related<Machine>('machine');
        if (node !== null && machine !== null && user !== null) {
            for (const container of Placement.containers(machine, node.name)) {
                const key = String(container.key ?? '');
                try {
                    await DaemonJobQueue.make().queue(machine, user, 'service_remove', { type: 'service_remove', service: key, delete_data: true, delete_adopted_volumes: false }, key);
                } catch (e) {
                    // The machine went away; the failed release has nothing serving anyway.
                    if (!(e instanceof RuntimeException)) throw e;
                }
            }
            await node.delete();
            const project = await item.related<Project | null>('project');
            if (project !== null) {
                await ProjectNetwork.make().sync(project, user);
            }
        }
        await Activity.system(record.workspace_id, 'import.failed', item.service, machine, { error: item.error, platform: record.platform });
    },
};

/**
 * Whether a service that failed to move can be tried again under its name: its own deploy was
 * the last to that name (or none went out and nothing else has it), and what it left isn't still
 * being taken off, which would take a new copy's data with it.
 */
async function stillItsName(machine: Machine, item: ImportItem): Promise<boolean> {
    const name = String(item.service ?? '');
    const latest = (await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').where('service', name).latest().first()) as DaemonJob | null;
    if (latest !== null ? latest.id !== item.daemon_job_id : (await Placement.taken(machine)).services.includes(name)) {
        return false;
    }
    const left = Placement.containers(machine, name).map((container) => container.key);

    return (
        left.length === 0 ||
        !(await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'service_remove')
            .whereIn('state', ['queued', 'running'])
            .whereIn('service', left)
            .exists())
    );
}
