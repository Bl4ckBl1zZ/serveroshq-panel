/**
 * App\Support\Deploys\AppReleases (app/Support/Deploys/AppReleases.php): which of a
 * machine's containers are releases of its apps, and which release is live.
 */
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

    /** The live commit (12 digits) of each app on the machine, by its deploys and rollbacks. */
    live(machine: Machine): Promise<Record<string, string>> {
        let live = liveCache.get(machine);
        if (live === undefined) {
            live = (async () => {
                const jobs = await DaemonJob.query()
                    .where('machine_id', machine.id)
                    .whereIn('kind', ['deploy', 'rollback'])
                    .where('state', 'succeeded')
                    .orderBy('created_at')
                    .select('kind', 'service', 'command', 'result')
                    .get();
                const out = Object.create(null) as Record<string, string>;
                for (const job of jobs) {
                    const result = isRecord(job.result) ? job.result : {};
                    const spec = isRecord(job.command) ? job.command.job : undefined;
                    if (typeof job.service !== 'string') continue;
                    if (job.kind === 'rollback' ? typeof result.commit !== 'string' : !AppDeploys.isApp(spec)) continue;
                    const commit = job.kind === 'rollback' ? result.commit : isRecord(spec) ? (spec.commit ?? '') : '';
                    out[job.service] = strval(commit).slice(0, 12);
                }
                return out;
            })();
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
    async visible(machine: Machine, services: unknown[] | null = null): Promise<Service[]> {
        const visible: Service[] = [];
        for (const listed of services ?? listOf(machine.inventory?.services ?? [])) {
            // A scaled app's copies are the app: it's listed once.
            if (!isRecord(listed) || Array.isArray(listed) || (await AppReleases.retired(machine, listed)) || AppReleases.isCopy(listed)) continue;
            const service: Service = { ...listed };
            const release = AppReleases.parse(nameOf(service));
            if (release !== null && Object.hasOwn(await AppReleases.live(machine), release.app)) {
                service.app = release.app;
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
