/**
 * App\Models\Machine (app/Models/Machine.php), table `machines`.
 *
 * Hooks, in PHP's order (trait boot first, then booted()):
 *   - deleted (HasTags): its tag links go with it (the link table has no foreign key).
 *   - deleted: its services leave the workspace's service groups (ServiceGroup.forget()).
 *   - creating: refuses a machine over the workspace's allowance (MachineLimitReached),
 *     unless a package hosts it (`hosted_by`).
 *   - deleting: AppLoadBalancing::machineDeleting(), ElasticNodes::machineDeleting(), then
 *     AppNodes::machineLeaving() (hooks/Machine.ts), ported like PHP's.
 */
import { Carbon } from '@/server/laravel/carbon';
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { Model } from '@/server/orm/Model';
import { enumCast } from '@/server/orm/casts';
import type { BelongsTo, HasMany, HasOne, MorphToMany } from '@/server/orm/relations';
import type { MachineRestarts } from '@/server/support/Machines/StaleServices';
import { MachineEnvironment } from '@/server/enums/MachineEnvironment';
import { Backup } from './Backup';
import { BackupDestination } from './BackupDestination';
import { ContainerImage } from './ContainerImage';
import { ImageVulnerability } from './ImageVulnerability';
import { IntegrationServer } from './IntegrationServer';
import { MachinePackageUpdate } from './MachinePackageUpdate';
import { MachinePolicy } from './MachinePolicy';
import { MachineReadme } from './MachineReadme';
import { MachineVulnerability } from './MachineVulnerability';
import { ServiceGroup } from './ServiceGroup';
import { StatusPage } from './StatusPage';
import { Tag } from './Tag';
import { Workspace } from './Workspace';
import { MachineLimitReached } from './exceptions';
import { machineDeleting } from './hooks/Machine';
import { publicStorageUrl } from './seams';
import { MachineDisks, type Disk } from '@/server/support/Machines/MachineDisks';
import { MachineName } from '@/server/support/Machines/MachineName';

/** One group of processes outside the services: a command and the user running it, or the kernel's threads. */
export type OtherProcessGroup = { name: string; user: string; kernel: boolean; cpu: number; memUsed: number; processes: number };

/** What runs outside a machine's services, all of it, and the groups using the most. */
export type OtherProcesses = { cpu: number; memUsed: number; processes: number; at: number; top: OtherProcessGroup[] };

export interface MachineAttributes {
    id: number;
    workspace_id: number;
    name: string;
    ip_address: string;
    provider: string;
    environment: MachineEnvironment;
    services_count: number;
    memory_used_mb: number | null;
    cpu_percent: number | null;
    last_backup_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    uid: string | null;
    certificate_serial: string | null;
    daemon_version: string | null;
    /** its daemon said in its last hello that deploys can carry `secrets` (OpenBao one-time tokens) */
    deploy_secrets: boolean;
    /** its daemon said in its last hello that it checks a token's `path` with OpenBao before unwrapping it */
    deploy_secrets_path: boolean;
    last_seen_at: Carbon | null;
    disconnected_at: Carbon | null;
    facts: Record<string, unknown> | null;
    inventory: Record<string, unknown> | null;
    inventory_scanned_at: Carbon | null;
    service_stats: Record<string, Record<string, number | null>> | null;
    /** what runs outside its services, from daemons that report it */
    other_processes: OtherProcesses | null;
    backup_destination_id: number | null;
    /** off, daily or weekly */
    backup_schedule: string;
    /** how many backups of each service it keeps to restore from */
    backup_keep: number;
    /** per service, the oldest backup id still on it when backup_keep last went up */
    backup_kept_from: Record<string, number> | null;
    disks: { mount: string; used: number; total: number }[] | null;
    disk_percent: number | null;
    alert_state: Record<string, number> | null;
    maintenance_until: Carbon | null;
    maintenance_reason: string | null;
    maintenance_public: boolean;
    /** names given to services in the panel */
    service_labels: Record<string, string> | null;
    /** an uploaded icon, on the public disk */
    icon_path: string | null;
    /** uploaded service icons, by ServiceLabels::identity() */
    service_icons: Record<string, string> | null;
    /** per deployed app, by its name */
    app_settings: Record<string, Record<string, unknown>> | null;
    /** services hidden from the panel's lists, by ServiceLabels::identity() */
    hidden_services: string[] | null;
    /** a rescan to send when the machine next reports in */
    rescan_wanted_at: Carbon | null;
    /** when the daemon last said hello (connected) */
    connected_at: Carbon | null;
    /** services whose log lines aren't kept, by ServiceLabels::identity() */
    log_muted_services: string[] | null;
    /** off, partial or hash: IPs masked in log lines on the machine */
    log_ip_masking: string | null;
    /** services and line patterns whose logs never leave the machine */
    log_skip: { services: string[]; patterns: { service: string | null; pattern: string }[] } | null;
    /** the policy it picked itself; null follows the first policy whose rules match it, else the workspace's default */
    machine_policy_id: number | null;
    /** its policy couldn't reach the daemon yet: sent when it next says hello */
    policy_pending: boolean;
    /** set by hand: detection leaves it alone */
    provider_manual: boolean;
    region: string | null;
    /** set by hand: detection leaves it alone */
    region_manual: boolean;
    tier: string | null;
    /** when its OS updates were last checked (PackageUpdates) */
    updates_checked_at: Carbon | null;
    /** OS updates waiting at that check */
    updates_count: number;
    /** of those, security updates */
    security_updates_count: number;
    /** an installed update waits for a restart, as the machine itself says (yes for a new libc too) */
    reboot_required: boolean;
    /** what still runs files an update replaced, from daemons that report it */
    restarts: MachineRestarts | null;
    /** packages held at their version */
    held_packages: string[] | null;
    /** services an automatic install mustn't restart */
    protected_services: string[] | null;
    os_release: { id: string | null; version_id: string | null; pretty_name: string | null } | null;
    /** false when the list came from an older daemon's capped lines */
    updates_complete: boolean;
    /** the Cloudflare Tunnel the machine's apps are served through, once the daemon has it running */
    tunnel: { provider: string; tunnel_id: string | null; state: string; plain_http: boolean; since: string } | null;
    /** the package that runs it for the workspace (ServerOS's agent machines); it doesn't use the machine allowance */
    hosted_by: string | null;
    /** when its waiting updates were last matched against known vulnerabilities */
    vulns_scanned_at: Carbon | null;
    /** caddy, nginx, apache, traefik or none: what serves its app domains */
    proxy: string | null;
    /** whether its daemon counts visits from the proxy's access logs (TrafficSwitch) */
    traffic: { enabled?: boolean; previous?: boolean; job?: string; sites?: number | null; existing?: number | null } | null;
    /** the sites its own nginx and Apache configs serve, as the daemon last reported them (ExistingSites) */
    traffic_sites: { at?: number; sites?: Record<string, unknown>[] } | null;
    /** load average over 1, 5 and 15 minutes, as last reported */
    load_1: number | null;
    load_5: number | null;
    load_15: number | null;
    processes: number | null;
    /** bytes received per second over the last reported minute */
    net_rx_rate: number | null;
    /** bytes sent per second over the last reported minute */
    net_tx_rate: number | null;
    /** the interface counters as last read (they restart at boot) */
    net_rx_bytes: number | null;
    net_tx_bytes: number | null;
    /** when its newest machine reading was taken, unix seconds */
    telemetry_ts: number | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface Machine extends MachineAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Machine extends Model {
    static override table = 'machines';
    static override phpClass = 'App\\Models\\Machine';
    static override fillable = ['name', 'ip_address', 'provider', 'environment', 'services_count', 'memory_used_mb', 'cpu_percent', 'last_backup_at'];
    /** The name is one line of text, however it arrives: typed, from a connection, or a hostname the machine reports. */
    static override mutators = {
        name: (_machine: Machine, value: unknown): string => MachineName.clean(value),
    };
    static override casts = {
        environment: enumCast(MachineEnvironment),
        last_backup_at: 'datetime',
        backup_keep: 'integer',
        backup_kept_from: 'array',
        last_seen_at: 'datetime',
        connected_at: 'datetime',
        disconnected_at: 'datetime',
        inventory_scanned_at: 'datetime',
        facts: 'array',
        deploy_secrets: 'boolean',
        deploy_secrets_path: 'boolean',
        inventory: 'array',
        service_labels: 'array',
        app_settings: 'array',
        rescan_wanted_at: 'datetime',
        service_icons: 'array',
        hidden_services: 'array',
        log_muted_services: 'array',
        log_skip: 'array',
        tunnel: 'array',
        traffic: 'array',
        traffic_sites: 'array',
        service_stats: 'array',
        other_processes: 'array',
        disks: 'array',
        load_1: 'float',
        load_5: 'float',
        load_15: 'float',
        processes: 'integer',
        net_rx_rate: 'integer',
        net_tx_rate: 'integer',
        net_rx_bytes: 'integer',
        net_tx_bytes: 'integer',
        telemetry_ts: 'integer',
        alert_state: 'array',
        maintenance_until: 'datetime',
        maintenance_public: 'boolean',
        policy_pending: 'boolean',
        provider_manual: 'boolean',
        region_manual: 'boolean',
        updates_checked_at: 'datetime',
        reboot_required: 'boolean',
        restarts: 'array',
        held_packages: 'array',
        protected_services: 'array',
        os_release: 'array',
        updates_complete: 'boolean',
        vulns_scanned_at: 'datetime',
    } as const;

    /** The reverse proxies a deploy can pick, by name, with how people write them. */
    static readonly PROXIES = { caddy: 'Caddy', nginx: 'nginx', apache: 'Apache', traefik: 'Traefik', none: 'None' } as const;

    /** How long a reading of what runs outside the services is shown for. */
    static readonly OTHER_PROCESSES_FRESH_SECS = 120;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    policy(): BelongsTo<MachinePolicy> {
        return this.belongsTo(MachinePolicy, 'machine_policy_id', 'id');
    }

    packageUpdates(): HasMany<MachinePackageUpdate> {
        return this.hasMany(MachinePackageUpdate, 'machine_id', 'id');
    }

    vulnerabilities(): HasMany<MachineVulnerability> {
        return this.hasMany(MachineVulnerability, 'machine_id', 'id');
    }

    containerImages(): HasMany<ContainerImage> {
        return this.hasMany(ContainerImage, 'machine_id', 'id');
    }

    imageVulnerabilities(): HasMany<ImageVulnerability> {
        return this.hasMany(ImageVulnerability, 'machine_id', 'id');
    }

    /**
     * The workspace's service groups. They aren't tied to a machine: servicesOn(this.id) is what
     * one holds here, and ServiceGroup.onMachine() picks the ones this machine's page shows.
     */
    serviceGroups(): HasMany<ServiceGroup> {
        return this.hasMany(ServiceGroup, 'workspace_id', 'workspace_id');
    }

    statusPage(): HasOne<StatusPage> {
        return this.hasOne(StatusPage, 'machine_id', 'id');
    }

    readme(): HasOne<MachineReadme> {
        return this.hasOne(MachineReadme, 'machine_id', 'id');
    }

    backupDestination(): BelongsTo<BackupDestination> {
        return this.belongsTo(BackupDestination, 'backup_destination_id', 'id');
    }

    cloudServer(): HasOne<IntegrationServer> {
        return this.hasOne(IntegrationServer, 'machine_id', 'id');
    }

    backups(): HasMany<Backup> {
        return this.hasMany(Backup, 'machine_id', 'id');
    }

    tags(): MorphToMany<Tag> {
        return this.morphToMany(Tag, 'taggable', 'taggables', 'taggable_id', 'tag_id').orderBy('tags.key');
    }

    protected static override booted(): void {
        // HasTags::bootHasTags
        this.deleted(async (machine: Machine) => {
            await machine.tags().detach();
        });
        // Its services leave the workspace's service groups.
        this.deleted(async (machine: Machine) => {
            await ServiceGroup.forget(machine.workspace_id, (member) => ServiceGroup.machineOf(member) === machine.id);
        });
        this.creating(async (machine: Machine) => {
            if (machine.hosted_by == null) {
                const workspace = await machine.related<Workspace | null>('workspace');
                if (workspace && !(await workspace.canAddMachine())) throw MachineLimitReached.for(workspace);
            }
        });
        // App copies on it, or of its apps on other machines, go with it.
        this.deleting((machine: Machine) => machineDeleting(machine));
    }

    // ------------------------------------------------------------ HasTags

    /** HasTags::tagIds(): the ids of its tags (loads them once). */
    async tagIds(): Promise<number[]> {
        return (await this.related<Tag[]>('tags')).map((tag) => tag.id);
    }

    /** HasTags::hasTag(). */
    async hasTag(id: number): Promise<boolean> {
        return (await this.related<Tag[]>('tags')).some((tag) => tag.id === id);
    }

    // ------------------------------------------------------------ state

    inMaintenance(): boolean {
        return this.maintenance_until != null && this.maintenance_until.isFuture();
    }

    /**
     * A reboot is what applies the waiting updates: a newer kernel or
     * microcode. With a daemon that reports which services still run old
     * files, restarting those covers the rest; an older one only says yes or no.
     */
    needsReboot(): boolean {
        return this.restarts != null ? this.restarts.reboot.length > 0 : Boolean(this.reboot_required);
    }

    isOnline(): boolean {
        return this.uid != null && this.disconnected_at == null && this.last_seen_at != null && this.last_seen_at.gte(now().subSeconds(60));
    }

    isReporting(): boolean {
        return this.uid == null || this.isOnline();
    }

    readingAt(): Carbon | null {
        return this.telemetry_ts == null ? (this.last_seen_at ?? null) : Carbon.createFromTimestamp(this.telemetry_ts);
    }

    serviceStatsNow(): Record<string, Record<string, number | null>> {
        const stats = this.service_stats ?? {};
        if (this.isReporting()) return stats;
        const out: Record<string, Record<string, number | null>> = {};
        for (const [key, stat] of Object.entries(stats)) out[key] = { ...stat, cpu: null, memUsed: null, pids: null, netRx: null, netTx: null };
        return out;
    }

    /**
     * What is using the machine outside its services, while that is still
     * fresh: nothing once it stops reporting or the daemon stops sending it.
     */
    otherProcessesNow(): OtherProcesses | null {
        const other = this.other_processes;
        if (other == null || !this.isReporting() || other.at < now().getTimestamp() - Machine.OTHER_PROCESSES_FRESH_SECS) {
            return null;
        }

        return other;
    }

    iconUrl(): string | null {
        return this.icon_path == null ? null : publicStorageUrl(this.icon_path);
    }

    /** Machine::volumes(): its filesystems as the panel shows them (MachineDisks::clean). */
    volumes(): Disk[] {
        return MachineDisks.clean(this.disks ?? [], this.facts);
    }

    /** Machine::fullestDisk(): the fullest filesystem's percent, or the daemon's own figure without disks. */
    fullestDisk(): number | null {
        return Object.keys(this.disks ?? {}).length === 0 ?(this.disk_percent ?? null) : MachineDisks.fullest(this.volumes());
    }

    snapshotsBeforeDeploy(app: string): boolean {
        const value = this.app_settings?.[app]?.snapshot_before;
        return phpBool(value ?? true);
    }

    backupableServices(): Record<string, unknown>[] {
        const services = this.inventory?.services;
        const list = Array.isArray(services) ? services : services && typeof services === 'object' ? Object.values(services) : [];
        return list.filter((service): service is Record<string, unknown> => {
            if (!service || typeof service !== 'object' || Array.isArray(service)) return false;
            const s = service as Record<string, unknown>;
            if (s.key === undefined || s.key === null) return false;
            const details = (s.details ?? {}) as Record<string, unknown>;
            return details.managed === 'true' && (details.backup ?? null) !== 'none';
        });
    }

    localAddress(port: number): string | null {
        if (!['127.0.0.1', '::1'].includes(this.ip_address)) return null;
        let proxyPort: unknown = config('daemon.local_node_port', null);
        for (const pair of String(config('daemon.local_node_ports', '') ?? '').split(',').filter((p) => p !== '' && p !== '0')) {
            const trimmed = pair.trim();
            const at = trimmed.indexOf('=');
            const [host, nodePort] = at === -1 ? [trimmed, null] : [trimmed.slice(0, at), trimmed.slice(at + 1)];
            if (nodePort !== null && host === (this.facts?.hostname ?? null)) proxyPort = nodePort;
        }
        if (proxyPort === null || proxyPort === undefined || String(proxyPort).trim() === '') return null;
        return `http://${port}.localhost:${String(proxyPort)}`;
    }

    hasDocker(): boolean | null {
        if ((this.facts?.docker_version ?? null) !== null) return true;
        if (this.inventory == null) return null;
        const services = this.inventory.services;
        const list = Array.isArray(services) ? services : services && typeof services === 'object' ? Object.values(services) : [];
        for (const service of list) {
            const key = String((service as Record<string, unknown> | null)?.key ?? '');
            if (key.startsWith('docker:') || key === 'systemd:docker.service') return true;
        }
        return false;
    }
}

/** PHP (bool) cast. */
function phpBool(value: unknown): boolean {
    if (Array.isArray(value)) return value.length > 0;
    if (value && typeof value === 'object') return true;
    return !(value === false || value === null || value === undefined || value === 0 || value === 0.0 || value === '' || value === '0');
}
