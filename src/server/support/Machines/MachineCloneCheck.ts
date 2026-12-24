/**
 * App\Support\Machines\MachineCloneCheck (app/Support/Machines/MachineCloneCheck.php).
 *
 * Whether a whole machine can be copied onto another, checked before
 * anything is touched: the same OS release and architecture, a fresh
 * destination with room for everything, daemons that know the clone jobs,
 * and neither machine in another move. When it can't, the reasons say why
 * a move would take only the apps. Read-only; it sends nothing.
 */
import { __ as say } from '@/server/laravel/translator';
import { blank, filterIp, isArray, isNumeric, values } from '@/server/laravel/validation/support';
import { DaemonJob } from '@/server/models/DaemonJob';
import { IntegrationDnsRecord } from '@/server/models/IntegrationDnsRecord';
import type { Machine } from '@/server/models/Machine';
import type { CloneDomains } from '@/server/models/MachineMove';
import { ProjectNode } from '@/server/models/ProjectNode';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import { CloudflareDns } from '@/server/support/Integrations/Cloudflare/CloudflareDns';
import { CloudflareTunnel } from './CloudflareTunnel';
import { detailsOf, MachineFile, servicesOn } from './MachineFile';
import { MachineMoves } from './MachineMoves';

/** Where the destination's receiver keeps the copy until it's put in place. */
const STAGING = '/var/lib/serveros/clone';

const unique = (list: string[]): string[] => [...new Set(list)];
const firstFive = (names: string[]): string => names.slice(0, 5).join(', ') + (names.length > 5 ? ', …' : '');

export type CloneCheck = { ready: boolean; blocking: string[]; warnings: string[] };

export class MachineCloneCheck {
    static readonly phpClass = 'App\\Support\\Machines\\MachineCloneCheck';

    /** The destination needs this much more room than the source uses. */
    static readonly HEADROOM = 1.1;

    constructor(private readonly queue: DaemonJobQueue = DaemonJobQueue.make()) {}

    async run(from: Machine, to: Machine): Promise<CloneCheck> {
        const blocking: string[] = [];
        for (const machine of [from, to]) {
            const reason = await this.queue.unavailableReason(machine);
            if (reason !== null) blocking.push(say(reason[0], reason[1]));
            if (!DaemonJobQueue.canCloneMachine(machine)) {
                blocking.push(say(':machine’s daemon is too old to copy a whole machine. It updates itself, or run “sudo serverosd update” on it.', { machine: machine.name }));
            }
        }

        const [os, other] = [MachineCloneCheck.os(from), MachineCloneCheck.os(to)];
        if (os === null || other === null) {
            blocking.push(say('ServerOS doesn’t know which OS :machine runs yet. Check again once it has reported in.', { machine: (os === null ? from : to).name }));
        } else if (os.some((part, i) => part !== other[i])) {
            blocking.push(
                say(':from runs :os and :to runs :other. A whole machine moves only to one with the same OS release and architecture.', {
                    from: from.name,
                    os: os.join(' '),
                    to: to.name,
                    other: other.join(' '),
                }),
            );
        }

        const found = await MachineCloneCheck.setUp(to);
        if (found !== null) blocking.push(found);

        const [used, free] = [MachineCloneCheck.used(from), MachineCloneCheck.free(to)];
        if (used === null || free === null) {
            blocking.push(say('ServerOS doesn’t know how much disk :machine has yet. Check again once it has reported in.', { machine: (used === null ? from : to).name }));
        } else if (free < Math.ceil(used * MachineCloneCheck.HEADROOM)) {
            blocking.push(
                say(':to has :free free, and everything on :from takes :used. Pick a machine with more disk.', {
                    to: to.name,
                    free: WorkspaceHealth.bytes(free),
                    from: from.name,
                    used: WorkspaceHealth.bytes(used),
                }),
            );
        }

        if (blank(to.ip_address)) {
            blocking.push(say('ServerOS doesn’t know :to’s address, so :from can’t send it data.', { to: to.name, from: from.name }));
        }
        const busy = await MachineMoves.busy(from, to);
        if (busy !== null) blocking.push(busy);

        const warnings = [
            say(':to takes :from’s users, SSH keys and firewall rules, and keeps its own kernel, network settings and hostname.', { to: to.name, from: from.name }),
            say(
                'After the switch-over, :from is the new machine: its apps, monitors, backups and settings stay as they are, with :to’s address. The old machine is kept as “:old”, stopped, for you to remove.',
                { from: from.name, to: to.name, old: MachineCloneCheck.oldName(from) },
            ),
            ...(await MachineCloneCheck.domainWarnings(from, to.ip_address ?? '')),
        ];

        return { ready: blocking.length === 0, blocking: unique(blocking), warnings };
    }

    /** What the source's row is called once it's the old machine: a name, so the same in every language. */
    static oldName(from: Machine): string {
        return `${from.name} (old)`;
    }

    /**
     * The domains the source serves, and how each follows it: through its
     * Cloudflare Tunnel (no change), records ServerOS keeps in a connected
     * Cloudflare account (pointed for the person), or by hand.
     */
    static async domains(from: Machine): Promise<CloneDomains> {
        const names = (await MachineFile.apps(from)).flatMap((app) => app.domains);
        const sites = from.traffic_sites?.sites;
        for (const site of isArray(sites) ? values(sites) : []) {
            const own = (site as Record<string, unknown> | null)?.names;
            names.push(...(isArray(own) ? values(own) : [own]).filter((name): name is string => typeof name === 'string'));
        }
        const served = unique(names.map((name) => name.trim().toLowerCase()).filter(MachineCloneCheck.isHostname));

        const accounts = (await CloudflareDns.make().accounts(from.workspace_id)).map((account) => account.id);
        const cloudflare =
            accounts.length === 0
                ? []
                : unique(
                      (await IntegrationDnsRecord.query().where('machine_id', from.id).whereIn('integration_id', accounts).orderBy('hostname').pluck<string>('hostname')).map((h) =>
                          String(h).toLowerCase(),
                      ),
                  );
        const tunnel = CloudflareTunnel.active(from);

        return {
            tunnel,
            cloudflare: tunnel ? [] : cloudflare,
            manual: tunnel ? [] : served.filter((name) => !cloudflare.includes(name)),
        };
    }

    private static async domainWarnings(from: Machine, address: string): Promise<string[]> {
        const domains = await MachineCloneCheck.domains(from);
        if (domains.tunnel) {
            return [say('Traffic keeps going through :from’s Cloudflare Tunnel, which moves with everything else, so DNS needs no change.', { from: from.name })];
        }
        const warnings: string[] = [];
        if (domains.cloudflare.length > 0) {
            warnings.push(say('ServerOS points :domains at :address in your Cloudflare account once it has switched over.', { domains: firstFive(domains.cloudflare), address }));
        }
        if (domains.manual.length > 0) {
            warnings.push(say('Point :domains at :address once it has switched over.', { domains: firstFive(domains.manual), address }));
        }

        return warnings;
    }

    private static isHostname(this: void, name: string): boolean {
        return name.includes('.') && !filterIp(name) && /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name);
    }

    /**
     * Why the destination isn't fresh: containers, services someone set up
     * (a web server, a database, their own units), or apps ServerOS deployed.
     * The base system's own services (a cloud's guest agent, Docker with
     * nothing in it) don't count.
     */
    private static async setUp(to: Machine): Promise<string | null> {
        if (!isArray(to.inventory?.services)) {
            return say('ServerOS doesn’t know what :to runs yet. Check again once it has reported in.', { to: to.name });
        }
        const names: string[] = [];
        for (const service of servicesOn(to)) {
            const container = service.key.startsWith('docker:');
            // A unit of someone's own counts while it runs: a stopped one-shot
            // the provider's image put there (a network hook) isn't in use.
            const own = detailsOf(service).origin === 'user-created unit' && service.status === 'running';
            if (container || own || (service.kind ?? 'other') !== 'other') names.push(ServiceLabels.display(to, service));
        }
        // The latest scan says what's there now: an app deployed and removed
        // since doesn't count, one deployed after the scan does until the next.
        const scanned = to.inventory_scanned_at;
        // A deploy still on its way would land in the middle of the copy.
        const deploying = await DaemonJob.query().where('machine_id', to.id).where('kind', 'deploy').whereIn('state', ['queued', 'running']).exists();
        const deployed =
            deploying ||
            (await DaemonJob.query()
                .where('machine_id', to.id)
                .where('kind', 'deploy')
                .where('state', 'succeeded')
                .when(scanned, (q) => q.where((w) => w.where('finished_at', '>=', scanned).orWhere((u) => u.whereNull('finished_at').where('updated_at', '>=', scanned))))
                .exists()) || (await ProjectNode.query().where('machine_id', to.id).exists());
        if (names.length === 0 && !deployed) return null;

        return names.length === 0
            ? say('ServerOS has deployed apps on :to. A whole machine moves only to a fresh one, as everything on it is replaced.', { to: to.name })
            : say(':to already runs :list. A whole machine moves only to a fresh one, as everything on it is replaced.', {
                  to: to.name,
                  // Cut to five before counting the names themselves, as the PHP did.
                  list: unique(names).slice(0, 5).join(', ') + (names.length > 5 ? ', …' : ''),
              });
    }

    /** The OS id, its version and the architecture. */
    static os(machine: Machine): [string, string, string] | null {
        const { os: id, os_version: version, arch } = machine.facts ?? {};

        return typeof id === 'string' && id !== '' && typeof version === 'string' && version !== '' && typeof arch === 'string' && arch !== ''
            ? [id.toLowerCase(), version, arch.toLowerCase()]
            : null;
    }

    /**
     * What the copy takes: the used bytes of every real filesystem on the
     * machine, a data disk under /mnt or /media too, as all of them come
     * along. `disks` has one entry per local filesystem and leaves out
     * network, FUSE and pseudo mounts, which the copy leaves out as well;
     * a separate /boot stays behind with the destination's own kernel.
     */
    static used(machine: Machine): number | null {
        const disks = machine.disks ?? [];
        if (disks.length === 0) return null;

        return disks.reduce((sum, disk) => sum + (/^\/boot(\/|$)/.test(disk.mount) ? 0 : disk.used), 0);
    }

    /**
     * The room for the copy on the destination: what's free on the
     * filesystem that holds its staging folder, where everything lands,
     * whichever filesystems it came from. Other disks there don't count.
     */
    static free(machine: Machine): number | null {
        let holding: { mount: string; used: number; total: number } | null = null;
        for (const disk of machine.disks ?? []) {
            const mount = disk.mount.replace(/\/+$/, '');
            if ((mount === '' || `${STAGING}/`.startsWith(`${mount}/`)) && (holding === null || disk.mount.length > holding.mount.length)) holding = disk;
        }

        return holding === null ? null : Math.max(0, holding.total - holding.used);
    }
}

/** `is_numeric($value) ? (int) $value : null`. */
export const numberOrNull = (value: unknown): number | null => (isNumeric(value) ? Math.trunc(Number(value)) : null);
