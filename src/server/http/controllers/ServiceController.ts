/**
 * App\Http\Controllers\ServiceController (app/Http/Controllers/ServiceController.php): the
 * workspace's Services page: every machine's services, groups, deploys and adoptions under way,
 * then the external services (ones that don't run on a machine).
 *
 *   index  GET {workspace}/services
 */
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { blank } from '@/server/laravel/validation/support';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ExternalServices } from '@/server/support/ExternalServices/ExternalServices';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { inertia } from '../inertia';
import { MachineResource } from '../resources/MachineResource';
import type { Handler } from '../types';

type Bag = Record<string, unknown>;

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Sorts by created_at, newest first, keeping the order of ties (sortByDesc). */
const newestFirst = (jobs: DaemonJob[]): DaemonJob[] =>
    jobs.map((job, i) => [job, i] as const)
        .sort((a, b) => (b[0].created_at?.getTime() ?? 0) - (a[0].created_at?.getTime() ?? 0) || a[1] - b[1])
        .map(([job]) => job);

/**
 * The same deploys a machine's page lists while a service builds: ones still moving, and
 * ones started in the last ten minutes.
 */
async function deploys(machineIds: number[]): Promise<DaemonJob[]> {
    const jobs = () => DaemonJob.query()
        .whereIn('machine_id', machineIds)
        .where('kind', 'deploy')
        .where('created_at', '>=', now().subSeconds(DaemonJobQueue.DEPLOY_TIMEOUT_SECS));
    const moving = ['queued', 'accepted', 'running'];

    // Moving ones are fetched apart, so a busy workspace's finished deploys can't push them out.
    return newestFirst([
        ...(await jobs().whereIn('state', moving).where('updated_at', '>=', now().subMinutes(DaemonJob.STALE_AFTER_MINUTES)).get()),
        ...(await jobs().whereNotIn('state', moving).where('created_at', '>=', now().subMinutes(10)).latest().limit(50).get()),
    ]);
}

async function adopts(machineIds: number[]): Promise<DaemonJob[]> {
    return DaemonJob.query()
        .whereIn('machine_id', machineIds)
        .where('kind', 'adopt')
        .where('created_at', '>=', now().subMinutes(DaemonJob.STALE_AFTER_MINUTES))
        .latest()
        .limit(50)
        .get();
}

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const templates = ServiceTemplateCatalog.make();
    // ServerOS's agent machines live on the Agents side.
    const machines: Machine[] = await workspace.countedMachines().orderBy('name').get();
    const ids = machines.map((machine) => machine.id);

    const live = await AppReleases.forList(new Map(machines.map((machine) => [machine.id, machine.inventory])));
    const services: Bag[] = [];
    for (const machine of machines) {
        const stats = machine.serviceStatsNow();
        for (const service of await AppReleases.visible(machine, null, live.get(machine.id))) {
            if (service.key === undefined || service.key === null) continue;
            services.push({
                ...service,
                machine: { id: machine.id, name: machine.name },
                stat: stats[String(service.key)] ?? null,
            });
        }
    }

    return inertia('workspace/Services', {
        workspace: await workspace.toPageProps(machines.length),
        services,
        groups: (await ServiceGroup.of(workspace)).map((group) => group.toPageProps()),
        machines: machines.map((machine) => {
            const facts = isRecord(machine.facts) ? machine.facts : {};
            const memory = facts.memory_bytes;
            const numeric = typeof memory === 'number' || (typeof memory === 'string' && memory.trim() !== '' && !Number.isNaN(Number(memory)));

            return {
                id: machine.id,
                name: machine.name,
                connection: MachineResource.connection(machine),
                scanned: machine.inventory != null,
                scannedAt: machine.inventory?.scanned_at ?? null,
                memoryBytes: numeric ? Math.trunc(Number(memory)) : null,
            };
        }),
        deploys: (ids.length === 0 ? [] : await deploys(ids)).map((job) => ({
            id: job.id,
            machineId: job.machine_id,
            service: job.service,
            state: job.state,
            phase: job.phase,
            progress: job.progress,
            createdAt: job.created_at?.toIso8601String() ?? null,
        })),
        adopts: (ids.length === 0 ? [] : await adopts(ids)).map((job) => ({
            id: job.id,
            machineId: job.machine_id,
            service: job.service,
            state: job.state,
            error: isRecord(job.error) ? Object.fromEntries(['message', 'next_step'].filter((k) => k in (job.error as Bag)).map((k) => [k, (job.error as Bag)[k]])) : null,
        })),
        externals: await ExternalServices.rows(workspace),
        templates: () => templates.toPageProps(),
        deployEnabled: Boolean(config('daemon.commands_enabled')) && !blank(config('daemon.gateway_internal_url')),
    });
};
