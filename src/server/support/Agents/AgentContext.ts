/**
 * App\Support\Agents\AgentContext: what an agent task starts from, when it's started from
 * something that went wrong: a failed deploy, a machine's logs, a monitor that's down. ServerOS
 * already has the evidence, so the agent gets it without anyone pasting logs.
 *
 * A ref is job:<uuid>, logs:<machine>[:<service key>] or monitor:<id>.
 */
import { blank } from '@/server/laravel/validation/support';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import type { Workspace } from '@/server/models/Workspace';
import { mbSubstr, prettyJson, ucfirst } from '@/server/support/Ai/php';
import { FixEvidence } from '@/server/support/Fixes/FixEvidence';
import { ReleaseSpec } from '@/server/support/Workflows/ReleaseSpec';

export interface ResolvedContext {
    ref: string;
    kind: string;
    label: string;
    text: string;
    prompt: string;
    repo: string | null;
    branch: string | null;
    machine_id: number | null;
}

type Row = Record<string, unknown>;

const isRow = (v: unknown): v is Row => v !== null && typeof v === 'object' && !Array.isArray(v);

/** PHP (int) of a ref part. */
const int = (value: string | undefined): number => {
    const m = /^\s*[+-]?\d+/.exec(value ?? '');
    return m ? parseInt(m[0], 10) : 0;
};

/** mb_substr($text, -$n): the last $n characters. */
const lastChars = (text: string, n: number): string => {
    const chars = [...text];
    return chars.length <= n ? text : chars.slice(-n).join('');
};

export class AgentContext {
    static readonly phpClass = 'App\\Support\\Agents\\AgentContext';

    static readonly MAX_TEXT = 8000;

    static async resolve(workspace: Workspace, ref: string): Promise<ResolvedContext | null> {
        const at = ref.indexOf(':');
        const head = at < 0 ? ref : ref.slice(0, at);
        const rest = at < 0 ? null : ref.slice(at + 1);
        const second = rest === null ? undefined : rest.indexOf(':') < 0 ? rest : rest.slice(0, rest.indexOf(':'));
        const third = rest === null || rest.indexOf(':') < 0 ? null : rest.slice(rest.indexOf(':') + 1);

        switch (head) {
            case 'job':
                return AgentContext.job(workspace, second ?? '');
            case 'logs':
                return AgentContext.logs(workspace, int(second), third);
            case 'monitor':
                return AgentContext.monitor(workspace, int(second));
            default:
                return null;
        }
    }

    private static async job(workspace: Workspace, id: string): Promise<ResolvedContext | null> {
        // daemon_jobs.id is a uuid column: PostgreSQL refuses anything else outright.
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
            return null;
        }
        const job = (await DaemonJob.query()
            .whereKey(id)
            .whereHas('machine', (q) => q.where('workspace_id', workspace.id))
            .with('machine')
            .first()) as DaemonJob | null;
        if (job === null) {
            return null;
        }
        const machine = (await job.related<Machine>('machine'))!;
        const command = isRow(job.command) ? job.command : {};
        const spec = isRow(command.job) ? command.job : {};
        const repo = typeof spec.repo === 'string' ? ReleaseSpec.github(spec.repo) : null;
        const error = isRow(job.error) ? String(job.error.message ?? '').trim() : '';
        const tail = (Array.isArray(job.log) ? job.log : []).filter((l): l is string => typeof l === 'string').slice(-120);
        const what = job.kind === 'deploy' || job.kind === 'release' ? 'deploy' : job.kind.replaceAll('_', ' ');
        const service = job.service ?? 'a service';

        const text = [
            `The ${what} of ${service} on ${machine.name} ended ${job.state}` + (error !== '' ? `: ${error}` : '.'),
            typeof spec.commit === 'string' ? 'Commit: ' + spec.commit : null,
            tail.length > 0 ? 'The end of its log:\n' + tail.join('\n') : null,
        ]
            .filter((v) => v !== null && v !== '')
            .join('\n');

        return {
            ref: `job:${job.id}`,
            kind: 'job',
            label: ucfirst(what) + ` of ${service} on ${machine.name}, ${job.state}`,
            text: lastChars(text, AgentContext.MAX_TEXT),
            prompt:
                job.state === 'failed' || job.state === 'timed_out'
                    ? `The ${what} of ${service} failed. Work out why from the log. If the cause is in this repository, fix it with the smallest change that makes it pass. If it isn't (a server problem, a missing setting), change nothing and explain what a person should do.`
                    : `Look into this ${what} of ${service} and explain what happened.`,
            repo: repo === null ? null : `${repo[0]}/${repo[1]}`,
            branch: typeof spec.branch === 'string' ? spec.branch : null,
            machine_id: job.machine_id,
        };
    }

    private static async logs(workspace: Workspace, machineId: number, serviceKey: string | null): Promise<ResolvedContext | null> {
        const machine = (await workspace.machines().find(machineId)) as Machine | null;
        if (machine === null) {
            return null;
        }
        // The Logs page filters by a service's name; links elsewhere use its key.
        const inventory = isRow(machine.inventory) ? machine.inventory : {};
        const services = (Array.isArray(inventory.services) ? inventory.services : isRow(inventory.services) ? Object.values(inventory.services) : []) as unknown[];
        const found = !blank(serviceKey) ? (services.find((s) => isRow(s) && [s.key ?? null, s.name ?? null].includes(serviceKey)) as Row | undefined) ?? null : null;
        const key = found !== null ? String(found.key ?? serviceKey) : !blank(serviceKey) ? serviceKey : null;
        const evidence = await FixEvidence.gather(machine, key);
        const service = found !== null ? String(found.name ?? key) : key;
        const repo = await AgentContext.repoFor(machine, service);

        return {
            ref: 'logs:' + machine.id + (key ? `:${key}` : ''),
            kind: 'logs',
            label: service !== null ? `Recent logs of ${service} on ${machine.name}` : `Recent errors on ${machine.name}`,
            text: mbSubstr(prettyJson(evidence), 0, AgentContext.MAX_TEXT),
            prompt:
                service !== null
                    ? `${service} is logging errors. Find the cause in this repository and fix it with the smallest change. If it isn't in the code, change nothing and explain what a person should do.`
                    : `Look into the errors on ${machine.name}. Explain the most likely cause and what a person should do.`,
            repo,
            branch: null,
            machine_id: machine.id,
        };
    }

    private static async monitor(workspace: Workspace, id: number): Promise<ResolvedContext | null> {
        const monitor = (await workspace.monitors().find(id)) as Monitor | null;
        if (monitor === null) {
            return null;
        }
        const machine = monitor.machine_id !== null ? ((await workspace.machines().find(monitor.machine_id)) as Machine | null) : null;
        const target = monitor.url ?? `${monitor.host ?? ''}:${monitor.port ?? ''}`.replace(/^:+|:+$/g, '');
        const lines: (string | null)[] = [
            `The monitor ${monitor.name} is ${monitor.status}` + (monitor.last_error ? `: ${monitor.last_error}` : '.'),
            'It checks ' + target + `, every ${monitor.interval_seconds}s.`,
            monitor.status_changed_at ? 'Since ' + monitor.status_changed_at.toDayDateTimeString() + ' UTC, ' + monitor.failures + ' failed checks in a row.' : null,
        ];
        if (machine !== null) {
            lines.push(`Recent evidence from ${machine.name}:\n` + prettyJson(await FixEvidence.gather(machine, null)));
        }

        return {
            ref: `monitor:${monitor.id}`,
            kind: 'monitor',
            label: `${monitor.name} is ${monitor.status}`,
            text: mbSubstr(lines.filter((l) => l !== null && l !== '').join('\n'), 0, AgentContext.MAX_TEXT),
            prompt: `${monitor.name} is ${monitor.status}. Find out why. If the cause is in this repository, fix it with the smallest change. If it isn't, change nothing and explain what a person should do.`,
            repo: machine !== null ? await AgentContext.repoFor(machine, null) : null,
            branch: null,
            machine_id: machine?.id ?? null,
        };
    }

    /** The repository the machine's app was last deployed from, when there's one. */
    private static async repoFor(machine: Machine, service: string | null): Promise<string | null> {
        const query = DaemonJob.query().where('machine_id', machine.id).whereIn('kind', ['deploy', 'release']);
        if (service !== null) query.where('service', service);
        const jobs = (await query.where('state', 'succeeded').latest().limit(10).get()) as DaemonJob[];
        for (const job of jobs) {
            const spec = isRow(job.command) && isRow(job.command.job) ? job.command.job : {};
            const repo = typeof spec.repo === 'string' ? ReleaseSpec.github(spec.repo) : null;
            if (repo !== null) {
                return `${repo[0]}/${repo[1]}`;
            }
        }

        return null;
    }
}
