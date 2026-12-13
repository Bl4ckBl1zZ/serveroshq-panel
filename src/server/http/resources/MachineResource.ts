/**
 * App\Http\Resources\MachineResource (app/Http/Resources/MachineResource.php): a machine
 * as the machines list and the machine page get it.
 *
 *   await new MachineResource(machine).resolve()               // (new MachineResource($m))->resolve()
 *   await MachineResource.collection(machines).resolve()       // MachineResource::collection($ms)->resolve()
 *   MachineResource.listInventory(row.inventory)               // what the list keeps of a scan
 *
 * Every nullable attribute is sent as null (an undefined value would vanish from the JSON).
 */
import { sql } from 'kysely';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { MachineDisks } from '@/server/support/Machines/MachineDisks';
import { SecurityScan } from '@/server/support/SecurityScan';
import { Tags } from '@/server/support/Tags/Tags';

export type MachineProps = Record<string, unknown>;

const LIST_INVENTORY = ['scanned_at', 'complete', 'listeners', 'unknown', 'warnings'];
const LIST_SERVICE_FIELDS = ['key', 'name', 'app', 'label', 'found', 'icon', 'hidden', 'logsMuted', 'kind', 'manager', 'status', 'ports', 'confidence'];

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
}

/** array_intersect_key($array, array_flip($keys)): in the array's own order. */
function only(array: Record<string, unknown>, keys: string[]): Record<string, unknown> {
    return Object.fromEntries(Object.entries(array).filter(([key]) => keys.includes(key)));
}

/** number_format($n, 1) for n >= 0: half up, thousands with commas. */
function numberFormat1(n: number): string {
    const [whole, fraction] = (Math.round(n * 10) / 10).toFixed(1).split('.');
    return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction}`;
}

export class MachineResource {
    constructor(
        readonly resource: Machine,
        private readonly list?: { scan: DaemonJob | null; inventory: Machine['inventory']; live?: Record<string, string> },
    ) {}

    static collection(machines: Machine[]): { resolve(): Promise<MachineProps[]> } {
        return {
            async resolve() {
                const inventories = new Map(machines.map((m) => [m.id, m.inventory]));
                const ids = machines.filter((m) => m.uid != null && m.last_seen_at != null && inventories.get(m.id) != null).map((m) => m.id);
                const scans = ids.length ? await DaemonJob.query()
                    .whereRaw(sql`id in (
                        select id from (
                            select id, row_number() over (partition by machine_id order by created_at, id) as position_in_machine
                            from daemon_jobs where machine_id in (${sql.join(ids)}) and kind = 'package_updates'
                        ) as scans where position_in_machine = 1
                    )`)
                    .select('machine_id', 'id', 'kind', 'state', 'updated_at', 'held', 'finished_at', 'result', 'error', 'command')
                    .get() : [];
                const first = new Map(scans.map((scan) => [scan.machine_id, scan]));
                const live = await AppReleases.forList(inventories);
                return Promise.all(machines.map((machine) => new MachineResource(machine, {
                    scan: first.get(machine.id) ?? null,
                    inventory: inventories.get(machine.id) ?? null,
                    live: live.get(machine.id),
                }).resolve()));
            },
        };
    }

    resolve(): Promise<MachineProps> {
        return this.toArray();
    }

    async toArray(): Promise<MachineProps> {
        const machine = this.resource;
        const isNow = machine.isReporting();
        await machine.loadMissing('tags');
        const facts = machine.facts ?? null;
        const inventory = this.list ? this.list.inventory : machine.inventory;

        return {
            id: machine.id,
            name: machine.name,
            ip: machine.ip_address,
            environment: machine.environment,
            provider: machine.provider,
            providerManual: Boolean(machine.provider_manual),
            region: machine.region ?? null,
            regionManual: Boolean(machine.region_manual),
            tier: machine.tier ?? null,
            tags: await Tags.of(machine),
            services: machine.services_count,
            memory: !isNow || machine.memory_used_mb == null ? '–' : `${numberFormat1(machine.memory_used_mb / 1024)} GiB`,
            memoryMb: isNow ? (machine.memory_used_mb ?? null) : null,
            cpu: isNow ? (machine.cpu_percent ?? null) : null,
            lastBackup: machine.last_backup_at?.diffForHumans({ short: true }) ?? __('Never'),
            lastBackupAt: machine.last_backup_at?.toIso8601String() ?? null,
            uid: machine.uid ?? null,
            iconUrl: machine.iconUrl(),
            connection: MachineResource.connection(machine),
            daemonVersion: machine.daemon_version ?? null,
            lastSeen: machine.last_seen_at?.diffForHumans({ short: true }) ?? null,
            inventory: inventory == null ? null : {
                ...inventory,
                services: await AppReleases.visible(machine, isRecord(inventory.services) ? Object.values(inventory.services) : [], this.list?.live),
            },
            facts: isRecord(facts) && isRecord(facts.disks) ? { ...facts, disks: MachineDisks.facts(facts) } : facts,
            disks: machine.volumes(),
            diskPercent: machine.fullestDisk(),
            maintenance: machine.inMaintenance()
                ? { until: machine.maintenance_until!.toIso8601String(), reason: machine.maintenance_reason ?? null, public: machine.maintenance_public }
                : null,
            ...(await this.setup(inventory)),
        };
    }

    /**
     * The machines list shows a scan's services, listening ports and warnings. The rest of
     * it (scheduled tasks, firewall rules, certificates, each service's paths and details)
     * is for the machine's own page.
     */
    static listInventory(inventory: Record<string, unknown> | null): Record<string, unknown> | null {
        if (inventory === null) return null;
        const services = isRecord(inventory.services) ? Object.values(inventory.services) : [];

        return {
            ...only(inventory, LIST_INVENTORY),
            services: services.map((service) => (isRecord(service) && !Array.isArray(service) ? only(service, LIST_SERVICE_FIELDS) : service)),
        };
    }

    static connection(machine: Machine): string {
        if (machine.uid == null) return 'demo';
        if (machine.last_seen_at == null) return 'connecting';
        if (machine.disconnected_at != null || machine.last_seen_at.lt(now().subSeconds(60))) return 'offline';
        return machine.last_seen_at.lt(now().subSeconds(30)) ? 'degraded' : 'online';
    }

    private async setup(inventory: Machine['inventory']): Promise<{ setup: string | null; setupFindings: number | null }> {
        const machine = this.resource;
        if (machine.uid == null) return { setup: null, setupFindings: null };
        if (machine.last_seen_at == null) return { setup: 'connecting', setupFindings: null };
        if (inventory == null) return { setup: 'discovering', setupFindings: null };

        const scan = this.list ? this.list.scan : await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'package_updates')
            .oldest()
            .orderBy('id')
            .select('id', 'kind', 'state', 'updated_at', 'held', 'finished_at', 'result', 'error', 'command')
            .first();

        if (scan?.isActive() && !scan.isStale()) return { setup: 'securing', setupFindings: null };

        const recent = scan !== null && (scan.updated_at?.gt(now().subMinutes(15)) ?? false);
        let findings: number | null = null;
        if (recent) {
            const report = await new SecurityScan().report(machine, scan);
            findings = report.checks.filter((check) => ['warn', 'issue'].includes(check.state)).length;
        }

        return { setup: null, setupFindings: findings };
    }
}
