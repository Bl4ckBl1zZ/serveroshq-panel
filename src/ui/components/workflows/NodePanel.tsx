/** resources/js/components/workflows/NodePanel.vue */
import { ArrowDown, Plus, Undo2, X } from 'lucide-react';
import { Fragment, useState } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { SolarTrash2 as Trash2 } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import { STEP_GROUPS, STEPS, stepTheme } from './kinds';
import type { Options, StepKind } from './kinds';
import StepSettings from './StepSettings';
import { useEditorState, useWorkflowEditor } from './useWorkflowEditor';
import type { InspectorTab } from './useWorkflowEditor';

const dot: Record<string, string> = {
    info: 'bg-(--wf-faint)',
    success: 'bg-(--ds-green) shadow-[0_0_6px_var(--ds-green)]',
    warning: 'bg-(--ds-amber) shadow-[0_0_6px_var(--ds-amber)]',
    error: 'bg-(--ds-red) shadow-[0_0_6px_var(--ds-red)]',
};

/** Seconds since the epoch (read outside render's purity rules). */
function nowSeconds(): number {
    return Math.floor(Date.now() / 1000);
}

function seconds(a?: number, b?: number): string | null {
    if (!a) return null;
    const s = Math.max(0, (b ?? nowSeconds()) - a);

    return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export default function NodePanel({
    options,
    webhookUrl,
    twoFactor,
    problems,
    onFocus,
    onAppend,
    onRotateWebhook,
}: {
    options: Options;
    webhookUrl: string | null;
    twoFactor: boolean;
    problems: Record<string, string>;
    onFocus: (id: string) => void;
    onAppend: (sourceId: string, kind: StepKind) => void;
    onRotateWebhook: () => void;
}) {
    const editor = useWorkflowEditor();
    const readOnly = useEditorState((s) => s.readOnly);
    const inspector = useEditorState((s) => s.inspector);
    const run = useEditorState((s) => s.run);
    const node = useEditorState((s) => s.nodes.find((n) => n.id === s.inspector?.nodeId));
    const next = useEditorState((s) => s.edges.find((e) => e.source === s.inspector?.nodeId));

    const page = usePage<{ workflow: { id: number }; canManage: boolean; errors: Record<string, string> }>();
    const [rollingBack, setRollingBack] = useState(false);

    function rollBack(): void {
        if (!run || !node) return;
        setRollingBack(true);
        router.post(workspacePath(`/workflows/${page.props.workflow.id}/runs/${run.id}/rollback/${node.id}`), {}, { onFinish: () => setRollingBack(false) });
    }

    const tab = inspector?.tab ?? 'build';
    const step = node ? STEPS[node.kind] : null;

    const tabs: { value: InspectorTab; label: string }[] = [
        { value: 'build', label: trans('Build') },
        { value: 'status', label: trans('Status') },
        { value: 'logs', label: trans('Logs') },
    ];

    function setTab(value: InspectorTab): void {
        const current = editor.getState().inspector;
        if (current) editor.set({ inspector: { ...current, tab: value } });
    }

    function close(): void {
        editor.set({ inspector: null });
    }

    function goNext(): void {
        const target = next?.target;
        if (!target) return;
        editor.openInspector(target);
        onFocus(target);
    }

    const runStep = node ? run?.steps[node.id] : undefined;

    const statusLabel = (() => {
        if (!run) return trans('Not run yet in what you’re looking at');
        const labels: Record<string, string> = {
            running: trans('Running now'),
            waiting: trans('Waiting'),
            succeeded: trans('Done'),
            failed: trans('Failed'),
            cancelled: trans('Cancelled'),
            pending: trans('Queued'),
        };

        return labels[runStep?.state ?? ''] ?? trans('Skipped in this run');
    })();

    const [scope, setScope] = useState<'step' | 'all'>('step');
    const logs = [...(run?.logs ?? [])].reverse().filter((l) => scope === 'all' || l.node === node?.id);

    const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    if (!inspector || !node || !step) return null;
    const StepIcon = step.icon;

    return (
        <aside
            aria-label={`${step.label} settings`}
            data-canvas-overlay
            className="wf-inspector absolute top-5 right-5 z-30 flex max-h-[calc(100%-110px)] min-h-[260px] w-[min(440px,calc(100%-40px))] flex-col overflow-clip rounded-[14px] border-[0.5px] border-edge-field bg-[#fafafa] text-fg-primary shadow-[0_10px_24px_-6px_rgb(0_0_0/0.45),0_1px_2px_rgb(0_0_0/0.5)] dark:bg-[#171717]"
            style={stepTheme(node.kind)}
            onPointerDown={(e) => e.stopPropagation()}
        >
            <div className="flex shrink-0 items-center justify-between gap-3 px-[18px] py-3.5">
                <div className="wf-segments" role="group" aria-label={trans('Step panels')}>
                    {tabs.map((t) => (
                        <button key={t.value} type="button" aria-pressed={tab === t.value} onClick={() => setTab(t.value)}>
                            {t.label}
                        </button>
                    ))}
                </div>
                <button
                    type="button"
                    className="flex size-8 cursor-pointer items-center justify-center rounded-[8px] text-(--wf-muted) hover:bg-(--wf-hover) hover:text-(--wf-text)"
                    aria-label={trans('Close step panel')}
                    onClick={close}
                >
                    <X className="size-4" />
                </button>
            </div>

            <div className="wf-divider" />
            <div key={`${node.id}-${tab}`} className="min-h-0 flex-1 overflow-y-auto px-5 py-[18px]">
                {tab === 'build' ? (
                    <div className="flex flex-col gap-4">
                        <div className="flex items-center gap-2.5">
                            <StepIcon className="wf-tone size-[18px]" strokeWidth={2} />
                            <span className="text-[15px]/6 font-[550] text-(--wf-text)">{step.label}</span>
                        </div>
                        {problems[node.id] ? <p className="rounded-[10px] bg-(--ds-amber)/10 px-3 py-2 text-[12.5px]/5 text-(--ds-amber) ring-1 ring-(--ds-amber)/25">{problems[node.id]}</p> : null}
                        <label className="flex flex-col gap-1.5">
                            <span className="text-[12px]/5 font-[550] text-(--wf-muted)">{trans('Name')}</span>
                            <input
                                className="wf-field h-9 w-full px-3 text-[13px]/5"
                                value={node.title}
                                disabled={readOnly}
                                maxLength={80}
                                onFocus={() => editor.checkpoint()}
                                onChange={(e) => editor.updateNode(node.id, { title: e.target.value })}
                            />
                        </label>
                        <label className="flex flex-col gap-1.5">
                            <span className="text-[12px]/5 font-[550] text-(--wf-muted)">{trans('Description')}</span>
                            <textarea
                                className="wf-field min-h-16 w-full px-3 py-2 text-[13px]/5"
                                value={node.description}
                                disabled={readOnly}
                                maxLength={280}
                                placeholder="What this step is for"
                                onFocus={() => editor.checkpoint()}
                                onChange={(e) => editor.updateNode(node.id, { description: e.target.value })}
                            />
                        </label>
                        <div className="wf-divider -mx-5" />
                        <StepSettings node={node} options={options} webhookUrl={webhookUrl} twoFactor={twoFactor} onRotateWebhook={onRotateWebhook} />
                    </div>
                ) : tab === 'status' ? (
                    <div className="flex flex-col gap-4">
                        <div className="wf-card-soft flex items-center gap-3 px-3.5 py-3">
                            <span className="relative flex size-2.5 shrink-0">
                                {['running', 'waiting'].includes(runStep?.state ?? '') ? <span className="absolute inset-0 animate-ping rounded-full bg-(--wf-tone) opacity-60 motion-reduce:hidden" /> : null}
                                <span
                                    className={cn(
                                        'relative size-2.5 rounded-full',
                                        runStep?.state === 'failed' && 'bg-(--ds-red)',
                                        runStep && runStep.state !== 'failed' && 'bg-(--wf-tone) shadow-[0_0_8px_var(--wf-tone)]',
                                        !runStep && 'bg-(--wf-faint)',
                                    )}
                                />
                            </span>
                            <div className="flex min-w-0 flex-1 flex-col">
                                <span className="text-[14px]/5 font-[550] text-(--wf-text)">{statusLabel}</span>
                                {runStep?.message ? <span className="text-[12.5px]/5 text-(--wf-muted)">{runStep.message}</span> : null}
                            </div>
                        </div>
                        {node.kind === 'agent' && runStep?.isolation ? (
                            <div className="flex flex-col gap-1 text-[12.5px]/5 text-(--wf-muted)">
                                <span>
                                    {runStep.isolation === 'container'
                                        ? trans('Ran in a fresh container that could reach only the hosts it was allowed.')
                                        : trans('Ran in the shared Coding agent container. Update the ServerOS daemon on the machine to give each run a fresh container.')}
                                </span>
                                {runStep.blocked?.length ? (
                                    <span className="text-(--ds-amber)">{trans('Blocked: :hosts. Add them under Also allow to let the next run reach them.', { hosts: runStep.blocked.join(', ') })}</span>
                                ) : null}
                            </div>
                        ) : null}
                        {node.kind === 'release' && runStep?.rollbackTo && page.props.canManage ? (
                            <div className="flex flex-col gap-1.5">
                                <button type="button" className="wf-button self-start" disabled={rollingBack || runStep.rolledBack} onClick={rollBack}>
                                    <Undo2 className="size-3.5" />
                                    {runStep.rolledBack ? trans('Rolled back') : trans('Roll back to :commit', { commit: runStep.rollbackTo.slice(0, 7) })}
                                </button>
                                {page.props.errors.rollback ? (
                                    <span className="text-[12px]/4 text-(--ds-red)">{page.props.errors.rollback}</span>
                                ) : (
                                    <span className="text-[12px]/4 text-(--wf-faint)">{trans('Switches the app back to the release before this one, still kept beside it. Database changes stay as they are.')}</span>
                                )}
                            </div>
                        ) : null}
                        {runStep?.startedAt ? (
                            <div className="grid grid-cols-2 gap-2">
                                <div className="wf-card-soft flex flex-col gap-1 px-3.5 py-3">
                                    <span className="text-[12px]/4 font-[550] text-(--wf-muted)">{trans('Started')}</span>
                                    <span className="text-[15px]/6 text-(--wf-text) tabular-nums">{time.format(runStep.startedAt * 1000)}</span>
                                </div>
                                <div className="wf-card-soft flex flex-col gap-1 px-3.5 py-3">
                                    <span className="text-[12px]/4 font-[550] text-(--wf-muted)">{trans('Took')}</span>
                                    <span className="text-[15px]/6 text-(--wf-text) tabular-nums">{seconds(runStep.startedAt, runStep.finishedAt)}</span>
                                </div>
                            </div>
                        ) : null}
                        {!run ? <p className="text-[12.5px]/5 text-(--wf-faint)">{' ' + trans('Press Run to try the workflow, or open a run from the Runs list to see what each step did.') + ' '}</p> : null}
                    </div>
                ) : (
                    <div className="flex flex-col gap-3">
                        <div className="flex items-center justify-between">
                            <div className="wf-segments" role="group" aria-label={trans('Which logs')}>
                                <button type="button" aria-pressed={scope === 'step'} onClick={() => setScope('step')}>
                                    {' ' + trans('This step') + ' '}
                                </button>
                                <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
                                    {' ' + trans('All steps') + ' '}
                                </button>
                            </div>
                            <span className="text-[12px]/4 text-(--wf-faint) tabular-nums">
                                {logs.length} {logs.length === 1 ? trans('entry') : trans('entries')}
                            </span>
                        </div>
                        {logs.length ? (
                            <ol className="wf-card-soft flex flex-col overflow-hidden">
                                {logs.map((log, i) => (
                                    <li key={`${log.t}-${i}`} className="flex items-start gap-3 border-b border-(--wf-line) px-3.5 py-2.5 last:border-b-0">
                                        <span className={cn('mt-[7px] size-1.5 shrink-0 rounded-full', dot[log.level])} />
                                        <span className="min-w-0 flex-1 text-[13px]/5 break-words text-(--wf-text)/85">{log.message}</span>
                                        <span className="shrink-0 text-[12px]/5 text-(--wf-faint) tabular-nums">{time.format(log.t)}</span>
                                    </li>
                                ))}
                            </ol>
                        ) : (
                            <div className="wf-card-soft flex flex-col items-center px-6 py-9 text-center">
                                <span className="text-[14px]/5 font-[550] text-(--wf-text)">{trans('No logs yet')}</span>
                                <span className="mt-1.5 max-w-[24em] text-[13px]/5 text-balance text-(--wf-muted)">{' ' + trans('Run the workflow, or open a past run, to see what each step did.') + ' '}</span>
                            </div>
                        )}
                    </div>
                )}
            </div>

            {!readOnly ? (
                <>
                    <div className="wf-divider" />
                    <div className="flex shrink-0 items-center gap-2 px-[18px] py-4">
                        {node.kind !== 'trigger' ? (
                            <button
                                type="button"
                                className="dash-button dash-button--secondary dash-button--icon shrink-0"
                                aria-label={trans('Delete step')}
                                title={trans('Delete step')}
                                onClick={() => editor.removeNode(node.id)}
                            >
                                <Trash2 className="size-4" />
                            </button>
                        ) : null}
                        {next ? (
                            <button type="button" className="dash-button dash-button--secondary grow" onClick={goNext}>
                                <ArrowDown className="size-4" /> {trans('Next step') + ' '}
                            </button>
                        ) : (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button type="button" className="dash-button dash-button--secondary grow">
                                        <Plus className="size-4" />
                                        {trans('Add next step') + ' '}
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent side="top" align="center" className="ds-modal max-h-96 w-72 overflow-y-auto font-ui">
                                    {STEP_GROUPS.map((group) => (
                                        <Fragment key={group.label}>
                                            <DropdownMenuLabel className="text-[11px] tracking-wide text-(--ds-text-muted) uppercase">{group.label}</DropdownMenuLabel>
                                            {group.kinds.map((kind) => {
                                                const Icon = STEPS[kind].icon;

                                                return (
                                                    <DropdownMenuItem key={kind} style={stepTheme(kind)} onSelect={() => onAppend(node.id, kind)}>
                                                        <Icon className="wf-tone size-4" />
                                                        {STEPS[kind].label}
                                                    </DropdownMenuItem>
                                                );
                                            })}
                                        </Fragment>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )}
                    </div>
                </>
            ) : null}
        </aside>
    );
}
