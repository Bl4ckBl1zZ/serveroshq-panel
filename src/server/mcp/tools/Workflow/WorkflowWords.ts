/**
 * App\Mcp\Tools\Workflow\WorkflowWords: a workflow's trigger and steps in plain words
 * (“Restart shop on web-1”), named from the workspace's machines, monitors and projects.
 */
import { Str } from '@/server/laravel/str';
import { blank } from '@/server/laravel/validation/support';
import type { Workspace } from '@/server/models/Workspace';
import { WorkflowInputs, type InputOptions } from '@/server/support/Workflows/WorkflowInputs';
import { WorkflowSteps } from '@/server/support/Workflows/WorkflowSteps';
import { WorkflowText } from '@/server/support/Workflows/WorkflowText';
import { WorkflowReference } from './WorkflowReference';

export type MachineChoice = InputOptions['machines'][number];

const filled = (value: unknown) => !blank(value);

/** PHP (string) of a scalar rule value. */
const s = (value: unknown): string => (value === null || value === undefined || value === false ? '' : value === true ? '1' : String(value));

/** PHP (int) of a rule value. */
const int = (value: unknown): number => {
    if (typeof value === 'number') return Math.trunc(value);
    if (typeof value === 'boolean') return value ? 1 : 0;
    const m = /^\s*[+-]?\d+/.exec(String(value ?? ''));
    return m ? parseInt(m[0], 10) : 0;
};

export class WorkflowWords {
    static readonly phpClass = 'App\\Mcp\\Tools\\Workflow\\WorkflowWords';

    private static readonly WEEKDAYS: Record<number, string> = { 1: 'Monday', 2: 'Tuesday', 3: 'Wednesday', 4: 'Thursday', 5: 'Friday', 6: 'Saturday', 7: 'Sunday' };

    constructor(readonly options: InputOptions) {}

    static async for(workspace: Workspace): Promise<WorkflowWords> {
        return new WorkflowWords(await WorkflowInputs.options(workspace));
    }

    trigger(rules: Record<string, unknown>): string {
        const event = s(rules.event ?? 'manual');
        const label = WorkflowReference.label(event);
        const has = (key: string) => rules[key] !== undefined && rules[key] !== null && rules[key] !== '';
        const machine = has('machine_id') ? this.machineName(rules.machine_id) : null;

        switch (event) {
            case 'schedule':
                switch (rules.every ?? null) {
                    case 'hour':
                        return 'Every hour at :' + s(rules.at ?? '00:00').substring(3, 5);
                    case 'day':
                        return 'Every day at ' + s(rules.at ?? '03:00') + ' UTC';
                    case 'week':
                        return 'Every week on ' + (WorkflowWords.WEEKDAYS[int(rules.weekday ?? 1)] ?? 'Monday') + ' at ' + s(rules.at ?? '03:00') + ' UTC';
                    default:
                        return 'On a schedule (not set yet)';
                }
            case 'git.push':
                return label + ': ' + (has('branch') ? s(rules.branch) : 'main') + ' of ' + (has('repo') ? s(rules.repo) : 'a repository');
            case 'monitor.down':
            case 'monitor.up':
                return label + ': ' + (has('monitor_id') ? this.monitorName(rules.monitor_id) : 'any monitor');
            case 'deploy.finished': {
                const outcome = rules.outcome ?? 'any';
                return (
                    label +
                    ': ' +
                    (has('service') ? s(rules.service) : 'any app') +
                    ' on ' +
                    (machine ?? 'any machine') +
                    ', when it ' +
                    (outcome === 'succeeded' ? 'succeeds' : outcome === 'failed' ? 'fails' : 'succeeds or fails')
                );
            }
            case 'service.down':
            case 'service.crash_loop':
                return label + ': ' + (has('service') ? this.serviceName(rules.service, rules.machine_id ?? null) : 'any service') + ' on ' + (machine ?? 'any machine');
            case 'machine.offline':
            case 'machine.disk_full':
            case 'backup.failed':
                return label + ': ' + (machine ?? 'any machine');
            default:
                return label;
        }
    }

    step(node: Record<string, unknown>): string {
        const r = (node.rules !== null && typeof node.rules === 'object' ? node.rules : {}) as Record<string, unknown>;
        const service = this.serviceName(r.service ?? null, r.machine_id ?? null);
        const machine = this.machineName(r.machine_id ?? null);
        const kind = node.kind ?? null;

        switch (kind) {
            case 'trigger':
                return this.trigger(r);
            case 'redeploy':
                return (
                    'Deploy the latest ' +
                    ((r.service ?? null) === WorkflowSteps.FROM_TRIGGER ? 'code of the app from the trigger' : filled(r.service ?? null) ? s(r.service) : 'code') +
                    ` on ${machine}`
                );
            case 'release':
                return 'Release ' + (filled(r.repo ?? null) ? s(r.repo) : 'an app') + (filled(r.path ?? null) ? ` to ${s(r.path)}` : '') + ` on ${machine}`;
            case 'restart':
            case 'start':
            case 'stop':
                return WorkflowText.kindLabel(kind as string).replaceAll(' service', '') + ` ${service} on ${machine}`;
            case 'command':
                return 'Run “' + (filled(r.command ?? null) ? s(r.command) : '…') + `” in ${service} on ${machine}`;
            case 'agent':
                return (
                    (s(r.agent ?? 'claude') === 'codex' ? 'Codex' : 'Claude Code') +
                    ' in ' +
                    service +
                    ' on ' +
                    machine +
                    ': “' +
                    (filled(r.prompt ?? null) ? Str.limit(s(r.prompt), 80, '…') : '…') +
                    '”' +
                    (filled(r.repo ?? null) ? ' in ' + s(r.repo) + (r.pull_request ?? false ? ', as a pull request' : '') : '')
                );
            case 'backup':
                return `Back up ${machine}`;
            case 'copy_data':
                return 'Copy data into ' + this.environmentName(r.project ?? null, r.environment ?? null) + ' of ' + this.projectName(r.project ?? null);
            case 'promote':
                return (
                    'Promote ' +
                    this.environmentName(r.project ?? null, r.from ?? null) +
                    ' to ' +
                    this.environmentName(r.project ?? null, r.to ?? null) +
                    ' in ' +
                    this.projectName(r.project ?? null)
                );
            case 'check_monitor':
                return 'Check ' + this.monitorName(r.monitor_id ?? null) + ' is up, for up to ' + s(r.timeout ?? 5) + ' min';
            case 'http':
                return s(r.method ?? 'POST') + ' ' + (filled(r.url ?? null) ? Str.limit(s(r.url).replace(/^https?:\/\//i, ''), 48, '…') : 'a URL');
            case 'n8n': {
                const wait = r.wait ?? 'no';
                return (
                    'Start the n8n workflow ' +
                    (filled(r.workflow_name ?? null) ? '“' + s(r.workflow_name) + '”' : filled(r.workflow ?? null) ? s(r.workflow) : '…') +
                    (wait === 'answer' ? ' and wait for its answer' : wait === 'callback' ? ' and wait for it to call back' : '')
                );
            }
            case 'alert': {
                const to = r.to ?? 'team';
                const emails = filled(r.emails ?? null) ? s(r.emails) : 'someone';
                return 'Email ' + (to === 'emails' ? emails : to === 'both' ? 'the team and ' + emails : 'the team') + ': “' + (filled(r.subject ?? null) ? s(r.subject) : '…') + '”';
            }
            case 'wait':
                return 'Wait ' + s(r.minutes ?? 1) + ' ' + (int(r.minutes ?? 1) === 1 ? 'minute' : 'minutes');
            case 'branch':
                switch (r.condition ?? null) {
                    case 'monitor_up':
                        return 'Is ' + this.monitorName(r.monitor_id ?? null) + ' up?';
                    case 'service_running':
                        return `Is ${service} running on ${machine}?`;
                    case 'disk_below':
                        return `Is ${machine}’s disk under ` + s(r.percent ?? 85) + '%?';
                    case 'time_between':
                        return 'Is it between ' + s(r.from ?? '09:00') + ' and ' + s(r.to ?? '17:00') + ' UTC?';
                    case 'trigger_field':
                        return filled(r.field ?? null) ? `Is ${s(r.field)} “` + s(r.value ?? '') + '”?' : 'Choose what to check';
                    case 'n8n_field':
                        return filled(r.field ?? null) ? `Did n8n send ${s(r.field)} “` + s(r.value ?? '') + '”?' : 'Choose what to check';
                    default:
                        return 'Choose what to check';
                }
            default:
                return s(node.kind ?? 'step');
        }
    }

    machineName(id: unknown): string {
        if (id === WorkflowSteps.FROM_TRIGGER) return 'the machine from the trigger';
        if (id === WorkflowSteps.ALL_MACHINES) return 'every machine';
        return this.machine(id)?.name ?? 'a machine';
    }

    serviceName(key: unknown, machineId: unknown): string {
        if (key === WorkflowSteps.FROM_TRIGGER) return 'the app from the trigger';
        if (!filled(key)) return 'an app';
        for (const service of this.machine(machineId)?.services ?? []) {
            if (service.key === key || service.name === key) return service.name;
        }

        return s(key);
    }

    projectName(id: unknown): string {
        for (const project of this.options.projects ?? []) {
            if (filled(id) && String(project.id) === s(id)) return project.name;
        }

        return 'a project';
    }

    environmentName(project: unknown, id: unknown): string {
        for (const p of this.options.projects ?? []) {
            if (filled(project) && String(p.id) === s(project)) {
                for (const environment of p.environments) {
                    if (filled(id) && String(environment.id) === s(id)) return environment.name;
                }
            }
        }

        return 'an environment';
    }

    monitorName(id: unknown): string {
        for (const monitor of this.options.monitors) {
            if (filled(id) && String(monitor.id) === s(id)) return monitor.name;
        }

        return 'a monitor';
    }

    machine(id: unknown): MachineChoice | null {
        if (!(typeof id === 'number' && Number.isInteger(id)) && !(typeof id === 'string' && /^\d+$/.test(id))) return null;
        for (const machine of this.options.machines) {
            if (String(machine.id) === String(id)) return machine;
        }

        return null;
    }

    monitorIds(): number[] {
        return this.options.monitors.map((m) => int(m.id));
    }
}
