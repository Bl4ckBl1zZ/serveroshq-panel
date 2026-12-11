/**
 * App\Support\Workflows\WorkflowSteps (app/Support/Workflows/WorkflowSteps.php): the kinds of
 * step a workflow has, cleaning a graph the editor (or an API client) sent, and the problems
 * that keep it from being turned on.
 */
import crypto from 'node:crypto';
import { floatval, strval } from '@/server/laravel/php';
import { validateEmailValue } from '@/server/laravel/validation/email';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { Workspace } from '@/server/models/Workspace';
import { validUrl } from '@/server/actions/Machines/CreateJoinCommand';
import { isArr, mbSubstr, round, toInt, toStr } from '@/server/support/Ai/php';
import { N8nStep } from '@/server/support/Integrations/N8n/N8nStep';
import { Environments } from '@/server/support/Projects/Environments';
import { AgentSpec } from './AgentSpec';
import { ReleaseSpec } from './ReleaseSpec';

export type Rules = Record<string, unknown>;

export interface GraphNode {
    id: string;
    kind: string;
    x: number;
    y: number;
    title: string;
    description: string;
    rules: Rules;
    [key: string]: unknown;
}

export interface GraphEdge {
    id: string;
    source: string;
    port: string;
    target: string;
    [key: string]: unknown;
}

export interface Graph {
    nodes: GraphNode[];
    edges: GraphEdge[];
}

/** The longest string each rule keeps; everything else keeps 300 characters. */
function ruleLength(key: string): number {
    switch (key) {
        case 'steps':
            return 6000;
        case 'prompt':
            return AgentSpec.MAX_PROMPT;
        case 'body':
        case 'command':
        case 'message':
        case 'setup':
        case 'check':
            return 2000;
        case 'allow_hosts':
            return 1000;
        default:
            return 300;
    }
}

/** A PHP array key from a value: ints and strings; null for what can't be one. */
function key(value: unknown): string | null {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' && Number.isInteger(value)) return String(value);
    if (typeof value === 'boolean') return value ? '1' : '0';
    return null;
}

/** parse_url($url, PHP_URL_SCHEME) and PHP_URL_HOST, for an absolute URL. */
function schemeAndHost(url: string): [string, string] | null {
    const m = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)/.exec(url);
    if (m === null || m[2] === '') return null;
    return [m[1], m[2]];
}

export class WorkflowSteps {
    static readonly EVENTS = [
        'manual',
        'schedule',
        'webhook',
        'git.push',
        'deploy.finished',
        'service.down',
        'service.crash_loop',
        'monitor.down',
        'monitor.up',
        'machine.offline',
        'machine.disk_full',
        'backup.failed',
    ];

    static readonly PORTS: Record<string, string[]> = {
        trigger: ['out'],
        redeploy: ['out', 'failed'],
        release: ['out', 'failed'],
        restart: ['out', 'failed'],
        start: ['out', 'failed'],
        stop: ['out', 'failed'],
        command: ['out', 'failed'],
        agent: ['out', 'failed'],
        backup: ['out', 'failed'],
        copy_data: ['out', 'failed'],
        promote: ['out', 'failed'],
        check_monitor: ['out', 'failed'],
        http: ['out', 'failed'],
        n8n: ['out', 'failed'],
        alert: ['out'],
        wait: ['out'],
        branch: ['true', 'false'],
    };

    static readonly CONDITIONS = ['monitor_up', 'service_running', 'disk_below', 'time_between', 'trigger_field', 'n8n_field'];
    static readonly FROM_TRIGGER = '@trigger';
    static readonly ALL_MACHINES = '@all';
    static readonly ALERT_TO = ['team', 'emails', 'both'];
    static readonly MAX_EMAILS = 5;
    static readonly MAX_NODES = 60;
    static readonly MAX_EDGES = 120;

    static clean(graph: unknown): Graph {
        const g = isArr(graph) ? graph : {};
        const nodes = new Map<string, GraphNode>();
        const rawNodes = isArr(g.nodes) ? Object.values(g.nodes).slice(0, WorkflowSteps.MAX_NODES) : [];
        for (const node of rawNodes) {
            if (!isArr(node) || typeof node.id !== 'string' || typeof node.kind !== 'string' || !Object.hasOwn(WorkflowSteps.PORTS, node.kind)) {
                continue;
            }
            const id = node.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
            if (id === '' || nodes.has(id)) continue;
            const rules: Rules = {};
            for (const [k, value] of Object.entries(isArr(node.rules) ? node.rules : {})) {
                if (/^[a-z_]{1,32}$/.test(k) && (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) {
                    rules[k] = typeof value === 'string' ? mbSubstr(value, 0, ruleLength(k)) : value;
                }
            }
            nodes.set(id, {
                id,
                kind: node.kind,
                x: Math.trunc(round(Math.max(-20000, Math.min(20000, floatval(node.x ?? 0))))),
                y: Math.trunc(round(Math.max(-20000, Math.min(20000, floatval(node.y ?? 0))))),
                title: mbSubstr(strval(node.title ?? '').trim(), 0, 80),
                description: mbSubstr(strval(node.description ?? '').trim(), 0, 280),
                rules,
            });
        }

        let seenTrigger = false;
        for (const [id, node] of [...nodes]) {
            if (node.kind === 'trigger') {
                if (seenTrigger) nodes.delete(id);
                seenTrigger = true;
            }
        }

        const edges = new Map<string, GraphEdge>();
        const rawEdges = isArr(g.edges) ? Object.values(g.edges).slice(0, WorkflowSteps.MAX_EDGES) : [];
        for (const edge of rawEdges) {
            if (!isArr(edge)) continue;
            const sourceKey = key(edge.source ?? '');
            const targetKey = key(edge.target ?? '');
            const source = sourceKey === null ? undefined : nodes.get(sourceKey);
            const target = targetKey === null ? undefined : nodes.get(targetKey);
            const port = edge.port ?? 'out';
            if (source === undefined || target === undefined || source.id === target.id || target.kind === 'trigger' || typeof port !== 'string' || !WorkflowSteps.PORTS[source.kind].includes(port)) {
                continue;
            }
            const k = `${source.id}:${port}:${target.id}`;
            const cleanId = strval(edge.id ?? '').replace(/[^A-Za-z0-9_-]/g, '');
            edges.set(k, {
                id: (cleanId !== '' && cleanId !== '0' ? cleanId : crypto.createHash('md5').update(k).digest('hex')).slice(0, 64),
                source: source.id,
                port,
                target: target.id,
            });
        }

        return { nodes: [...nodes.values()], edges: [...edges.values()] };
    }

    /** What keeps the graph from running, by node id ('' for the whole graph). */
    static async problems(graph: Graph, workspace: Workspace): Promise<Record<string, string>> {
        const problems: Record<string, string> = {};
        const machines = new Map<number, Machine>((await workspace.machines().get()).map((m) => [m.id, m]));
        const monitors = (await workspace.monitors().pluck<number>('id')).map(Number);
        const projectList = await workspace.projects().get();
        const projects = new Map<number, [Project, ProjectEnvironment[]]>();
        for (const p of projectList) projects.set(p.id, [p, await p.related<ProjectEnvironment[]>('environments')]);
        const n8n = (await workspace.integrations().where('provider', 'n8n').pluck<number>('id')).map(Number);
        const trigger = graph.nodes.find((n) => n.kind === 'trigger') ?? null;
        const event = trigger !== null ? toStr(trigger.rules.event ?? 'manual') : null;

        if (trigger === null) {
            problems[''] = 'Add a trigger: what starts the workflow.';
        } else if (!WorkflowSteps.EVENTS.includes(event as string)) {
            problems[trigger.id] = 'Choose what starts the workflow.';
        }
        if (graph.nodes.length < 2) {
            problems[''] ??= 'Add at least one step after the trigger.';
        }

        const machineFor = (rules: Rules, kind: string): Machine | string | null => {
            const id = rules.machine_id ?? null;
            if (id === WorkflowSteps.ALL_MACHINES) {
                return kind === 'backup' && machines.size > 0 ? WorkflowSteps.ALL_MACHINES : null;
            }
            if (id === WorkflowSteps.FROM_TRIGGER) {
                return ['deploy.finished', 'service.down', 'service.crash_loop', 'machine.offline', 'machine.disk_full', 'backup.failed'].includes(event as string) ? WorkflowSteps.FROM_TRIGGER : null;
            }

            return machines.get(toInt(id)) ?? null;
        };
        const chooseMachine = () => (machines.size === 0 ? 'Connect a machine first.' : 'Choose a machine.');

        for (const node of graph.nodes) {
            const rules = node.rules;
            let problem: string | null = null;
            switch (node.kind) {
                case 'trigger':
                    if (event === 'schedule') {
                        problem = ['hour', 'day', 'week'].includes(rules.every as string) ? null : 'Choose how often it runs.';
                    } else if (event === 'monitor.down' || event === 'monitor.up') {
                        problem = (rules.monitor_id ?? '') === '' || monitors.includes(toInt(rules.monitor_id)) ? null : 'That monitor is gone; choose another.';
                    } else if (event === 'git.push') {
                        if (ReleaseSpec.github(toStr(rules.repo ?? '')) === null) problem = 'Enter the repository, as owner/name.';
                        else if (!ReleaseSpec.validBranch(toStr(rules.branch ?? '') || 'main')) problem = 'That isn’t a branch name.';
                    }
                    break;
                case 'redeploy':
                case 'restart':
                case 'start':
                case 'stop':
                case 'command':
                case 'agent':
                case 'backup':
                    if (machineFor(rules, node.kind) === null) {
                        problem = rules.machine_id === WorkflowSteps.FROM_TRIGGER ? 'This trigger isn’t about a machine; choose one.' : chooseMachine();
                    } else if (node.kind === 'redeploy' && (rules.service ?? '') === '') {
                        problem = 'Choose the app to redeploy. Deploy it once from its page first if it isn’t listed.';
                    } else if (node.kind === 'agent' && (rules.service ?? '') === '') {
                        problem = 'Deploy the Coding agent template to a machine, then choose its container.';
                    } else if (node.kind !== 'backup' && (rules.service ?? '') === '') {
                        problem = 'Choose a service.';
                    } else if (
                        node.kind !== 'backup' &&
                        rules.service === WorkflowSteps.FROM_TRIGGER &&
                        !(node.kind === 'redeploy' ? ['deploy.finished'] : ['service.down', 'service.crash_loop']).includes(event as string)
                    ) {
                        problem = 'This trigger isn’t about a service; choose one.';
                    } else if (node.kind === 'command' && toStr(rules.command ?? '').trim() === '') {
                        problem = 'Write the command to run.';
                    } else if (node.kind === 'agent' && !toStr(rules.service).startsWith('docker:')) {
                        problem = 'Choose the agent’s container, like one from the Coding agent template.';
                    } else if (node.kind === 'agent') {
                        problem = AgentSpec.problem(rules, event);
                    }
                    break;
                case 'release':
                    problem = WorkflowSteps.releaseProblem(rules, machines.get(toInt(rules.machine_id ?? 0)) ?? null);
                    break;
                case 'copy_data': {
                    const [project, environments] = projects.get(toInt(rules.project ?? 0)) ?? [null, []];
                    const environment = environments.find((e) => e.id === toInt(rules.environment ?? 0)) ?? null;
                    if (projects.size === 0) problem = 'Make a project first, from Projects.';
                    else if (project === null) problem = 'Choose a project.';
                    else if (environment === null) problem = 'Choose the environment to copy data into.';
                    else if (environment.source_id === null) problem = 'Choose a copy, like Staging: data comes from the environment it was made from.';
                    break;
                }
                case 'promote': {
                    const [project, environments] = projects.get(toInt(rules.project ?? 0)) ?? [null, []];
                    const from = environments.find((e) => e.id === toInt(rules.from ?? 0)) ?? null;
                    const to = environments.find((e) => e.id === toInt(rules.to ?? 0)) ?? null;
                    if (projects.size === 0) problem = 'Make a project first, from Projects.';
                    else if (project === null) problem = 'Choose a project.';
                    else if (from === null) problem = 'Choose the environment whose code goes out.';
                    else if (to === null) problem = 'Choose the environment it goes to.';
                    else if (from.id === to.id) problem = 'Choose two different environments.';
                    else if (!Environments.related(from, to)) {
                        problem = `${from.name} wasn’t copied from ${to.name}, or the other way round. Choose an environment and the one it was copied from.`;
                    }
                    break;
                }
                case 'check_monitor':
                    problem = monitors.includes(toInt(rules.monitor_id ?? 0)) ? null : 'Choose a monitor.';
                    break;
                case 'http':
                    problem = validUrl(rules.url ?? '') && /^https?:\/\//i.test(toStr(rules.url)) ? null : 'Enter the URL to call.';
                    break;
                case 'n8n':
                    if (n8n.length === 0) problem = 'Connect n8n first, from Integrations.';
                    else if (!n8n.includes(toInt(rules.integration ?? 0))) problem = 'Choose the n8n account.';
                    else if (toStr(rules.workflow ?? '').trim() === '') problem = 'Choose the n8n workflow to start.';
                    else if (!N8nStep.WAITS.includes(rules.wait === undefined || rules.wait === null ? 'no' : (rules.wait as string))) problem = 'Choose whether to wait for n8n.';
                    else if (toStr(rules.body ?? '').trim() !== '' && !WorkflowSteps.jsonArray(toStr(rules.body).replace(/\{\{[^}]*\}\}/g, '0'))) {
                        problem = 'Extra input is a JSON object, like {"reason": "{{trigger}}"}.';
                    }
                    break;
                case 'alert': {
                    const to = rules.to ?? 'team';
                    if (toStr(rules.subject ?? '').trim() === '') problem = 'Write what the alert says.';
                    else if (to !== 'team' && WorkflowSteps.emails(rules.emails ?? null)?.length === 0) problem = 'Add who to email.';
                    else if (to !== 'team' && WorkflowSteps.emails(rules.emails ?? null) === null) problem = 'Up to ' + WorkflowSteps.MAX_EMAILS + ' email addresses, separated by commas.';
                    break;
                }
                case 'wait':
                    problem = toInt(rules.minutes ?? 0) >= 1 && toInt(rules.minutes) <= 1440 ? null : 'Wait between 1 minute and a day.';
                    break;
                case 'branch':
                    if (!WorkflowSteps.CONDITIONS.includes(rules.condition as string)) problem = 'Choose what to check.';
                    else if (rules.condition === 'n8n_field' && !graph.nodes.some((n) => n.kind === 'n8n')) problem = 'Add a Run an n8n workflow step before this check.';
                    break;
            }
            if (problem !== null) {
                problems[node.id] = problem;
            }
        }

        return problems;
    }

    /** is_array(json_decode($json, true)). */
    private static jsonArray(json: string): boolean {
        try {
            const v = JSON.parse(json) as unknown;
            return v !== null && typeof v === 'object';
        } catch {
            return false;
        }
    }

    private static releaseProblem(rules: Rules, machine: Machine | null): string | null {
        const services = isArr(machine?.inventory) ? (machine.inventory as Rules).services : null;
        const managed = (k: string): boolean => {
            for (const s of isArr(services) ? Object.values(services) : []) {
                if (isArr(s) && (s.key ?? null) === k) {
                    return (isArr(s.details) ? s.details.managed : null) === 'true';
                }
            }

            return false;
        };

        if (machine === null) return 'Choose the machine the app runs on.';
        if ((rules.service ?? '') === '') return 'Choose the service the app runs under, like PHP-FPM.';
        if (!managed(toStr(rules.service))) return 'That service isn’t managed by ServerOS; adopt it first.';
        if ([...ReleaseSpec.list(rules.reload ?? ''), ...ReleaseSpec.list(rules.restart ?? '')].some((k) => !managed(k))) return 'A service to reload or restart isn’t managed by ServerOS; adopt it first.';
        if (!ReleaseSpec.MODES.includes((rules.mode ?? 'in_place') as string)) return 'Choose how releases go live.';
        if (ReleaseSpec.atomic(rules) && [...ReleaseSpec.list(rules.shared ?? ''), ...ReleaseSpec.list(rules.trim ?? '')].some((p) => !ReleaseSpec.validInside(p))) {
            return 'Shared and trimmed paths are inside the app, like storage or .env.';
        }
        if (!ReleaseSpec.validPath(toStr(rules.path ?? ''))) return 'Enter the app’s folder, like /var/www/app.';
        if (!ReleaseSpec.validUser(toStr(rules.user ?? '') || ReleaseSpec.DEFAULT_USER)) return 'Enter the user the app runs as. Never root.';
        if (ReleaseSpec.github(toStr(rules.repo ?? '')) === null) return 'Enter the repository, as owner/name.';
        if (!ReleaseSpec.validBranch(toStr(rules.branch ?? '') || 'main')) return 'That isn’t a branch name.';
        if (ReleaseSpec.steps(rules.steps ?? null) === null) return 'Up to ' + ReleaseSpec.MAX_STEPS + ' steps.';
        if ((rules.health_url ?? '') !== '' && !/^https:\/\/[^\s]+$/i.test(toStr(rules.health_url))) return 'The health check should be an https:// address.';

        return null;
    }

    /** The addresses an alert emails; null when there are too many or one isn't an address. */
    static emails(value: unknown): string[] | null {
        const emails = [
            ...new Set(
                toStr(value)
                    .split(/[,;\s]+/)
                    .map((e) => e.trim().replace(/[A-Z]/g, (c) => c.toLowerCase()))
                    .filter((e) => e !== '' && e !== '0'),
            ),
        ];
        if (emails.length > WorkflowSteps.MAX_EMAILS) return null;
        for (const email of emails) {
            if (!validateEmailValue(email, ['filter'])) return null;
        }

        return emails;
    }

    static hasCommand(graph: Graph): boolean {
        return graph.nodes.some((n) => ['command', 'release', 'agent'].includes(n.kind));
    }

    /** The graph with http addresses cut to their host and request bodies hidden. */
    static withoutSecrets<G extends { nodes: unknown[] }>(graph: G): G {
        const nodes = graph.nodes.map((raw) => {
            const node = raw as Record<string, unknown>;
            if (!['http', 'n8n'].includes(node.kind as string)) return raw;
            const rules: Rules = { ...(isArr(node.rules) ? node.rules : {}) };
            const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '') && !(Array.isArray(v) && v.length === 0);
            if (node.kind === 'http' && filled(rules.url)) {
                const parsed = schemeAndHost(toStr(rules.url));
                rules.url = parsed !== null ? parsed[0].toLowerCase() + '://' + parsed[1] + '/…' : '[hidden]';
            }
            if (filled(rules.body)) {
                rules.body = '[hidden]';
            }

            return { ...node, rules };
        });

        return { ...graph, nodes };
    }
}
