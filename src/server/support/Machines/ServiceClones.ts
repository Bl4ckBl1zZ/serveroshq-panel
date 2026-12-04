/**
 * App\Support\Machines\ServiceClones (app/Support/Machines/ServiceClones.php): a copy of a
 * container on the same machine, under a new name, with its data or without, to try things on.
 */
import type { Machine } from '@/server/models/Machine';
import type { FailFn } from '@/server/laravel/validation/CustomRules';
import { blank } from '@/server/laravel/validation/support';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { DeployRequest } from '@/server/support/Deploys/DeployRequest';

type Bag = Record<string, unknown>;

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);
const valuesOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []);

/** PHP (string) of a decoded scalar. */
const str = (value: unknown): string => (value === null || value === undefined || value === false ? '' : value === true ? '1' : String(value));

export class ServiceClones {
    static readonly phpClass = 'App\\Support\\Machines\\ServiceClones';

    private static readonly FIRST_PORT = 18000;

    static async unavailable(machine: Machine, service: Bag): Promise<string | null> {
        if (!str(service.key ?? '').startsWith('docker:')) return 'Only containers can be cloned for now.';
        if (!DaemonJobQueue.canClone(machine)) return 'This machine’s daemon is too old to clone services. It updates itself, or run “sudo serverosd update” on the server.';
        if (!(service.managed ?? false)) return 'Adopt this service first so ServerOS can control it.';

        return DaemonJobQueue.make().unavailable(machine);
    }

    static controlsHost(service: Bag): boolean {
        const details = isRecord(service.details) ? service.details : {};
        for (const mount of str(details.mounts ?? '').split(', ').filter((m) => m !== '' && m !== '0')) {
            let source = mount.split(':', 1)[0];
            source = source === '/' ? '/' : source.replace(/\/+$/, '');
            if (/(docker|containerd|podman)[^/]*\.sock$/.test(source)
                || ['/', '/var', '/var/run', '/run', '/var/run/docker', '/run/docker', '/run/containerd'].includes(source)) {
                return true;
            }
        }

        return false;
    }

    static normalise(input: Bag): Bag {
        if (typeof input.domain === 'string') {
            const bare = DeployRequest.bareDomain(input.domain) as string;
            return { ...input, domain: bare === '' || bare === '0' ? null : bare };
        }

        return input;
    }

    static rules(machine: Machine): Record<string, unknown[]> {
        return {
            name: ['required', 'string', 'max:63', 'regex:/^[a-z][a-z0-9-]*$/', (_attribute: string, value: unknown, fail: FailFn) => {
                if (ServiceClones.nameTaken(machine, str(value))) fail('Something on this machine is already called that.');
            }],
            port: ['nullable', 'integer', 'min:1024', 'max:65535', (_attribute: string, value: unknown, fail: FailFn) => {
                if (ServiceClones.usedPorts(machine).includes(Math.trunc(Number(value)) || 0)) fail('Something on this machine already listens on that port.');
            }],
            container_port: ['nullable', 'integer', 'min:1', 'max:65535'],
            domain: ['nullable', 'string', 'max:253', `regex:${DeployRequest.DOMAIN_PATTERN}`],
            copy_data: ['required', 'boolean'],
        };
    }

    static job(machine: Machine, service: string, data: Bag): Bag {
        const domain = !blank(data.domain ?? null) ? str(data.domain) : null;
        const given = (key: string) => data[key] !== undefined && data[key] !== null;

        return {
            type: 'service_clone',
            service,
            name: data.name,
            port: given('port') ? Math.trunc(Number(data.port)) : domain ? ServiceClones.freePort(machine) : null,
            container_port: given('container_port') ? Math.trunc(Number(data.container_port)) : null,
            domain,
            copy_data: data.copy_data === true || data.copy_data === 1 || data.copy_data === '1' || data.copy_data === 'true' || data.copy_data === 'on' || data.copy_data === 'yes',
        };
    }

    static freePort(machine: Machine): number {
        const used = new Set(ServiceClones.usedPorts(machine));
        let port = ServiceClones.FIRST_PORT;
        while (used.has(port) && port < 65535) port++;

        return port;
    }

    static suggestedName(machine: Machine, name: string): string {
        let base = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
        if (base === '' || base === '0') base = 'service';
        base = /^[A-Za-z]$/.test(base[0]) ? base : `s-${base}`;
        let candidate = `${base}-test`;
        for (let n = 2; ServiceClones.nameTaken(machine, candidate) && n < 100; n++) {
            candidate = `${base}-test-${n}`;
        }

        return candidate;
    }

    private static usedPorts(machine: Machine): number[] {
        const ports: number[] = [];
        for (const listener of valuesOf(machine.inventory?.listeners ?? [])) {
            if (isRecord(listener) && listener.port !== undefined && listener.port !== null) ports.push(Math.trunc(Number(listener.port)) || 0);
        }

        return [...new Set(ports)];
    }

    private static nameTaken(machine: Machine, name: string): boolean {
        for (const service of valuesOf(machine.inventory?.services ?? [])) {
            if (isRecord(service) && str(service.name ?? '').replace(/^\/+/, '') === name) return true;
        }

        return false;
    }
}
