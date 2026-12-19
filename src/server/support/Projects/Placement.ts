/**
 * App\Support\Projects\Placement: where a project's node goes on a machine,
 * a free name and port, and the deploys and containers that are already there.
 */
import { intval } from '@/server/laravel/php';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { AppDeploys } from '@/server/support/Deploys/AppDeploys';
import { AppReleases } from '@/server/support/Deploys/AppReleases';

type Service = Record<string, unknown>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function list(v: unknown): unknown[] {
    if (Array.isArray(v)) return v;
    return isRecord(v) ? Object.values(v) : [];
}

/** (int) of a job's port. */
function portOf(job: DaemonJob): number {
    return intval((job.command as Record<string, Record<string, unknown>> | null)?.job?.port ?? 0);
}

function quote(s: string): string {
    return s.replace(/[.\\+*?[^\]$(){}=!<>|:\-#/]/g, '\\$&');
}

export const Placement = {
    async freeName(machine: Machine, base: string): Promise<string> {
        base = base.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
        const taken = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').distinct().pluck<string | null>('service');
        let name = base.slice(0, 60);
        for (let i = 2; taken.includes(name); i++) {
            name = `${base.slice(0, 56)}-${i}`;
        }

        return name;
    },

    /** The first port from `port` that no deploy on the machine has taken, nor one of `avoid` (what else listens there, say). */
    async freePort(machine: Machine, port: number, avoid: number[] = []): Promise<number> {
        const used = [...(await DaemonJob.query().where('machine_id', machine.id).where('kind', 'deploy').select('command').get()).map(portOf), ...avoid];
        while (used.includes(port)) port++;

        return port;
    },

    async taken(machine: Machine): Promise<{ services: string[]; ports: number[] }> {
        let services: unknown[] = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'deploy')
            .whereIn('state', ['queued', 'running'])
            .distinct()
            .pluck('service');
        for (const found of list(machine.inventory?.services)) {
            if (!isRecord(found)) continue;
            const details = isRecord(found.details) ? found.details : {};
            const project = String(details.compose_project ?? '');
            const release = project === '' ? AppReleases.parse(typeof found.name === 'string' ? found.name : null) : null;
            if (project.startsWith('serveros-')) services.push(project.slice('serveros-'.length));
            else if (release !== null) services.push(release.app);
        }

        let ports = (
            await DaemonJob.query()
                .where('machine_id', machine.id)
                .where('kind', 'deploy')
                .whereIn('service', services as string[])
                .select('command')
                .get()
        ).map(portOf);
        for (const listener of list(machine.inventory?.listeners)) {
            if (isRecord(listener) && listener.port !== undefined && listener.port !== null) ports.push(intval(listener.port));
        }

        services = [...new Set(services.filter((name): name is string => typeof name === 'string' && name !== ''))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        ports = [...new Set(ports.filter((port) => port > 0))].sort((a, b) => a - b);

        return { services: services as string[], ports };
    },

    composeWeb(containers: Service[], name: string, spec: unknown): Service | undefined {
        if (!isRecord(spec) || !spec.compose_file || !Number.isInteger(spec.port) || Number(spec.port) < 1) return;
        return containers.find((c) => isRecord(c.details) && c.details.compose_project === `serveros-${name}`
            && typeof c.key === 'string' && c.key.startsWith('docker:') && Array.isArray(c.ports) && c.ports.includes(spec.port));
    },

    containers(machine: Machine, name: string): Service[] {
        const release = new RegExp(`^serveros-${quote(name)}-[0-9a-f]{7,12}(?:-b)?\\n?$`);
        const found: Service[] = [];
        for (const service of list(machine.inventory?.services)) {
            if (!isRecord(service)) continue;
            const project = (isRecord(service.details) ? service.details.compose_project : undefined) ?? null;
            if (project === `serveros-${name}` || (project === null && release.test(String(service.name ?? '')))) found.push(service);
        }

        return found;
    },

    /** The domains other apps on the machine serve, so the dialog can warn before a deploy is turned down for taking one. */
    async domains(machine: Machine): Promise<{ domain: string; app: string }[]> {
        const taken: { domain: string; app: string }[] = [];
        for (const app of (await Placement.taken(machine)).services) {
            const deploy = await Placement.latestDeploy(machine, app);
            const domains = (deploy?.command as Record<string, Record<string, unknown>> | null)?.job?.domains ?? [];
            for (const domain of Array.isArray(domains) ? domains : isRecord(domains) ? Object.values(domains) : [domains]) {
                if (typeof domain === 'string' && !domain.startsWith('*.')) taken.push({ domain: domain.toLowerCase(), app });
            }
        }

        return taken;
    },

    async latestDeploy(machine: Machine, name: string): Promise<DaemonJob | null> {
        const jobs = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'deploy')
            .where('service', name)
            .whereIn('state', ['queued', 'running', 'succeeded'])
            .latest()
            .limit(20)
            .get();

        return jobs.find((job) => AppDeploys.isApp((job.command as Record<string, unknown> | null)?.job ?? null)) ?? jobs[0] ?? null;
    },
};
