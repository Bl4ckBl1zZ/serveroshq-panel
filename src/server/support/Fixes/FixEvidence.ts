/**
 * App\Support\Fixes\FixEvidence (app/Support/Fixes/FixEvidence.php): what the server
 * agent is shown about a machine: its state, its services, recent log lines and failed jobs.
 */
import { now } from '@/server/laravel/clock';
import { report } from '@/server/log';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { LogEntry } from '@/server/models/LogEntry';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { gmdate, inventoryServices, isArr, mbSubstr, toStr } from '@/server/support/Ai/php';
import { LogStore } from '@/server/support/Logs/LogStore';
import { AgentRuns } from '@/server/support/Workflows/AgentRuns';
import { FixActions } from './FixActions';

export interface Evidence {
    machine: Record<string, unknown>;
    service: Record<string, unknown> | null;
    services: Record<string, unknown>[];
    logs: string[];
    errors: string[];
    jobs: Record<string, unknown>[];
    workflows: Record<string, unknown>[];
}

const DETAIL_KEYS = ['image', 'restart_count', 'exit_code', 'started_at', 'health', 'state', 'memory_mb', 'cpu_percent', 'unit_state', 'sub_state'];

export class FixEvidence {
    static readonly SERVICE_LINES = 80;
    static readonly MACHINE_ERRORS = 25;
    static readonly FAILED_JOBS = 5;

    static async gather(machine: Machine, serviceKey: string | null): Promise<Evidence> {
        const services = inventoryServices(machine.inventory);
        const service = serviceKey === null ? null : (services.find((s) => s.key === serviceKey) ?? null);
        const volumes = machine.volumes();
        const facts = (machine.facts ?? {}) as Record<string, unknown>;
        const jobs = await DaemonJob.query()
            .where('machine_id', machine.id)
            .whereIn('state', ['failed', 'timed_out', 'refused'])
            // A query someone ran isn't a fault in the machine, and its log is their data.
            .where('kind', '!=', 'database_query')
            .where('created_at', '>=', now().subDays(2))
            .latest()
            .limit(FixEvidence.FAILED_JOBS)
            .get();

        const machineFacts: Record<string, unknown> = {
            name: machine.name,
            online: machine.isOnline(),
            last_seen: machine.last_seen_at?.toIso8601String() ?? null,
            cpu_percent: machine.cpu_percent,
            memory_used_mb: machine.memory_used_mb,
            disk_percent: machine.disk_percent,
            disks: Array.isArray(volumes) && volumes.length > 0 ? volumes : null,
            os: facts.os ?? null,
        };

        return {
            machine: Object.fromEntries(Object.entries(machineFacts).filter(([, v]) => v !== null && v !== undefined)),
            service: service === null ? null : FixEvidence.service(service),
            services: services.slice(0, 40).map((s) => FixEvidence.service(s, true)),
            logs: serviceKey === null ? [] : await FixEvidence.lines(machine, serviceKey, FixEvidence.SERVICE_LINES),
            errors: await FixEvidence.lines(machine, null, FixEvidence.MACHINE_ERRORS, true),
            jobs: jobs.map((j) => {
                const error = j.error as unknown;
                const log = Array.isArray(j.log) ? (j.log as unknown[]) : [];
                return {
                    kind: j.kind,
                    service: j.service,
                    state: j.state,
                    when: j.created_at?.toIso8601String() ?? null,
                    error: isArr(error) ? mbSubstr(toStr((error as Record<string, unknown>).message ?? ''), 0, 300) : null,
                    log: log
                        .filter((l): l is string => typeof l === 'string')
                        .slice(-12)
                        .map((l) => mbSubstr(l, 0, 300)),
                };
            }),
            workflows: [...(await FixActions.workflows(await machine.related<Workspace>('workspace'))).values()].map((w) =>
                Object.fromEntries(
                    Object.entries({
                        id: w.id,
                        name: w.name,
                        description: w.description,
                        steps: AgentRuns.stepsOf(w.graph).map((step) => step.title),
                    }).filter(([, v]) => v !== null && v !== undefined),
                ),
            ),
        };
    }

    private static service(s: Record<string, unknown>, brief = false): Record<string, unknown> {
        const details = isArr(s.details) ? (s.details as Record<string, unknown>) : {};
        const out: Record<string, unknown> = {
            key: s.key,
            name: s.name ?? s.key,
            status: s.status ?? null,
            managed: details.managed === 'true',
            container: toStr(s.key).startsWith('docker:'),
        };
        if (!brief) {
            out.kind = s.kind ?? null;
            out.ports = s.ports ?? [];
            const picked: Record<string, unknown> = {};
            // array_intersect_key keeps the details' own order.
            for (const [k, v] of Object.entries(details)) {
                if (!DETAIL_KEYS.includes(k)) continue;
                picked[k] = v !== null && typeof v !== 'object' ? mbSubstr(toStr(v), 0, 200) : null;
            }
            out.details = Object.keys(picked).length === 0 ? [] : picked;
        }

        return out;
    }

    private static async lines(machine: Machine, serviceKey: string | null, limit: number, errorsOnly = false): Promise<string[]> {
        try {
            const query = (await LogStore.entries(machine.workspace_id)).where('machine_id', machine.id);
            if (serviceKey !== null) {
                query.where('service_key', serviceKey);
            } else {
                query.where('logged_at', '>=', Math.trunc(now().subDays(2).getTimestampMs()));
            }
            if (errorsOnly) query.whereIn('level', ['error', 'warn']);

            const rows = (await query.orderByDesc('logged_at').limit(limit).get()) as LogEntry[];

            return rows
                .reverse()
                .map((e) => '[' + gmdate('M j H:i:s', Math.floor(Number(e.logged_at) / 1000)) + ' UTC] ' + (serviceKey === null ? `${e.service}: ` : '') + toStr(e.level).toUpperCase() + ' ' + mbSubstr(toStr(e.message), 0, 400));
        } catch (e) {
            report(e);

            return [];
        }
    }
}
