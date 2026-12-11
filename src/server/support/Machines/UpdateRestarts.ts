/**
 * App\Support\Machines\UpdateRestarts (app/Support/Machines/UpdateRestarts.php): before
 * updates, which services installing them may restart, and which of those someone protected.
 * The daemon finds them (`services` on each package of a check); a daemon from before that
 * sends none, and then nothing here says or holds back anything.
 *
 * Whether an upgrade restarts a service is up to the package's install scripts. A package
 * that ships the service's unit file restarts it by convention ("unit"); one that only ships
 * the program it runs may ("program"). Holding back treats both as a restart.
 */
import { boolval } from '@/server/laravel/php';
import type { Machine } from '@/server/models/Machine';
import type { MachinePolicy } from '@/server/models/MachinePolicy';
import { MachinePolicies } from './MachinePolicies';
import { StaleServices } from './StaleServices';

/** A service installing a package may restart, as the daemon reports it. */
export interface UpdateService {
    unit: string;
    running: boolean;
    via: 'unit' | 'program';
}

/** One service the waiting updates may restart, and the packages that would. */
export interface MayRestart {
    unit: string;
    running: boolean;
    certain: boolean;
    kind: string | null;
    packages: string[];
}

/** An update an automatic install leaves out, and the protected services it may restart. */
export interface HeldBack {
    name: string;
    security: boolean;
    units: string[];
}

interface WithServices {
    name: string;
    security?: boolean;
    services?: UpdateService[] | null;
}

type Bag = Record<string, unknown>;

const isBag = (v: unknown): v is Bag => v !== null && typeof v === 'object';

/** Restarting these drops connections or stops what they run. */
const DATABASES = [
    'postgresql',
    'mysql',
    'mysqld',
    'mariadb',
    'mongod',
    'mongodb',
    'redis',
    'redis-server',
    'valkey',
    'valkey-server',
    'memcached',
    'clickhouse-server',
    'elasticsearch',
    'opensearch',
    'cassandra',
    'rabbitmq-server',
    'etcd',
    'influxdb',
];

const CONTAINERS = ['docker', 'containerd', 'podman', 'libvirtd', 'kubelet', 'k3s', 'k3s-agent', 'crio'];

const SSH = ['ssh', 'sshd', 'openssh-server'];

/** PHP's <=> on two unit names (never numeric strings). */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export class UpdateRestarts {
    static readonly phpClass = 'App\\Support\\Machines\\UpdateRestarts';

    static readonly MAX_PROTECTED = 50;

    /** A package's `services` from the daemon, checked, or null when it sent none. */
    static fromPackage(services: unknown): UpdateService[] | null {
        if (!isBag(services)) {
            return null;
        }
        const out = new Map<string, UpdateService>();
        for (const service of (Array.isArray(services) ? services : Object.values(services)).slice(0, 20)) {
            if (!isBag(service) || typeof service.unit !== 'string' || !StaleServices.UNIT_PATTERN.test(service.unit)) {
                continue;
            }
            if (!out.has(service.unit)) {
                out.set(service.unit, {
                    unit: service.unit,
                    running: boolval(service.running ?? false),
                    via: (service.via ?? null) === 'unit' ? 'unit' : 'program',
                });
            }
        }

        return [...out.values()];
    }

    /** Every service these packages may restart, once each, running ones first. */
    static summarise(packages: Iterable<WithServices>): MayRestart[] {
        const out = new Map<string, MayRestart>();
        for (const pkg of packages) {
            for (const service of pkg.services ?? []) {
                const unit = service.unit;
                let entry = out.get(unit);
                if (entry === undefined) {
                    entry = { unit, running: false, certain: false, kind: UpdateRestarts.kind(unit), packages: [] };
                    out.set(unit, entry);
                }
                entry.running = entry.running || service.running;
                entry.certain = entry.certain || service.via === 'unit';
                if (!entry.packages.includes(pkg.name)) {
                    entry.packages.push(pkg.name);
                }
            }
        }

        return [...out.values()].sort(
            (a, b) => Number(b.running) - Number(a.running) || Number(a.kind === null) - Number(b.kind === null) || cmp(a.unit, b.unit),
        );
    }

    /** Whether any package says what it restarts: false for older daemons. */
    static known(packages: Iterable<{ services?: unknown[] | null }>): boolean {
        for (const pkg of packages) {
            if ((pkg.services ?? null) !== null) {
                return true;
            }
        }

        return false;
    }

    /** database, containers, ssh, or null for the rest. */
    static kind(unit: string): string | null {
        const base = unit.replace(/(@.*)?\.service$/, '');
        if (CONTAINERS.includes(base)) return 'containers';
        if (SSH.includes(base)) return 'ssh';
        if (DATABASES.includes(base) || /^(postgresql|mysql|mariadb|mongod|redis)/.test(base)) return 'database';

        return null;
    }

    /** The services this machine protects: its own list and its policy's. */
    static async protected(machine: Machine, policy: MachinePolicy | null = null): Promise<string[]> {
        const resolved = policy ?? (await MachinePolicies.for(machine));
        const units = [...new Set([...((machine.protected_services ?? []) as string[]), ...((resolved.protected_services ?? []) as string[])])];

        return units.sort(cmp);
    }

    /** The packages an automatic install leaves out here, and the protected services each may restart. */
    static heldBack(packages: Iterable<WithServices>, protectedUnits: string[]): HeldBack[] {
        if (protectedUnits.length === 0) {
            return [];
        }
        const out: HeldBack[] = [];
        for (const pkg of packages) {
            const units = (pkg.services ?? []).map((s) => s.unit).filter((unit) => UpdateRestarts.matches(unit, protectedUnits));
            if (units.length > 0) {
                out.push({ name: pkg.name, security: Boolean(pkg.security), units });
            }
        }

        return out;
    }

    /** postgresql.service protects postgresql@16-main.service too: the instances are the same database. */
    static matches(unit: string, protectedUnits: string[]): boolean {
        if (protectedUnits.includes(unit)) {
            return true;
        }
        const base = unit.replace(/@.*\.service$/, '.service');

        return base !== unit && protectedUnits.includes(base);
    }

    /** "Held back: postgresql-16, because it may restart postgresql@16-main.service." */
    static heldText(held: HeldBack[]): string {
        const parts = held.slice(0, 5).map((h) => h.name + ', because it may restart ' + h.units.join(' and '));
        const more = held.length - parts.length;

        return 'Held back: ' + parts.join('; ') + (more > 0 ? `; and ${more} more` : '') + '.';
    }

    /** A list of services as typed: one per line or comma, ".service" added. */
    static clean(given: unknown): string[] {
        const items = Array.isArray(given) ? given : isBag(given) ? Object.values(given) : String(given ?? '').split(/[\s,]+/);
        const out = new Set<string>();
        for (const item of items) {
            let unit = String(item ?? '').trim();
            if (unit === '') {
                continue;
            }
            if (!unit.endsWith('.service')) {
                unit += '.service';
            }
            out.add(unit);
        }

        return [...out].sort(cmp);
    }

    static rules(key: string): Record<string, unknown[]> {
        return {
            [key]: ['sometimes', 'nullable', 'array', 'max:' + UpdateRestarts.MAX_PROTECTED],
            [key + '.*']: ['string', 'max:256', 'regex:/^(?!-)[A-Za-z0-9@._:\\\\-]{1,248}(\\.service)?$/'],
        };
    }
}
