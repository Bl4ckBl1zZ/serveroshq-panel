/**
 * App\Mcp\Tools\Service\ServiceView (app/Mcp/Tools/Service/ServiceView.php): how the service
 * tools show a service (its row, details, usage and app) and a job.
 */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { AppVersionController } from '@/server/http/controllers/AppVersionController';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import { DeploySource } from '@/server/models/DeploySource';
import type { Machine } from '@/server/models/Machine';
import type { ServiceGroup } from '@/server/models/ServiceGroup';
import { ServiceSample } from '@/server/models/ServiceSample';
import { phpRound } from '@/server/support/Integrations/cloud';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';

type Bag = Record<string, unknown>;

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);
const valuesOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []);
const specOf = (job: DaemonJob): Bag => {
    const command = isRecord(job.command) ? job.command : {};
    return isRecord(command.job) ? command.job : {};
};
const iso = (ts: number): string => Carbon.createFromTimestamp(ts).toIso8601String();
const avg = (values: number[]): number | null => (values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length);

export class ServiceView {
    static readonly phpClass = 'App\\Mcp\\Tools\\Service\\ServiceView';

    static readonly RANGES: Record<string, number> = { '15m': 900, '1h': 3600, '6h': 21600, '24h': 86400 };

    private static readonly TREND_POINTS = 12;

    static row(context: McpContext, machine: Machine, service: Bag, group: ServiceGroup | null): Bag {
        return {
            ...Present.service(machine, service, context),
            group: group === null ? null : { id: group.id, name: group.name },
            hidden: Boolean(service.hidden ?? false),
        };
    }

    static details(service: Bag): Bag {
        const details = isRecord(service.details) ? service.details : {};
        const all: Bag = {
            managedBy: service.managed ? ((service.origin ?? null) === 'created' ? 'created by ServerOS' : 'adopted') : 'discovered only',
            composeProject: details.compose_project ?? null,
            restartPolicy: details.restart_policy ?? null,
            version: service.version ?? null,
            runAs: service.user ?? null,
            capabilities: service.capabilities ?? null,
            workingDirectory: service.working_dir ?? null,
            executable: service.exec ?? null,
            configFiles: service.config_paths ?? null,
            confidence: service.confidence ?? null,
            warning: details.warning ?? null,
        };

        return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== null && value !== '' && !(Array.isArray(value) && value.length === 0)));
    }

    static async usage(machine: Machine, key: string, range: string): Promise<Bag> {
        const window = ServiceView.RANGES[range];
        const rows = await ServiceSample.query()
            .where('machine_id', machine.id)
            .where('service', key)
            .where('ts', '>=', now().getTimestamp() - window)
            .orderBy('ts')
            .select('ts', 'cpu', 'mem_used', 'net_rx', 'net_tx')
            .get();

        if (rows.length === 0) return { range, samples: 0 };

        const first = rows[0];
        const last = rows[rows.length - 1];
        const seconds = Number(last.ts) - Number(first.ts);
        const rate = (from: unknown, to: unknown): number | null =>
            seconds > 0 && from !== null && from !== undefined && to !== null && to !== undefined && Number(to) >= Number(from) ? phpRound((Number(to) - Number(from)) / seconds, 1) : null;
        const cpu = rows.map((r) => r.cpu).filter((v) => v !== null && v !== undefined).map(Number);
        const memory = rows.map((r) => r.mem_used).filter((v) => v !== null && v !== undefined).map(Number);

        const bucket = Math.max(15, Math.ceil(window / ServiceView.TREND_POINTS));
        const groups = new Map<number, ServiceSample[]>();
        for (const row of rows) {
            const at = Math.floor(Number(row.ts) / bucket);
            groups.set(at, [...(groups.get(at) ?? []), row]);
        }
        const trend = [...groups.values()].map((group) => {
            const groupCpu = avg(group.map((s) => s.cpu).filter((v) => v !== null && v !== undefined).map(Number));
            const groupMem = avg(group.map((s) => s.mem_used).filter((v) => v !== null && v !== undefined).map(Number));
            return {
                at: iso(Math.trunc(Number(group[group.length - 1].ts))),
                cpuPercent: groupCpu === null ? null : phpRound(groupCpu, 1),
                memoryBytes: groupMem === null ? null : Math.trunc(groupMem),
            };
        });

        return {
            range,
            samples: rows.length,
            from: iso(Math.trunc(Number(first.ts))),
            to: iso(Math.trunc(Number(last.ts))),
            cpuPercent: cpu.length === 0
                ? null
                : { avg: phpRound(avg(cpu) as number, 2), max: phpRound(Math.max(...cpu), 2), latest: last.cpu === null || last.cpu === undefined ? null : phpRound(Number(last.cpu), 2) },
            memoryBytes: memory.length === 0 ? null : { avg: Math.trunc(avg(memory) as number), max: Math.trunc(Math.max(...memory)), latest: last.mem_used ?? null },
            networkBytesPerSecond: { in: rate(first.net_rx, last.net_rx), out: rate(first.net_tx, last.net_tx) },
            trend,
        };
    }

    static async app(machine: Machine, service: Bag): Promise<Bag | null> {
        const deploy = await AppVersionController.lastDeploy(machine, typeof service.name === 'string' ? service.name : null);
        if (deploy === null) return null;
        const job = specOf(deploy);
        const fromUpload = String(job.repo ?? '').includes('/api/deploy-sources/');

        return {
            name: deploy.service,
            commit: job.commit ?? null,
            fromUpload,
            repo: fromUpload ? null : (job.repo ?? null),
            domains: valuesOf(job.domains ?? []),
            settingsMentioningDomain: AppVersionController.mentions(deploy),
            canMoveDomain: (await DeploySource.fromRepoUrl(typeof job.repo === 'string' ? job.repo : null))?.usable() ?? false,
            deployedAt: deploy.created_at?.toIso8601String() ?? null,
            deployJobId: deploy.id,
        };
    }

    static async job(context: McpContext, job: DaemonJob, logLines = 40): Promise<Bag> {
        const out = await Present.job(job, logLines);
        const spec = specOf(job);
        const isPrivate = (DaemonJob.CONSOLE_KINDS as readonly string[]).includes(job.kind) && !(await context.can(WorkspacePermission.ManageMachines));

        if (isPrivate) {
            out.log = [];
            out.result = null;
            if (isRecord(out.error)) {
                const { output_tail: _tail, ...rest } = out.error;
                out.error = rest;
            } else {
                out.error = out.error ?? null;
            }
            out.note = 'Console commands and their output are shown only to people who manage machines.';
        }
        if (job.kind === 'database_query') {
            out.log = [];
            out.result = null;
            if (isRecord(out.error)) {
                const { output_tail: _tail, ...rest } = out.error;
                out.error = rest;
            }
            out.note = 'A database query from a service’s Database tab. Its rows go only to the person who ran it.';
        }
        const machine = await job.related<Machine>('machine');

        return {
            ...out,
            action: typeof spec.action === 'string' ? spec.action : null,
            command: job.kind === 'service_exec' && !isPrivate && typeof spec.command === 'string' ? spec.command : null,
            machine: { id: job.machine_id, name: machine.name },
            startedBy: await job.startedByName(),
            stale: job.isStale(),
            retryable: job.isRetryable(),
            updatedAt: job.updated_at?.toIso8601String() ?? null,
            url: context.url(`/machines/${job.machine_id}?job=${job.id}`),
        };
    }

    static output(job: DaemonJob): string[] {
        let log = valuesOf(job.log ?? []).filter((line): line is string => typeof line === 'string');
        if (log.length > 0 && log[0].startsWith('$ ')) log = log.slice(1);
        if (log.length === 0) {
            const result = isRecord(job.result) ? job.result : {};
            const text = result.stdout ?? result.output ?? null;
            if (typeof text === 'string' && text !== '') log = text.replace(/[\r\n]+$/, '').split(/\r\n|\n|\r/);
        }

        return log;
    }
}
