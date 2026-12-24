/**
 * App\Http\Controllers\MachineDockerController (app/Http/Controllers/MachineDockerController.php):
 * Docker's images, volumes and build cache on a machine: what each takes and what uses it,
 * and removing what nothing uses; and installing Docker.
 *
 *   store    POST {workspace}/machines/{machine}/docker           #[NotAudited]
 *   prune    POST {workspace}/machines/{machine}/docker/prune     #[Audited]
 *   install  POST {workspace}/machines/{machine}/docker/install   #[Audited]
 *   show     GET  {workspace}/machines/{machine}/docker/{job}
 */
import { Gate } from '@/server/auth/gate';
import { Carbon } from '@/server/laravel/carbon';
import { __ } from '@/server/laravel/translator';
import { McpContext } from '@/server/mcp/McpContext';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { isRuntimeException } from '@/server/support/Deploys/php';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: NotAudited('A read-only listing of images and volumes'), prune: Audited, install: Audited };

type Bag = Record<string, unknown>;

const KINDS = ['docker_resources', 'docker_prune', 'docker_install'];

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);
const valuesOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []);
const isInt = (value: unknown): value is number => Number.isInteger(value);
/** (int) of a decoded value. */
const int = (value: unknown): number => (typeof value === 'number' ? Math.trunc(value) : typeof value === 'string' ? Math.trunc(Number.parseFloat(value) || 0) : value === true ? 1 : 0);

async function unavailable(machine: Machine, queue: DaemonJobQueue): Promise<string | null> {
    if (!DaemonJobQueue.canManageImages(machine)) {
        return __('Its ServerOS daemon is too old to list images and volumes. Update it from the machine’s page first.');
    }

    return queue.unavailable(machine);
}

/** MachineDockerController::present(). */
export function present(job: DaemonJob): Bag {
    const result: Bag = isRecord(job.result) ? job.result : {};
    const list = (key: string): Bag[] => valuesOf(result[key]).filter(isRecord);

    const out: Bag = {
        jobId: job.id,
        kind: job.kind,
        state: job.isStale() ? 'stale' : job.state,
        finished: McpContext.FINISHED.includes(job.state),
        error: (isRecord(job.error) ? job.error.message : null) ?? null,
        at: job.finished_at?.toIso8601String() ?? null,
    };
    if (job.kind === 'docker_install') {
        return {
            ...out,
            version: typeof result.version === 'string' ? result.version : null,
            installed: Boolean(result.installed ?? false),
            log: valuesOf(job.log ?? []).slice(-50),
        };
    }
    if (job.kind === 'docker_prune') {
        const cache = result.build_cache;
        return {
            ...out,
            removedImages: list('images').length,
            removedVolumes: valuesOf(result.volumes).filter((v) => typeof v === 'string').length,
            reclaimed: list('images').reduce((sum, image) => sum + int(image.size ?? 0), 0) + int(isRecord(cache) || Array.isArray(cache) ? (valuesOf(cache).length > 0 ? 1 : 0) : (cache ?? 0)),
            skipped: list('skipped').map((s) => ({ name: String(s.image ?? s.volume ?? ''), reason: String(s.reason ?? '') })),
        };
    }

    const strings = (value: unknown): string[] => valuesOf(value).filter((v): v is string => typeof v === 'string');
    const cache = isRecord(result.build_cache) ? result.build_cache : {};

    return {
        ...out,
        images: list('images').map((image) => ({
            id: String(image.id ?? ''),
            tags: strings(image.tags ?? null),
            size: int(image.size ?? 0),
            created: isInt(image.created) && image.created > 0 ? Carbon.createFromTimestamp(image.created).toAtomString() : null,
            containers: strings(image.containers ?? null),
        })),
        volumes: list('volumes').map((volume) => ({
            name: String(volume.name ?? ''),
            size: isInt(volume.size) ? volume.size : null,
            created: typeof volume.created === 'string' ? volume.created : null,
            project: typeof volume.project === 'string' ? volume.project : null,
            anonymous: Boolean(volume.anonymous ?? false),
            containers: strings(volume.containers ?? null),
        })),
        buildCache: {
            size: int(cache.size ?? 0),
            reclaimable: int(cache.reclaimable ?? 0),
        },
    };
}

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const queue = DaemonJobQueue.make();

    const reason = await unavailable(machine, queue);
    if (reason !== null) return json({ error: reason }, 409);

    let job: DaemonJob;
    try {
        job = await queue.queue(machine, req.user<User>() as User, 'docker_resources', { type: 'docker_resources' }, null, 180);
    } catch (e) {
        if (isRuntimeException(e)) return json({ error: e.message }, 503);
        throw e;
    }

    return json(present(job), 202);
};

export const prune: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        images: ['array', 'max:500'],
        'images.*': ['string', 'regex:/^sha256:[a-f0-9]{64}$/'],
        volumes: ['array', 'max:500'],
        'volumes.*': ['string', 'max:255', 'regex:/^[A-Za-z0-9_.-]+$/'],
        build_cache: ['boolean'],
    });
    const images = [...new Set(valuesOf(data.images ?? []).map(String))];
    const volumes = [...new Set(valuesOf(data.volumes ?? []).map(String))];
    const cache = Boolean(data.build_cache ?? false) && data.build_cache !== '0' && data.build_cache !== 'false';
    if (images.length === 0 && volumes.length === 0 && !cache) {
        return json({ error: __('Pick something to remove first.') }, 422);
    }
    if (!(await MachinePolicies.for(machine)).docker_cleanup) {
        return json({ error: __(MachinePolicies.KEEPS_DOCKER) }, 409);
    }
    const queue = DaemonJobQueue.make();
    const reason = await unavailable(machine, queue);
    if (reason !== null) return json({ error: reason }, 409);

    let job: DaemonJob;
    try {
        job = await queue.queue(machine, req.user<User>() as User, 'docker_prune', { type: 'docker_prune', images, volumes, build_cache: cache }, null, 600);
    } catch (e) {
        if (isRuntimeException(e)) return json({ error: e.message }, 503);
        throw e;
    }
    await Activity.record(workspace, 'machine.docker_prune', machine.name, machine, req.user<User>(), {
        images: images.length, volumes: volumes.length, build_cache: cache,
    });

    return json(present(job), 202);
};

/**
 * Installs Docker Engine with its Compose and Buildx plugins from Docker's own packages.
 * Nothing changes on a machine where Docker already runs.
 */
export const install: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    await req.validate({ confirm: ['accepted'] }, { 'confirm.accepted': __('Confirm you want Docker installed on this machine.') });

    if (!DaemonJobQueue.canDeployBuild(machine)) {
        return json({ error: __('Its ServerOS daemon is too old to install Docker. Update it from the machine’s page first, or run “curl -fsSL https://get.docker.com | sh” on it as root.') }, 409);
    }
    const queue = DaemonJobQueue.make();
    const reason = await queue.unavailable(machine);
    if (reason !== null) return json({ error: reason }, 409);
    const running = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'docker_install').whereIn('state', ['queued', 'running']).latest().first();
    if (running !== null && !running.isStale()) {
        AuditContext.nothingChanged();

        return json(present(running), 202);
    }

    let job: DaemonJob;
    try {
        job = await queue.queue(machine, req.user<User>() as User, 'docker_install', { type: 'docker_install' }, null, 900);
    } catch (e) {
        if (isRuntimeException(e)) return json({ error: e.message }, 503);
        throw e;
    }
    await Activity.record(workspace, 'machine.docker_install', machine.name, machine, req.user<User>());

    return json(present(job), 202);
};

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const job = req.routeParameter<DaemonJob>('job');
    abortUnless(machine.workspace_id === workspace.id && job.machine_id === machine.id && KINDS.includes(job.kind), 404);
    await Gate.authorize('manageMachines', workspace);

    return json(present(job));
};
