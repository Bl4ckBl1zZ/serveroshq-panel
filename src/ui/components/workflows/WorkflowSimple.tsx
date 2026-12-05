/** resources/js/components/workflows/WorkflowSimple.vue */
import { useState } from 'react';
import { trans } from '@/ui/lib/i18n';
import { SolarTrash2 as Trash2 } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { EVENTS, FROM_TRIGGER, STEPS, environmentName, projectName } from './kinds';
import type { Options, PortId, StepKind, WorkflowEdge, WorkflowNode } from './kinds';
import SimpleAddMenu from './SimpleAddMenu';
import SimpleChain from './SimpleChain';
import { SimpleProvider } from './simple';
import type { SimpleContext, SimpleStep } from './simple';
import { useEditorState, useWorkflowEditor } from './useWorkflowEditor';
import type { WorkflowEditor } from './useWorkflowEditor';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

const mainPort = (node: WorkflowNode): PortId => (node.kind === 'branch' ? 'true' : 'out');

/** Runs several editor changes as one undo step: the history keeps only the graph from before them. */
export function asOneStep(editor: Pick<WorkflowEditor, 'getState' | 'set' | 'snapshot'>, change: () => void): void {
    const past = editor.getState().past;
    const before = editor.snapshot();
    change();
    const after = editor.getState().past;
    if (after === past) return;
    editor.set({ past: [...past, before].slice(-Math.min(past.length + 1, after.length)) });
}

/** Adds a step after `from` on `port`, and links it to the step that was there. */
export function insertStep(editor: WorkflowEditor, node: WorkflowNode, from: string, port: PortId): void {
    const next = editor.getState().edges.find((e) => e.source === from && e.port === port)?.target;
    asOneStep(editor, () => {
        editor.addNode(node, { source: from, port });
        if (next) editor.connect(node.id, mainPort(node), next);
    });
}

/** Removes a step and links what came before it to what came after. */
export function removeStep(editor: WorkflowEditor, node: WorkflowNode): void {
    const state = editor.getState();
    const into = state.edges.filter((e) => e.target === node.id);
    const after = state.edges.find((e) => e.source === node.id && e.port === mainPort(node))?.target;
    asOneStep(editor, () => {
        editor.removeNode(node.id);
        if (after) {
            for (const e of into) editor.connect(e.source, e.port, after);
        }
    });
}

function layoutOf(nodes: WorkflowNode[], edges: WorkflowEdge[]): { main: SimpleStep[]; loose: WorkflowNode[] } {
    const sideLabel: Partial<Record<PortId, string>> = {
        failed: trans('If it fails'),
        true: trans('If yes'),
        false: trans('If not'),
    };
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const seen = new Set<string>();
    const targets = (id: string, port: PortId) =>
        edges
            .filter((e) => e.source === id && e.port === port)
            .map((e) => byId.get(e.target))
            .filter((n): n is WorkflowNode => n !== undefined);

    function chain(start: WorkflowNode | undefined): { steps: SimpleStep[]; jump: WorkflowNode | null } {
        const steps: SimpleStep[] = [];
        let node = start;
        while (node) {
            if (seen.has(node.id)) {
                return { steps, jump: node };
            }
            seen.add(node.id);
            const step: SimpleStep = { node, sides: [], jump: null };
            steps.push(step);

            const split = node.kind === 'branch';
            for (const port of STEPS[node.kind].ports) {
                if (port === mainPort(node) && !split) continue;
                const next = targets(node.id, port);
                const c = next[0] ? chain(next[0]) : { steps: [], jump: null };
                step.sides.push({ port, label: sideLabel[port] ?? port, chain: c.steps, jump: c.jump, from: node.id, parallel: false });
            }
            if (split) break;
            const main = targets(node.id, mainPort(node));
            for (const extra of main.slice(1)) {
                const c = chain(extra);
                step.sides.push({ port: mainPort(node), label: trans('At the same time'), chain: c.steps, jump: c.jump, from: node.id, parallel: true });
            }
            const nextNode = main[0];
            if (nextNode && seen.has(nextNode.id)) {
                step.jump = nextNode;

                break;
            }
            node = nextNode;
        }

        return { steps, jump: null };
    }

    const trigger = nodes.find((n) => n.kind === 'trigger');
    const main = chain(trigger).steps;
    const loose = nodes.filter((n) => !seen.has(n.id));

    return { main, loose };
}

export default function WorkflowSimple({
    options,
    webhookUrl,
    twoFactor,
    problems,
    onRotateWebhook,
}: {
    options: Options;
    webhookUrl: string | null;
    twoFactor: boolean;
    problems: Record<string, string>;
    onRotateWebhook: () => void;
}) {
    const editor = useWorkflowEditor();
    const readOnly = useEditorState((s) => s.readOnly);
    const nodes = useEditorState((s) => s.nodes);
    const edges = useEditorState((s) => s.edges);
    const run = useEditorState((s) => s.run);

    const layout = layoutOf(nodes, edges);

    const machineName = (id: unknown): string =>
        id === FROM_TRIGGER ? trans('the machine from the trigger') : id === '@all' ? trans('every machine') : (options.machines.find((m) => String(m.id) === String(id))?.name ?? 'a machine');

    function serviceName(node: WorkflowNode): string {
        const key = node.rules.service;
        if (key === FROM_TRIGGER) return trans('the app from the trigger');
        if (!key) return trans('an app');
        const machine = options.machines.find((m) => String(m.id) === String(node.rules.machine_id));

        return machine?.services.find((s) => s.key === key)?.name ?? String(key);
    }

    const monitorName = (id: unknown): string => options.monitors.find((m) => String(m.id) === String(id))?.name ?? 'a monitor';

    function detail(node: WorkflowNode): string {
        const r = node.rules;
        switch (node.kind) {
            case 'trigger': {
                const event = EVENTS.find((e) => e.id === (r.event ?? 'manual'));
                if (r.event === 'schedule') {
                    return r.every === 'hour'
                        ? trans('Every hour at :minute', { minute: ':' + String(r.at ?? '00:00').slice(3) })
                        : r.every === 'week'
                          ? trans('Every week at :time UTC', { time: String(r.at ?? '03:00') })
                          : trans('Every day at :time UTC', { time: String(r.at ?? '03:00') });
                }
                if (r.event === 'git.push' && r.repo) {
                    return trans('Push to :branch of :repo', { branch: String(r.branch || 'main'), repo: String(r.repo) });
                }
                if (r.event === 'monitor.down' || r.event === 'monitor.up') {
                    return `${event?.label ?? ''}: ${r.monitor_id ? monitorName(r.monitor_id) : trans('any monitor')}`;
                }

                return event?.description ?? '';
            }
            case 'redeploy':
                return r.service === FROM_TRIGGER
                    ? trans('Deploy the latest code of the app from the trigger on :machine', { machine: machineName(r.machine_id) })
                    : r.service
                      ? trans('Deploy the latest :service on :machine', { service: String(r.service), machine: machineName(r.machine_id) })
                      : trans('Deploy the latest code on :machine', { machine: machineName(r.machine_id) });
            case 'release':
                return r.repo && r.path
                    ? trans('Release :repo to :path on :machine', { repo: String(r.repo), path: String(r.path), machine: machineName(r.machine_id) })
                    : trans('Release an app on :machine', { machine: machineName(r.machine_id) });
            case 'restart':
            case 'start':
            case 'stop':
                return trans(':action :service on :machine', {
                    action: STEPS[node.kind].label.replace(' service', ''),
                    service: serviceName(node),
                    machine: machineName(r.machine_id),
                });
            case 'command':
                return trans('Run “:command” in :service', { command: String(r.command || '…'), service: serviceName(node) });
            case 'agent':
                return trans(':agent: “:prompt”', { agent: r.agent === 'codex' ? 'Codex' : 'Claude Code', prompt: String(r.prompt || '…').slice(0, 80) });
            case 'backup':
                return trans('Back up :machineName', { machineName: String(machineName(r.machine_id)) });
            case 'copy_data':
                return trans('Copy data into :environment of :project', {
                    environment: environmentName(options, r.project, r.environment) ?? trans('an environment'),
                    project: projectName(options, r.project) ?? trans('a project'),
                });
            case 'promote':
                return trans('Promote :from to :to', {
                    from: environmentName(options, r.project, r.from) ?? trans('an environment'),
                    to: environmentName(options, r.project, r.to) ?? trans('another'),
                });
            case 'check_monitor':
                return trans('Check :monitorName is up, for up to :value min', { monitorName: String(monitorName(r.monitor_id)), value: String(r.timeout ?? 5) });
            case 'http':
                return `${r.method ?? 'POST'} ${
                    r.url
                        ? String(r.url)
                              .replace(/^https?:\/\//, '')
                              .slice(0, 48)
                        : 'a URL'
                }`;
            case 'n8n':
                return trans('Start :name in n8n', { name: String(r.workflow_name || trans('an n8n workflow')) });
            case 'alert': {
                const to = r.to === 'emails' ? String(r.emails || 'someone') : r.to === 'both' ? trans('the team and :emails', { emails: String(r.emails || trans('someone')) }) : trans('the team');

                return trans('Email :to: “:subject”', { to, subject: String(r.subject || '…') });
            }
            case 'wait':
                return Number(r.minutes ?? 1) === 1 ? trans('Wait 1 minute') : trans('Wait :count minutes', { count: String(r.minutes ?? 1) });
            case 'branch':
                switch (r.condition) {
                    case 'monitor_up':
                        return trans('Is :monitorName up?', { monitorName: String(monitorName(r.monitor_id)) });
                    case 'service_running':
                        return trans('Is :serviceName running?', { serviceName: String(serviceName(node)) });
                    case 'disk_below':
                        return trans('Is :machineName’s disk under :value%?', { machineName: String(machineName(r.machine_id)), value: String(r.percent ?? 85) });
                    case 'time_between':
                        return trans('Is it between :from and :to UTC?', { from: String(r.from ?? '09:00'), to: String(r.to ?? '17:00') });
                    case 'trigger_field':
                        return r.field ? trans('Is :field “:value”?', { field: String(r.field), value: String(r.value ?? '') }) : trans('Choose what to check');
                    case 'n8n_field':
                        return r.field ? trans('Did n8n send :field “:value”?', { field: String(r.field), value: String(r.value ?? '') }) : trans('Choose what to check');
                    default:
                        return trans('Choose what to check');
                }
        }
    }

    const [open, setOpen] = useState<string | null>(() => {
        const all = editor.getState().nodes;

        return Object.keys(problems)[0] ?? (all.length <= 1 ? (all[0]?.id ?? null) : null);
    });

    function add(kind: StepKind, from: string, port: PortId): void {
        const state = editor.getState();
        const parent = state.nodes.find((n) => n.id === from);
        if (!parent) return;
        const side = port !== mainPort(parent);
        const node = editor.createNode(kind, parent.x + (side ? 260 : 0), parent.y + 200);
        insertStep(editor, node, from, port);
        setOpen(node.id);
    }

    function remove(node: WorkflowNode): void {
        removeStep(editor, node);
        setOpen((o) => (o === node.id ? null : o));
    }

    const context: SimpleContext = {
        open,
        toggle: (id) => setOpen((o) => (o === id ? null : id)),
        add,
        remove,
        detail,
        mainPort,
        runStep: (id) => run?.steps[id] ?? null,
        problems: () => problems,
        options: () => options,
        webhookUrl: () => webhookUrl,
        twoFactor: () => twoFactor,
        rotateWebhook: () => onRotateWebhook(),
    };

    const last = layout.main.at(-1);

    return (
        <SimpleProvider value={context}>
            <div className="wf-root min-h-0 flex-1 overflow-y-auto">
                <div className="mx-auto flex max-w-2xl flex-col px-4 py-6 sm:px-6">
                    <SimpleChain steps={layout.main} depth={0} />

                    {!readOnly && last && last.node.kind !== 'branch' ? (
                        <>
                            <div className="ml-[27px] h-5 w-px bg-(--ds-border-strong)" aria-hidden="true" />
                            <SimpleAddMenu prominent label={layout.main.length === 1 ? trans('Add the first step') : trans('Add a step')} onPick={(kind) => add(kind, last.node.id, mainPort(last.node))} />
                        </>
                    ) : null}

                    {layout.loose.length ? (
                        <div className="mt-8 flex flex-col gap-2">
                            <p className="text-[12.5px]/5 text-(--ds-text-muted)">{' ' + trans('Not connected, so these never run. Connect them in Power mode, or remove them.') + ' '}</p>
                            {layout.loose.map((node) => {
                                const Icon = STEPS[node.kind].icon;

                                return (
                                    <div key={node.id} className="ds-tile flex items-center gap-3 px-3.5 py-2.5 text-[13px]/5">
                                        <Icon className="size-4 text-(--ds-text-muted)" />
                                        <span className="min-w-0 grow truncate">{node.title || STEPS[node.kind].title}</span>
                                        {!readOnly && node.kind !== 'trigger' ? (
                                            <button
                                                type="button"
                                                className={cn('cursor-pointer rounded p-1 text-(--ds-text-muted) hover:text-(--ds-red)', focusRing)}
                                                aria-label={trans('Remove :title', { title: String(node.title) })}
                                                onClick={() => editor.removeNode(node.id)}
                                            >
                                                <Trash2 className="size-3.5" />
                                            </button>
                                        ) : null}
                                    </div>
                                );
                            })}
                        </div>
                    ) : null}
                </div>
            </div>
        </SimpleProvider>
    );
}
