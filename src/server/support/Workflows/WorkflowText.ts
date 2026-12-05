/**
 * App\Support\Workflows\WorkflowText (app/Support/Workflows/WorkflowText.php): {{placeholders}}
 * in a step's words ({{trigger}}, {{machine}}, {{data.field}}, {{agent.summary}}, {{n8n.field}}),
 * filled in from the run, and safely for a shell command.
 */
import { phpJsonEncode } from '@/server/casts/WorkflowGraph';
import { dataGet, rawurlencode } from '@/server/httpClient/php';
import type { Workflow } from '@/server/models/Workflow';
import type { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { isArr } from '@/server/support/Ai/php';

type Lookup = (key: string) => string;

const PLACEHOLDER = /\{\{\s*([a-z_][a-z0-9_]*(?:\.[A-Za-z0-9_.-]+)?)\s*\}\}/g;

/** (string) of a scalar, PHP-style. */
function scalar(value: unknown): string {
    if (value === true) return '1';
    if (value === false) return '';
    return String(value);
}

/** The steps of the run's nodes of one kind that finished, oldest first (sortBy finishedAt, then last()). */
function finished(run: WorkflowRun, kind: string, extra: (step: Record<string, unknown>) => boolean = () => true): Record<string, unknown>[] {
    const nodes = isArr(run.graph) && isArr(run.graph.nodes) ? Object.values(run.graph.nodes) : [];
    const ids = new Set(nodes.filter((n) => isArr(n) && n.kind === kind).map((n) => String((n as Record<string, unknown>).id)));
    const steps = Object.entries(isArr(run.steps) ? run.steps : {})
        .filter(([id, step]) => ids.has(id) && isArr(step) && step.finishedAt !== undefined && step.finishedAt !== null && extra(step))
        .map(([, step]) => step as Record<string, unknown>);

    return steps
        .map((step, i) => [step, i] as const)
        .sort((a, b) => {
            const x = a[0].finishedAt as number;
            const y = b[0].finishedAt as number;
            return x < y ? -1 : x > y ? 1 : a[1] - b[1];
        })
        .map(([step]) => step);
}

export class WorkflowText {
    static async render(text: string, run: WorkflowRun, encode = false): Promise<string> {
        const lookup = await WorkflowText.lookup(run);

        return text.replace(PLACEHOLDER, (_m, key: string) => {
            const value = lookup(key);

            return encode ? rawurlencode(value) : value;
        });
    }

    /** The command with each placeholder as a shell variable, and the variables' values. */
    static async shell(text: string, run: WorkflowRun): Promise<[string, Record<string, string>]> {
        const lookup = await WorkflowText.lookup(run);
        const at = new Map<number, [number, string]>();
        for (const m of text.matchAll(PLACEHOLDER)) {
            at.set(m.index, [m[0].length, m[1]]);
        }

        const env: Record<string, string> = {};
        const names: Record<string, string> = Object.create(null);
        let out = '';
        let state: string | null = null;
        const length = text.length;
        for (let i = 0; i < length; i++) {
            const found = at.get(i);
            if (found !== undefined) {
                const [size, key] = found;
                if (names[key] === undefined) {
                    names[key] = 'SERVEROS_V' + (Object.keys(names).length + 1);
                    env[names[key]] = lookup(key);
                }
                out += state === "'" ? `'"\${${names[key]}}"'` : `\${${names[key]}}`;
                i += size - 1;
                continue;
            }
            const c = text[i];
            out += c;
            if (state === '#') {
                state = c === '\n' ? null : state;
            } else if (state === "'") {
                state = c === "'" ? null : state;
            } else if (c === '\\' && i + 1 < length && !at.has(i + 1)) {
                out += text[++i];
            } else if (state === '"') {
                state = c === '"' ? null : state;
            } else if (c === "'" || c === '"') {
                state = c;
            } else if (c === '#' && (i === 0 || ' \t\n;&|('.includes(text[i - 1]))) {
                state = '#';
            }
        }

        return [out, env];
    }

    private static async lookup(run: WorkflowRun): Promise<Lookup> {
        const trigger = (run.trigger ?? {}) as Record<string, unknown>;
        const data = (isArr(trigger.data) ? trigger.data : {}) as Record<string, unknown>;
        const workflow = await run.related<Workflow>('workflow');
        const workspace = await workflow.related<Workspace>('workspace');
        const values: Record<string, unknown> = {
            workflow: workflow.name,
            trigger: trigger.summary ?? '',
            machine: data.machine === undefined || data.machine === null ? '' : scalar(data.machine),
            service: data.service === undefined || data.service === null ? '' : scalar(data.service),
            run_url: workspace.url(`/workflows/${workflow.id}?run=${run.id}`),
        };
        const agent = WorkflowText.lastAgent(run);
        values['agent.summary'] = agent.summary ?? '';
        values['agent.pr'] = agent.pr ?? '';

        const n8n = () => WorkflowText.lastN8nResponse(run);

        return (key: string): string => {
            let value: unknown;
            if (key.startsWith('data.')) value = dataGet(data, key.slice(5));
            else if (key === 'n8n') value = n8n();
            else if (key.startsWith('n8n.')) value = dataGet(n8n(), key.slice(4));
            else value = Object.hasOwn(values, key) ? values[key] : null;
            if (value === null || value === undefined) return '';

            return typeof value === 'object' ? phpJsonEncode(value) : scalar(value);
        };
    }

    /** What the latest finished n8n step got back from n8n. */
    static lastN8nResponse(run: WorkflowRun): unknown {
        const steps = finished(run, 'n8n', (step) => Object.hasOwn(step, 'response'));

        return steps.at(-1)?.response ?? null;
    }

    private static lastAgent(run: WorkflowRun): { summary?: string; pr?: string | null } {
        return (finished(run, 'agent').at(-1) ?? {}) as { summary?: string; pr?: string | null };
    }

    static kindLabel(kind: string): string {
        return (
            (
                {
                    trigger: 'Trigger',
                    redeploy: 'Redeploy',
                    release: 'Release app',
                    restart: 'Restart service',
                    start: 'Start service',
                    stop: 'Stop service',
                    command: 'Run command',
                    agent: 'Run agent',
                    backup: 'Back up',
                    copy_data: 'Copy data',
                    promote: 'Promote',
                    check_monitor: 'Check monitor',
                    http: 'HTTP request',
                    n8n: 'Run n8n workflow',
                    alert: 'Send alert',
                    wait: 'Wait',
                    branch: 'If',
                } as Record<string, string>
            )[kind] ?? kind
        );
    }
}
