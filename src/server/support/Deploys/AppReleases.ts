/**
 * App\Support\Deploys\AppReleases (app/Support/Deploys/AppReleases.php): which of a
 * machine's containers are releases of its apps, and which release is live.
 */
import { sql } from 'kysely';
import { db, driver } from '@/server/db';
import { strval } from '@/server/laravel/php';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { AppDeploys } from './AppDeploys';
import { ContainerNames } from './ContainerNames';
import { ServiceLabels } from './ServiceLabels';

type Service = Record<string, unknown>;

/** Per machine model, like PHP's WeakMap: read once while the model lives. */
let liveCache = new WeakMap<Machine, Promise<Record<string, string>>>();

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
}

function listOf(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return isRecord(value) ? Object.values(value) : [];
}

function nameOf(service: Service): string | null {
    const name = service.name ?? null;
    return name === null ? null : strval(name);
}

function commitOf(job: DaemonJob): string | null {
    if (job.kind === 'rollback') {
        const result = job.result;
        return isRecord(result) && typeof result.commit === 'string' ? result.commit.slice(0, 12) : null;
    }
    const command = job.command;
    const spec = isRecord(command) ? command.job : undefined;
    return AppDeploys.isApp(spec) && isRecord(spec) ? strval(spec.commit ?? '').slice(0, 12) : null;
}

/** The commit each app's newest deploy or rollback left live, from a machine's jobs, oldest first. */
function liveOf(jobs: DaemonJob[]): Record<string, string> {
    const out = Object.create(null) as Record<string, string>;
    for (const job of jobs) {
        if (typeof job.service !== 'string') continue;
        const commit = commitOf(job);
        if (commit !== null) out[job.service] = commit;
    }
    return out;
}

const releases = () => DaemonJob.query().whereIn('kind', ['deploy', 'rollback']).where('state', 'succeeded').orderBy('created_at').orderBy('id');

export const AppReleases = {
    /**
     * The app and commit of a release's container, and which copy of the release it is:
     * 1 for the release's own, 2 and up for the copies a scaled app runs beside it (`-c2`).
     */
    parse(containerName: string | null): { app: string; commit: string; copy: number } | null {
        // PCRE's `$` also matches before a final newline.
        const match = /^\/?serveros-(.+)-([0-9a-f]{12})(?:-b)?(?:-c([0-9]+))?(?=\n?$)/.exec(containerName ?? '');
        if (match === null) return null;

        return { app: match[1], commit: match[2], copy: match[3] !== undefined ? Number.parseInt(match[3], 10) : 1 };
    },

    isCopy(service: Service): boolean {
        return (AppReleases.parse(typeof service.name === 'string' ? service.name : null)?.copy ?? 1) > 1;
    },

    async routeKey(machine: Machine, service: Service): Promise<string> {
        const release = AppReleases.parse(nameOf(service));
        return release !== null && Object.hasOwn(await AppReleases.live(machine), release.app) ? `app:${release.app}` : String(service.key ?? '');
    },

    /** Resolve only the releases the list can display. Never cache this partial map on a machine. */
    async forList(inventories: Map<number, Machine['inventory']>): Promise<Map<number, Record<string, string>>> {
        const live = new Map<number, Record<string, string>>();
        let pending: { id: number; app: string }[] = [];
        for (const [id, inventory] of inventories) {
            const apps = new Set<string>();
            for (const service of listOf(inventory?.services)) {
                const release = isRecord(service) && AppReleases.parse(nameOf(service));
                if (release && release.copy <= 1) apps.add(release.app);
            }
            if (!apps.size) continue;
            live.set(id, Object.create(null) as Record<string, string>);
            for (const app of apps) pending.push({ id, app });
        }

        // Deployment commands are encrypted. Validate in the panel, widening the
        // window only for unresolved pairs. Bound both parameters and rows per read.
        const key = ['mysql', 'mariadb'].includes(driver()) ? sql`binary service` : sql`service`;
        let offset = 0;
        let width = 4;
        while (pending.length) {
            const end = offset + width;
            const size = Math.floor(2000 / width);
            const next: typeof pending = [];
            for (let i = 0; i < pending.length; i += size) {
                const batch = pending.slice(i, i + size);
                const ids = batch.map(({ id }) => id);
                const match = batch.every(({ app }) => app === batch[0].app)
                    ? sql`machine_id in (${sql.join(ids)}) and ${key} = ${batch[0].app}`
                    : sql`(machine_id, ${key}) in (${sql.join(batch.map(({ id, app }) => sql`(${id}, ${app})`))})`;
                const { rows } = await sql<{ machine_id: number; service: string; pos: number }>`
                    select j.machine_id, j.kind, j.service, j.command, j.result, ranked.pos
                    from daemon_jobs j join (
                        select id, row_number() over (partition by machine_id, ${key} order by created_at desc, id desc) as pos
                        from daemon_jobs where ${match} and kind in ('deploy', 'rollback') and state = 'succeeded'
                    ) as ranked on ranked.id = j.id
                    where ranked.pos > ${offset} and ranked.pos <= ${end} order by ranked.pos`.execute(db());
                for (const row of rows) {
                    const id = Number(row.machine_id);
                    const found = live.get(id)!;
                    if (Object.hasOwn(found, row.service)) continue;
                    const commit = commitOf(DaemonJob.hydrate([row])[0]);
                    if (commit !== null) found[row.service] = commit;
                    else if (Number(row.pos) === end) next.push({ id, app: row.service });
                }
            }
            offset = end;
            width = Math.min(2000, width * 8);
            pending = next;
        }
        return live;
    },

    /** Read live() for several machines in one query. */
    async preload(machines: Machine[]): Promise<void> {
        const missing = machines.filter((machine) => !liveCache.has(machine));
        if (missing.length === 0) return;
        const jobs = new Map<number, DaemonJob[]>(missing.map((machine) => [machine.id, []]));
        for (const job of await releases().whereIn('machine_id', [...jobs.keys()]).select('machine_id', 'kind', 'service', 'command', 'result').get()) {
            jobs.get(job.machine_id)?.push(job);
        }
        for (const machine of missing) liveCache.set(machine, Promise.resolve(liveOf(jobs.get(machine.id)!)));
    },

    /** The live commit (12 digits) of each app on the machine, by its deploys and rollbacks. */
    live(machine: Machine): Promise<Record<string, string>> {
        let live = liveCache.get(machine);
        if (live === undefined) {
            live = (async () => liveOf(await releases().where('machine_id', machine.id).select('kind', 'service', 'command', 'result').get()))();
            liveCache.set(machine, live);
        }
        return live;
    },

    async retired(machine: Machine, service: Service): Promise<boolean> {
        const release = AppReleases.parse(nameOf(service));
        if (release === null) return false;
        const live = (await AppReleases.live(machine))[release.app] ?? null;

        return live !== null && live !== release.commit;
    },

    /** The machine's services as its pages list them: no retired releases, a scaled app's copies once. */
    async visible(machine: Machine, services: unknown[] | null = null, live?: Record<string, string>): Promise<Service[]> {
        const visible: Service[] = [];
        for (const listed of services ?? listOf(machine.inventory?.services ?? [])) {
            // A scaled app's copies are the app: it's listed once.
            if (!isRecord(listed) || Array.isArray(listed)) continue;
            const release = AppReleases.parse(nameOf(listed));
            if (release && release.copy > 1) continue;
            const service: Service = { ...listed };
            if (release) {
                const current = (live ?? await AppReleases.live(machine))[release.app];
                if (current !== undefined && current !== release.commit) continue;
                if (current !== undefined) service.app = release.app;
            }
            service.ports = isRecord(service.ports) ? listOf(service.ports) : [];
            service.label = ServiceLabels.for(machine, service);
            service.found = ContainerNames.found(service);
            service.icon = ServiceLabels.iconUrl(machine, service);
            service.hidden = ServiceLabels.isHidden(machine, service);
            visible.push(service);
        }

        return visible;
    },

    async find(machine: Machine, app: string): Promise<Service | null> {
        const live = (await AppReleases.live(machine))[app] ?? null;
        let fallback: Service | null = null;
        for (const service of listOf(machine.inventory?.services ?? [])) {
            const release = isRecord(service) ? AppReleases.parse(nameOf(service)) : null;
            if (release === null || release.app !== app || release.copy > 1) continue;
            if (release.commit === live) return service as Service;
            fallback ??= service as Service;
        }

        return fallback;
    },

    /** Tests: forget what was read (PHP's WeakMap goes with the models). */
    flush(): void {
        liveCache = new WeakMap();
    },
};
