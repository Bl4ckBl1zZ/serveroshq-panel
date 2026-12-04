/**
 * App\Support\Machines\MachineDisks (app/Support/Machines/MachineDisks.php): a machine's
 * filesystems as the panel shows them.
 *
 * Keyed collections are Maps, not objects: PHP arrays keep insertion order for
 * every key, JS objects move integer-like keys first.
 */
import { intval } from '@/server/laravel/php';
import { isNumeric } from '@/server/laravel/validation/support';

export interface Disk {
    mount: string;
    used: number;
    total: number;
}

export interface DiskFact {
    mount: string;
    device: string;
    fs_type: string;
    total_bytes: number;
}

const MAX = 8;

/** Sizes from 1 EiB up come from FUSE and network mounts that report no real limit (df shows 16E). */
const ABSURD = 2 ** 60;

const REMOTE = ['nfs', 'nfs4', 'cifs', 'smb3', 'smbfs', 'ceph', 'glusterfs'];

const PSEUDO = [
    'proc', 'sysfs', 'devtmpfs', 'devpts', 'tmpfs', 'cgroup', 'cgroup2', 'pstore', 'bpf', 'securityfs',
    'debugfs', 'tracefs', 'configfs', 'fusectl', 'mqueue', 'hugetlbfs', 'autofs', 'overlay', 'squashfs',
    'nsfs', 'binfmt_misc', 'rpc_pipefs', 'efivarfs', 'ramfs', 'fuse.lxcfs', 'fuse.portal', 'fuse.gvfsd-fuse',
];

const FILES = [
    '/etc/resolv.conf', '/etc/hostname', '/etc/hosts', '/etc/localtime', '/etc/timezone', '/etc/machine-id',
    '/etc/mtab', '/etc/passwd', '/etc/group', '/etc/shadow', '/etc/os-release', '/.dockerenv', '/run/.containerenv',
];

// PCRE's `$` (no D modifier) also matches before a final newline.
const FILE_EXTENSIONS = /\.(conf|cnf|cfg|ini|json|ya?ml|toml|env|pem|crt|key|sock|log|txt|xml|properties|lock|pid)(?=\n?$)/i;
const SYSTEM_MOUNTS = /^\/(snap|boot\/efi|run|dev|sys|proc)(\/|(?=\n?$))/;

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
}

/** PHP's `<` / strcmp on two non-numeric strings: byte order. */
function byteCompare(a: string, b: string): number {
    return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

function known(facts: unknown): Map<string, DiskFact> {
    const out = new Map<string, DiskFact>();
    const disks = isRecord(facts) && isRecord(facts.disks) ? Object.values(facts.disks) : [];
    for (const disk of disks) {
        if (isRecord(disk) && typeof disk.mount === 'string') {
            out.set(disk.mount, {
                mount: disk.mount,
                device: typeof disk.device === 'string' ? disk.device : '',
                fs_type: typeof disk.fs_type === 'string' ? disk.fs_type : '',
                total_bytes: isNumeric(disk.total_bytes) ? intval(Math.min(Number(String(disk.total_bytes).trim()), ABSURD)) : 0,
            });
        }
    }
    return out;
}

function skipped(mount: string, fsType: string | null): boolean {
    return (fsType !== null && PSEUDO.includes(fsType))
        || (fsType !== null && REMOTE.includes(fsType))
        || (fsType ?? '').startsWith('fuse.')
        || FILES.includes(mount)
        || FILE_EXTENSIONS.test(mount)
        || SYSTEM_MOUNTS.test(mount);
}

/** What a mount's space comes from: its device, or for a ZFS dataset its pool (the name before the first slash). */
function backing(device: string, fsType: string): string {
    return fsType === 'zfs' ? `zfs:${`${device}/`.slice(0, `${device}/`.indexOf('/'))}` : device;
}

function clearer(mount: string, than: string): boolean {
    if (mount === '/' || than === '/') return mount === '/' && than !== '/';
    const a = Buffer.byteLength(mount);
    const b = Buffer.byteLength(than);
    return a !== b ? a < b : byteCompare(mount, than) < 0;
}

export const MachineDisks = {
    MAX,
    ABSURD,

    /**
     * One entry per filesystem. Mounts of the same device count once under the clearest mount, and the
     * datasets of one ZFS pool count as that pool. Network and FUSE mounts are left out.
     */
    clean(disks: unknown, facts: unknown): Disk[] {
        const facts_ = known(facts);
        const entries: [Disk, string | null, string][] = [];
        for (const disk of isRecord(disks) ? Object.values(disks) : []) {
            if (!isRecord(disk) || typeof disk.mount !== 'string' || !isNumeric(disk.used) || !isNumeric(disk.total)) continue;
            const entry: Disk = { mount: disk.mount, used: intval(disk.used), total: intval(disk.total) };
            const fact = facts_.get(entry.mount) ?? null;
            if (entry.total < 2 ** 30 || entry.total >= ABSURD || skipped(entry.mount, fact?.fs_type ?? null)) continue;
            entries.push([entry, (fact?.device ?? '') !== '' ? fact!.device : null, fact?.fs_type ?? '']);
        }
        entries.sort((a, b) => Number(a[1] === null) - Number(b[1] === null));

        const filesystems = new Map<string, { mount: string; parts: Map<string, [number, number]> }>();
        const sizes = new Map<string, [string, string]>();
        for (const [entry, device, fsType] of entries) {
            const size = `${entry.used}:${entry.total}`;
            const [key, part] = device === null ? (sizes.get(size) ?? [`size:${size}`, `size:${size}`]) : [backing(device, fsType), device];
            if (!sizes.has(size)) sizes.set(size, [key, part]);

            const filesystem = filesystems.get(key);
            if (filesystem === undefined) {
                filesystems.set(key, { mount: entry.mount, parts: new Map() });
            } else if (clearer(entry.mount, filesystem.mount)) {
                filesystem.mount = entry.mount;
            }
            const parts = filesystems.get(key)!.parts;
            if (!parts.has(part)) parts.set(part, [entry.used, Math.max(0, entry.total - entry.used)]);
        }

        const picked: Disk[] = [];
        for (const filesystem of filesystems.values()) {
            const parts = [...filesystem.parts.values()];
            const used = parts.reduce((sum, [u]) => sum + u, 0);
            const free = Math.max(0, ...parts.map(([, f]) => f));
            picked.push({ mount: filesystem.mount, used, total: used + free });
        }
        picked.sort((a, b) => {
            const ratio = b.used / b.total - a.used / a.total;
            return ratio !== 0 ? Math.sign(ratio) : byteCompare(a.mount, b.mount);
        });

        return picked.slice(0, MAX);
    },

    facts(facts: unknown): DiskFact[] {
        const devices = new Map<string, DiskFact>();
        for (const fact of known(facts).values()) {
            if (fact.total_bytes >= ABSURD || skipped(fact.mount, fact.fs_type)) continue;
            const device = fact.device !== '' ? fact.device : fact.mount;
            const current = devices.get(device);
            if (current === undefined || clearer(fact.mount, current.mount)) devices.set(device, fact);
        }
        return [...devices.values()];
    },

    fullest(disks: Disk[]): number | null {
        return disks.length === 0 ? null : Math.max(...disks.map((d) => Math.floor((d.used / d.total) * 100)));
    },
};
