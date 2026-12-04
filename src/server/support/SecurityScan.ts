/**
 * App\Support\SecurityScan (app/Support/SecurityScan.php): the first look at a new
 * machine (open ports, security updates, services, system), as setup shows it.
 */
import { intval, rtrim, strval, trim } from '@/server/laravel/php';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { Firewall } from './Firewall';

export interface SecurityCheckItem {
    text: string;
    tone: string;
}

export interface SecurityCheck {
    key: string;
    label: string;
    state: string;
    summary: string;
    items: SecurityCheckItem[];
}

type Bag = Record<string, unknown>;

function isRecord(value: unknown): value is Bag {
    return value !== null && typeof value === 'object';
}

function listOf(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return isRecord(value) ? Object.values(value) : [];
}

/** PHP's round($n, 1) (half away from zero), printed like `echo`. */
function round1(n: number): string {
    return strval(Math.sign(n) * Math.round(Math.abs(n) * 10) / 10);
}

export class SecurityScan {
    async report(machine: Machine, updates: DaemonJob | null): Promise<{ finished: boolean; checks: SecurityCheck[] }> {
        const checks = [this.ports(machine), this.updates(updates), this.services(machine), this.system(machine)];

        return { finished: checks.every((c) => c.state !== 'scanning'), checks };
    }

    private ports(machine: Machine): SecurityCheck {
        if (machine.inventory == null) return this.scanning('ports', 'Open ports');

        const open = new Map<string, { what: string | null; process: string | null }>();
        let closed = 0;
        for (const port of Firewall.view(machine)?.ports ?? []) {
            if (Firewall.REACHABLE.includes(port.exposure)) open.set(`${port.port}/${port.proto}`, port);
            else closed++;
        }
        const local = new Set<string>();
        const internal = Firewall.bridgeAddresses(machine);
        for (const listener of listOf(machine.inventory.listeners)) {
            const l = isRecord(listener) ? listener : {};
            if (!Firewall.isPublic(strval(l.address ?? ''), internal)) {
                local.add(`${intval(l.port ?? 0)}/${rtrim(strval(l.proto ?? 'tcp'), '6')}`);
            }
        }
        for (const key of open.keys()) local.delete(key);

        const items: SecurityCheckItem[] = [];
        let risky = 0;
        for (const [key, port] of open) {
            const sensitive = port.what !== null;
            risky += sensitive ? 1 : 0;
            items.push({
                text: sensitive
                    ? `${key} is open to the internet: ${port.what} should usually only listen locally`
                    : `${key} is open${port.process !== null ? ` (${port.process})` : ''}`,
                tone: sensitive ? 'issue' : 'neutral',
            });
        }

        const summary = `${open.size} open to the internet · ${closed > 0 ? `${closed} closed by the firewall · ` : ''}${local.size} local only`;

        return { key: 'ports', label: 'Open ports', state: risky > 0 ? 'issue' : 'ok', summary, items: items.slice(0, 6) };
    }

    private updates(job: DaemonJob | null): SecurityCheck {
        if (job === null || job.isActive()) return this.scanning('updates', 'Security updates');

        if (job.state !== 'succeeded') {
            const error = isRecord(job.error) ? job.error : {};
            return {
                key: 'updates',
                label: 'Security updates',
                state: 'unknown',
                summary: 'Couldn’t check for updates',
                items: [{ text: strval(error.message ?? 'The package manager didn’t answer.'), tone: 'neutral' }],
            };
        }

        const result = isRecord(job.result) ? job.result : {};
        const security = listOf(result.security ?? []).filter((line): line is string => typeof line === 'string');
        const upgradable = listOf(result.upgradable ?? []).length;

        return {
            key: 'updates',
            label: 'Security updates',
            state: security.length === 0 ? 'ok' : 'warn',
            summary: security.length === 0
                ? (upgradable === 0 ? 'Fully up to date' : `No security updates · ${upgradable} other`)
                : `${security.length} security update${security.length === 1 ? '' : 's'} waiting`,
            // strtok($line, ' ') ?: $line: the first word, skipping leading spaces.
            items: security.slice(0, 5).map((line) => {
                const word = line.split(' ').find((w) => w !== '') ?? '';
                return { text: word !== '' && word !== '0' ? word : line, tone: 'warn' };
            }),
        };
    }

    private services(machine: Machine): SecurityCheck {
        if (machine.inventory == null) return this.scanning('services', 'Services');

        const services = listOf(machine.inventory.services ?? []) as Bag[];
        const items: SecurityCheckItem[] = [];
        for (const service of services) {
            const details = isRecord(service.details) ? service.details : {};
            if ((service.status ?? null) === 'failed') {
                items.push({ text: `${strval(service.name)} has failed`, tone: 'issue' });
            } else if (details.warning !== undefined && details.warning !== null) {
                items.push({ text: `${strval(service.name)}: ${strval(details.warning)}`, tone: 'warn' });
            }
        }

        const running = services.filter((s) => (s.status ?? null) === 'running').length;
        const failed = items.some((item) => item.tone === 'issue');

        return {
            key: 'services',
            label: 'Services',
            state: failed ? 'issue' : items.length === 0 ? 'ok' : 'warn',
            summary: `${services.length} found · ${running} running`,
            items: items.slice(0, 5),
        };
    }

    private system(machine: Machine): SecurityCheck {
        const facts = machine.facts ?? null;
        if (facts === null) return this.scanning('system', 'System');

        const os = trim(`${strval(facts.os ?? '')} ${strval(facts.os_version ?? '')}`);
        const docker = facts.docker_version ?? null;
        const hasDocker = machine.hasDocker() === true;
        const isSet = (value: unknown) => value !== undefined && value !== null;

        let dockerItem: SecurityCheckItem | null;
        if (docker !== null) dockerItem = { text: `Docker ${strval(docker)}`, tone: 'neutral' };
        else if (hasDocker) dockerItem = { text: 'Docker is running', tone: 'neutral' };
        else if (machine.inventory == null) dockerItem = null;
        else dockerItem = { text: 'Docker isn’t installed, so deploys won’t run yet', tone: 'warn' };

        return {
            key: 'system',
            label: 'System',
            state: 'ok',
            summary: os !== '' ? os : 'Linux',
            items: [
                isSet(facts.kernel) ? { text: `Kernel ${strval(facts.kernel)}`, tone: 'neutral' } : null,
                dockerItem,
                isSet(facts.cpu_cores)
                    ? { text: `${strval(facts.cpu_cores)} cores · ${round1(Number(facts.memory_bytes ?? 0) / 1024 ** 3)} GB RAM`, tone: 'neutral' }
                    : null,
            ].filter((item): item is SecurityCheckItem => item !== null),
        };
    }

    private scanning(key: string, label: string): SecurityCheck {
        return { key, label, state: 'scanning', summary: '', items: [] };
    }
}
