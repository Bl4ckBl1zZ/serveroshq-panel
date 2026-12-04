/** App\Mcp\Present (app/Mcp/Present.php): how tools show machines, services and jobs. */
import { now } from '@/server/laravel/clock';
import { boolval } from '@/server/laravel/php';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Tag } from '@/server/models/Tag';
import { DeployFailure } from '@/server/support/Deploys/DeployFailure';
import { McpContext } from './McpContext';

/** rawurlencode() */
const rawurlencode = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

export const Present = {
    async machine(machine: Machine, context: McpContext): Promise<Record<string, unknown>> {
        const facts = (machine.facts ?? {}) as Record<string, unknown>;
        const reporting = machine.isReporting();
        const readAt = machine.readingAt();
        const os = `${String(facts.os_name ?? facts.os ?? '')} ${String(facts.os_version ?? '')}`.trim();

        return {
            id: machine.id,
            name: machine.name,
            environment: machine.environment,
            status: Present.connection(machine),
            ip: machine.ip_address,
            provider: machine.provider,
            os: os === '' ? null : os,
            cpuPercent: reporting ? machine.cpu_percent : null,
            memoryUsedMb: reporting ? machine.memory_used_mb : null,
            diskPercent: reporting ? machine.fullestDisk() : null,
            lastReading:
                reporting || readAt === null
                    ? null
                    : { at: readAt.toIso8601String(), cpuPercent: machine.cpu_percent, memoryUsedMb: machine.memory_used_mb, diskPercent: machine.fullestDisk() },
            services: (await context.services(machine)).length,
            tags: (await machine.related<Tag[]>('tags')).map((tag) => tag.name),
            maintenance: machine.inMaintenance() ? { until: machine.maintenance_until!.toIso8601String(), reason: machine.maintenance_reason } : null,
            lastSeen: machine.last_seen_at?.toIso8601String() ?? null,
            daemonVersion: machine.daemon_version,
            icon: machine.iconUrl(),
            url: context.url(`/machines/${machine.id}`),
        };
    },

    service(machine: Machine, service: Record<string, unknown>, context: McpContext): Record<string, unknown> {
        const key = String(service.key);
        const details = (service.details ?? {}) as Record<string, unknown>;
        const app = (service.app ?? null) as string | null;

        return {
            key,
            machine: { id: machine.id, name: machine.name },
            name: service.display ?? service.name ?? key,
            foundAs: service.name ?? null,
            label: service.label ?? null,
            app,
            kind: service.kind ?? null,
            manager: service.manager ?? null,
            status: service.status ?? 'unknown',
            managed: boolval(service.managed ?? false),
            container: boolval(service.container ?? false),
            image: details.image ?? null,
            ports: Object.values((service.ports ?? []) as Record<string, unknown>),
            icon: service.icon ?? null,
            stats: machine.serviceStatsNow()[key] ?? null,
            url: context.url(`/machines/${machine.id}/services/${rawurlencode(app ? `app:${app}` : key)}`),
        };
    },

    async job(job: DaemonJob, logLines = 40): Promise<Record<string, unknown>> {
        const log = Object.values(job.log ?? []);

        return {
            id: job.id,
            kind: job.kind,
            state: job.state,
            finished: McpContext.FINISHED.includes(job.state),
            machineId: job.machine_id,
            service: job.service,
            phase: job.phase,
            progress: job.progress,
            log: log.slice(-logLines),
            logLines: log.length,
            result: job.result,
            error: job.error,
            explanation: await DeployFailure.explain(job),
            createdAt: job.created_at?.toIso8601String() ?? null,
            finishedAt: job.finished_at?.toIso8601String() ?? null,
        };
    },

    connection(machine: Machine): string {
        if (machine.uid === null) return 'demo';
        if (machine.last_seen_at === null) return 'connecting';
        if (machine.disconnected_at !== null || machine.last_seen_at.lt(now().subSeconds(60))) return 'offline';
        return 'online';
    },
};
