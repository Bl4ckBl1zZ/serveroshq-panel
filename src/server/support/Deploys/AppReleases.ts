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

type Pair = { id: number; app: string };
type Ranked = { id: string; machine_id: number; kind: string; service: string; command: string | null; result: string | null; pos: number };

/** A service name compared by its bytes, as the keys of live() are. */
const serviceKey = () => (['mysql', 'mariadb'].includes(driver()) ? sql`binary service` : sql`service`);

/**
 * The deploy last found live for each app (`machine|app`), and its commit. A finished deploy's
 * commit never changes, and its command is a few KB to fetch and decrypt on every page view.
 */
const known = new Map<string, { id: string; commit: string }>();
const KNOWN_KEPT = 5000;

/** The columns commitOf() reads, without the command of a deploy whose commit is known. */
function commandColumns(read: Map<string, string>) {
    const command = read.size === 0 ? sql`j.command` : sql`case when j.id in (${sql.join([...read.keys()])}) then null else j.command end`;
    return sql`j.id, j.machine_id, j.kind, j.service, ${command} as command, j.result, ranked.pos`;
}

/** Fills `live` from rows ordered newest first (`read`: the commits known when they were asked for); returns the pairs without a commit that may have deploys past `end`. */
function settle(live: Map<number, Record<string, string>>, rows: Ranked[], read: Map<string, string>, end: number): Pair[] {
    const open: Pair[] = [];
    for (const row of rows) {
        const id = Number(row.machine_id);
        const found = live.get(id)!;
        if (Object.hasOwn(found, row.service)) continue;
        const key = `${id}|${row.service}`;
        const commit = read.get(row.id) ?? commitOf(DaemonJob.hydrate([row])[0]);
        if (commit !== null) {
            found[row.service] = commit;
            if (known.size >= KNOWN_KEPT && !known.has(key)) known.clear();
            known.set(key, { id: row.id, commit });
        } else if (Number(row.pos) === end) open.push({ id, app: row.service });
    }
    return open;
}

/** Fills `live` with the commit of each pair's newest deploy or rollback that has one, looking past the first `offset`. */
async function findNewest(live: Map<number, Record<string, string>>, pending: Pair[], offset = 0): Promise<void> {
    // Deployment commands are encrypted. Validate in the panel, widening the
    // window only for unresolved pairs. Bound both parameters and rows per read.
    const key = serviceKey();
    let width = offset === 0 ? 1 : 32;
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
            const read = new Map<string, string>();
            for (const { id, app } of batch) {
                const last = known.get(`${id}|${app}`);
                if (last !== undefined) read.set(last.id, last.commit);
            }
            const { rows } = await sql<Ranked>`
                select ${commandColumns(read)}
                from daemon_jobs j join (
                    select id, row_number() over (partition by machine_id, ${key} order by created_at desc, id desc) as pos
                    from daemon_jobs where ${match} and kind in ('deploy', 'rollback') and state = 'succeeded'
                ) as ranked on ranked.id = j.id
                where ranked.pos > ${offset} and ranked.pos <= ${end} order by ranked.pos`.execute(db());
            next.push(...settle(live, rows, read, end));
        }
        offset = end;
        width = Math.min(2000, width * 32);
        pending = next;
    }
}

/**
 * The commit each app's newest deploy or rollback left live, per machine, in the order the apps
 * were first deployed. Reads the newest deploy of each app, never the whole history.
 */
async function liveOf(ids: number[]): Promise<Map<number, Record<string, string>>> {
    const mine = new Set(ids);
    const read = new Map([...known].filter(([key]) => mine.has(Number(key.slice(0, key.indexOf('|'))))).map(([, { id, commit }]) => [id, commit]));
    const { rows } = await sql<Ranked>`
        select ${commandColumns(read)}
        from daemon_jobs j join (
            select id, row_number() over (partition by machine_id, ${serviceKey()} order by created_at desc, id desc) as pos,
                min(created_at) over (partition by machine_id, ${serviceKey()}) as first_at
            from daemon_jobs where machine_id in (${sql.join(ids)}) and kind in ('deploy', 'rollback') and state = 'succeeded' and service is not null
        ) as ranked on ranked.id = j.id
        where ranked.pos = 1 order by ranked.first_at, j.service`.execute(db());
    const found = new Map(ids.map((id) => [id, Object.create(null) as Record<string, string>]));
    const open = settle(found, rows, read, 1);
    if (open.length === 0) return found;

    // An app whose newest deploy has no commit: look further back, and keep the apps' order.
    await findNewest(found, open, 1);
    const live = new Map(ids.map((id) => [id, Object.create(null) as Record<string, string>]));
    for (const row of rows) {
        const id = Number(row.machine_id);
        if (Object.hasOwn(found.get(id)!, row.service)) live.get(id)![row.service] = found.get(id)![row.service];
    }
    return live;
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

    async routeKey(machine: Machine, service: Service): Promise<string> {
        const release = AppReleases.parse(nameOf(service));
        return release !== null && Object.hasOwn(await AppReleases.live(machine), release.app) ? `app:${release.app}` : String(service.key ?? '');
    },

    /** Resolve only the releases the list can display. Never cache this partial map on a machine. */
    async forList(inventories: Map<number, Machine['inventory']>): Promise<Map<number, Record<string, string>>> {
        const live = new Map<number, Record<string, string>>();
        const pending: Pair[] = [];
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

        await findNewest(live, pending);
        return live;
    },

    /** Read live() for several machines in one query. */
    async preload(machines: Machine[]): Promise<void> {
        const missing = machines.filter((machine) => !liveCache.has(machine));
        if (missing.length === 0) return;
        const live = await liveOf([...new Set(missing.map((machine) => machine.id))]);
        for (const machine of missing) liveCache.set(machine, Promise.resolve(live.get(machine.id)!));
    },

    /** The live commit (12 digits) of each app on the machine, by its deploys and rollbacks. */
    live(machine: Machine): Promise<Record<string, string>> {
        let live = liveCache.get(machine);
        if (live === undefined) {
            live = liveOf([machine.id]).then((found) => found.get(machine.id)!);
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
        known.clear();
    },
};
