/** resources/js/pages/workspace/WorkflowEditor.vue */
import { Ellipsis } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { SelectMenu } from '@/ui/components/ui/select';
import AgentRunPanel from '@/ui/components/workflows/AgentRunPanel';
import type { AgentRun, Graph, Options, Run } from '@/ui/components/workflows/kinds';
import { WorkflowEditorProvider, createWorkflowEditor } from '@/ui/components/workflows/useWorkflowEditor';
import WorkflowCanvas from '@/ui/components/workflows/WorkflowCanvas';
import type { WorkflowCanvasHandle } from '@/ui/components/workflows/WorkflowCanvas';
import WorkflowSimple from '@/ui/components/workflows/WorkflowSimple';
import { useUpgradeLink } from '@/ui/composables/useUpgradeLink';
import { useMounted, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import workflowsRoutes from '@/ui/routes/workspace/workflows';
import type { Workspace } from '@/ui/types';

type RunSummary = {
    id: number;
    state: Run['state'];
    agent: string | null;
    trigger: string;
    kind: string;
    user: string | null;
    startedAt: string;
    seconds: number;
};

type FullRun = Run & { graph: Graph };

type AgentAccessLevel = 'off' | 'ask' | 'auto';

type Props = {
    workspace: Workspace;
    workflow: {
        id: number;
        name: string;
        description: string | null;
        enabled: boolean;
        agentAccess: AgentAccessLevel;
        agentCeiling: AgentAccessLevel;
        destructive: string[];
        trigger: string;
        graph: Graph;
        webhookUrl: string | null;
        nextRunAt: string | null;
        runAs: string | null;
        updatedAt: string | null;
    };
    problems: Record<string, string>;
    options: Options;
    runs: RunSummary[];
    run: FullRun | null;
    lastRun: FullRun | null;
    waiting: number[];
    canManage: boolean;
    planAllows: boolean;
    twoFactor: boolean;
};

const VIEW_KEY = 'serveros:workflow-view';

/** The clock, read outside render's purity rules. */
function clock(): number {
    return Date.now();
}

function took(seconds: number): string {
    return seconds < 60 ? trans(':count s', { count: String(seconds) }) : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function when(iso: string): string {
    const d = new Date(iso);
    const today = new Date(clock()).toDateString() === d.toDateString();

    return d.toLocaleString(undefined, today ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const segmentTone: Record<string, string> = {
    succeeded: 'bg-status-live shadow-[0_0_4px_rgb(62_196_109/0.35)]',
    failed: 'bg-status-down',
    running: 'bg-status-deploying animate-pulse',
    waiting: 'bg-status-pending',
};

/** While a run is on the canvas, the editor holds that run's graph: keep the saved one. */
export function graphToSave(viewingRun: boolean, current: () => Graph, saved: Graph): Graph {
    return viewingRun ? saved : current();
}

const dockButton =
    'flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] px-3 text-[13px]/5 font-medium tracking-[-0.01em] whitespace-nowrap focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:cursor-default disabled:opacity-40';
const dockPrimary = `${dockButton} border-[0.5px] border-[#dcdcdc] bg-[#f4f4f4] text-fg-primary shadow-[0_1px_2px_rgb(0_0_0/0.15)] hover:bg-white dark:border-[#363636] dark:bg-[#242424] dark:shadow-[0_1px_2px_rgb(0_0_0/0.5)] dark:hover:bg-[#2a2a2a]`;
const dockQuiet = `${dockButton} text-fg-secondary hover:bg-black/[0.05] hover:text-fg-primary dark:hover:bg-[#242424]`;

export default function WorkflowEditor(props: Props) {
    const { workspace, workflow, problems, options, runs, run, lastRun, waiting = [], canManage, planAllows, twoFactor } = props;
    const upgrade = useUpgradeLink();
    const page = usePage<{ errors: Record<string, string> }>();
    const mounted = useMounted();

    const [mode, setModeState] = useState<'edit' | 'runs'>(run ? 'runs' : 'edit');
    // Handlers read the mode they just set (Vue's ref was live).
    const modeRef = useRef(mode);
    function setMode(next: 'edit' | 'runs'): void {
        modeRef.current = next;
        setModeState(next);
    }

    // Power (canvas) or easy (list): the server renders the canvas; the remembered choice comes in once mounted.
    const [view, setView] = useState<'easy' | 'power'>('power');
    const canvas = useRef<WorkflowCanvasHandle>(null);
    useEffect(() => {
        const timer = setTimeout(() => {
            try {
                if (localStorage.getItem(VIEW_KEY) === 'easy') setView('easy');
            } catch {
                // Storage can be blocked; the canvas stands.
            }
        }, 0);

        return () => clearTimeout(timer);
    }, []);
    useWatch(view, (v) => {
        try {
            localStorage.setItem(VIEW_KEY, v);
        } catch {
            return;
        }
        if (v === 'power') requestAnimationFrame(() => canvas.current?.fitView());
    });

    const readOnly = mode === 'runs' || !canManage;
    const [editor] = useState(() => {
        const created = createWorkflowEditor(run?.graph ?? workflow.graph, readOnly);
        created.set({ run: run ?? lastRun });
        if (run) created.markSaved();

        return created;
    });
    useEffect(() => {
        editor.setReadOnly(readOnly);
    }, [editor, readOnly]);
    const editorDirty = useSyncExternalStore(
        editor.subscribe,
        () => editor.getState().dirty,
        () => editor.getState().dirty,
    );

    const [name, setName] = useState(workflow.name);
    const [enabled, setEnabled] = useState(workflow.enabled);
    const [saving, setSaving] = useState(false);
    const [renaming, setRenaming] = useState(false);
    const [renameTo, setRenameTo] = useState('');
    const [confirmingDelete, setConfirmingDelete] = useState(false);
    const [editingAccess, setEditingAccess] = useState(false);
    const [accessChoice, setAccessChoice] = useState<AgentAccessLevel>(workflow.agentAccess);
    const [savingAccess, setSavingAccess] = useState(false);
    // The clock for "Saved 2 min ago": unknown on the server, read once mounted.
    const [now, setNow] = useState<number | null>(null);

    const draft = useRef<Graph | null>(null);

    const showUrl = onWorkspace(workflowsRoutes.show({ workspace: workspace.slug, workflow: workflow.id })).url;
    const indexUrl = onWorkspace(workflowsRoutes.index(workspace.slug)).url;

    const dirty = mode === 'edit' && (editorDirty || name.trim() !== workflow.name);
    const problemCount = Object.keys(problems).length;

    function since(iso: string | null): string | null {
        if (!iso || now === null) return null;
        const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
        if (seconds < 60) return trans('just now');
        if (seconds < 3600) return trans(':count min ago', { count: String(Math.floor(seconds / 60)) });
        if (seconds < 86400) return trans(':count h ago', { count: String(Math.floor(seconds / 3600)) });

        return trans(':count days ago', { count: String(Math.floor(seconds / 86400)) });
    }

    const savedLabel = (() => {
        if (mode === 'runs') return null;
        if (saving) return trans('Saving…');
        if (dirty) return trans('Unsaved changes');
        const ago = since(workflow.updatedAt);

        return ago ? trans('Saved :when', { when: ago }) : null;
    })();

    const crumbs = [{ label: trans('Workflows'), href: indexUrl }, { label: name.trim() || workflow.name }];

    function save(change: { enabled?: boolean; name?: string; after?: () => void } = {}): void {
        if (!canManage) return;
        setSaving(true);
        const viewingRun = modeRef.current === 'runs';
        const graph = graphToSave(viewingRun, editor.serialise, workflow.graph);
        const on = change.enabled ?? enabled;
        router.put(
            workspacePath(`/workflows/${workflow.id}`),
            {
                name: (change.name ?? name).trim() || trans('Untitled workflow'),
                description: workflow.description,
                enabled: on,
                graph,
            },
            {
                preserveState: true,
                preserveScroll: true,
                only: ['workflow', 'problems', 'errors', 'flash'],
                onSuccess: () => {
                    if (!viewingRun) editor.markSaved(graph);
                    setEnabled(on);
                    change.after?.();
                },
                onError: (errors) => {
                    setEnabled(workflow.enabled);
                    toast.error(Object.values(errors)[0] ?? trans('Couldn’t save the workflow.'));
                },
                onFinish: () => setSaving(false),
            },
        );
    }

    function toggle(): void {
        const on = !enabled;
        setEnabled(on);
        save({
            enabled: on,
            after: () => toast.success(on ? trans(':name is on', { name: workflow.name }) : trans(':name is off', { name: workflow.name })),
        });
    }

    function runNow(): void {
        const go = () =>
            router.post(
                workspacePath(`/workflows/${workflow.id}/run`),
                {},
                {
                    preserveScroll: true,
                    onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t start it.')),
                },
            );
        if (dirty) save({ after: go });
        else go();
    }

    function cancelRun(): void {
        if (!run) return;
        router.post(workspacePath(`/workflows/${workflow.id}/runs/${run.id}/cancel`), {}, { preserveScroll: true });
    }

    function rotateWebhook(): void {
        router.post(
            workspacePath(`/workflows/${workflow.id}/webhook`),
            {},
            {
                preserveScroll: true,
                preserveState: true,
                only: ['workflow'],
                onSuccess: () => toast.success(trans('New webhook URL; the old one no longer works.')),
            },
        );
    }

    const accessOptions: { value: AgentAccessLevel; label: string; detail: string; disabled: boolean }[] = [
        { value: 'off', label: trans('Off'), detail: trans('Agents can’t run it.'), disabled: false },
        { value: 'ask', label: trans('Ask first'), detail: trans('Agents can ask to run it. It waits until someone here approves it.'), disabled: false },
        { value: 'auto', label: trans('Run on their own'), detail: trans('Agents can run it without asking.'), disabled: workflow.agentCeiling !== 'auto' },
    ];

    const accessPill = workflow.agentAccess === 'auto' ? trans('Agents can run it') : workflow.agentAccess === 'ask' ? trans('Agents ask first') : null;

    function openAccess(): void {
        setAccessChoice(workflow.agentAccess);
        setEditingAccess(true);
    }

    function saveAccess(): void {
        setSavingAccess(true);
        router.put(
            workspacePath(`/workflows/${workflow.id}/agent-access`),
            { access: accessChoice },
            {
                preserveState: true,
                preserveScroll: true,
                only: ['workflow', 'errors', 'flash'],
                onSuccess: () => setEditingAccess(false),
                onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t save it.')),
                onFinish: () => setSavingAccess(false),
            },
        );
    }

    function destroy(): void {
        router.delete(workspacePath(`/workflows/${workflow.id}`));
    }

    function startRename(): void {
        setRenameTo(name);
        setRenaming(true);
    }

    function finishRename(): void {
        const next = renameTo.trim();
        setRenaming(false);
        if (!next || next === name) return;
        setName(next);
        save({ name: next });
    }

    function openRun(id: number): void {
        router.get(showUrl, { run: id }, { preserveState: true, preserveScroll: true, replace: true, only: ['run', 'runs'] });
    }

    function showRuns(): void {
        if (modeRef.current === 'runs') return;
        draft.current = editor.snapshot();
        setMode('runs');
        const latest = runs[0];
        if (latest && !run) openRun(latest.id);
    }

    function showEditor(): void {
        if (modeRef.current === 'edit') return;
        setMode('edit');
        editor.set({ run: lastRun });
        if (draft.current) {
            editor.replace(draft.current);
        } else {
            editor.replace(workflow.graph);
            editor.markSaved(workflow.graph);
        }
        draft.current = null;
        if (run) router.get(showUrl, {}, { preserveState: true, preserveScroll: true, replace: true, only: ['run', 'lastRun'] });
    }

    useWatch(run, (next) => {
        if (!next) return;
        if (modeRef.current === 'edit') {
            draft.current = editor.snapshot();
            setMode('runs');
        }
        const sameRun = editor.getState().run?.id === next.id;
        editor.set({ run: next });
        if (!sameRun) {
            editor.replace(next.graph);
            requestAnimationFrame(() => canvas.current?.fitView());
        }
    });

    useWatch(lastRun, (next) => {
        if (modeRef.current === 'edit') editor.set({ run: next });
    });

    // Timers and window listeners are set up once; they read the latest values.
    const latest = useRef({ run, lastRun, dirty, save });
    useEffect(() => {
        latest.current = { run, lastRun, dirty, save };
    });

    useEffect(() => {
        const poll = setInterval(() => {
            if (document.visibilityState !== 'visible') return;
            const { run: current, lastRun: last } = latest.current;
            if (modeRef.current === 'runs' && current?.state === 'running') {
                router.reload({ only: ['run', 'runs'] });
            } else if (modeRef.current === 'edit' && last?.state === 'running') {
                router.reload({ only: ['lastRun', 'runs'] });
            }
        }, 2000);
        const first = setTimeout(() => setNow(clock()), 0);
        const tick = setInterval(() => setNow(clock()), 15000);
        const guard = (event: BeforeUnloadEvent) => {
            if (latest.current.dirty) event.preventDefault();
        };
        const onKey = (event: KeyboardEvent) => {
            if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
                event.preventDefault();
                if (latest.current.dirty) latest.current.save();
            }
        };
        window.addEventListener('beforeunload', guard);
        window.addEventListener('keydown', onKey);

        return () => {
            clearInterval(poll);
            clearTimeout(first);
            clearInterval(tick);
            window.removeEventListener('beforeunload', guard);
            window.removeEventListener('keydown', onKey);
        };
    }, []);

    const errors = page.props.errors ?? {};
    useWatch(JSON.stringify(errors), () => {
        const message = errors.run ?? errors.graph;
        if (message) toast.error(message);
    });

    const agentRun = run?.agent ? (run as FullRun & { agent: AgentRun }) : null;

    const stateLook: Record<Run['state'], { label: string; badge: DashStatus; dot: string }> = {
        approval: { label: trans('Waiting for approval'), badge: 'pending', dot: 'bg-status-pending' },
        running: { label: trans('Running'), badge: 'deploying', dot: 'bg-status-deploying animate-pulse' },
        succeeded: { label: trans('Succeeded'), badge: 'live', dot: 'bg-status-live' },
        failed: { label: trans('Failed'), badge: 'down', dot: 'bg-status-down' },
        cancelled: { label: trans('Cancelled'), badge: 'stopped', dot: 'bg-status-stopped' },
    };

    const waitingText = waiting.length === 1 ? trans('An agent is waiting for approval') : trans(':count agent runs are waiting for approval', { count: String(waiting.length) });

    // A local date and time: shown once mounted, where the browser's time zone is known.
    const whenShown = (iso: string): string => (mounted ? when(iso) : '');

    const lastRunSteps = (() => {
        if (!lastRun) return null;
        const ids = lastRun.graph.nodes.map((n) => n.id);
        const states = ids.map((id) => lastRun.steps[id]?.state ?? null);

        return {
            done: states.filter((s) => s === 'succeeded').length,
            total: ids.length,
            segments: [
                ...states.filter((s) => s === 'succeeded'),
                ...states.filter((s) => s === 'failed'),
                ...states.filter((s) => s === 'running' || s === 'waiting'),
                ...states.filter((s) => s !== 'succeeded' && s !== 'failed' && s !== 'running' && s !== 'waiting'),
            ],
        };
    })();

    const shownProblems = mode === 'edit' ? problems : {};

    return (
        <>
            <Head title={workflow.name} />

            <DashHeader
                noSidebar
                crumbs={crumbs}
                meta={
                    savedLabel || accessPill || (problemCount && mode === 'edit' && canManage) ? (
                        <>
                            {savedLabel ? (
                                <span
                                    className={cn('text-[12px]/4 tracking-[-0.005em] whitespace-nowrap', dirty ? 'text-status-pending' : 'text-fg-faint')}
                                    title={workflow.runAs ? trans('Runs as :name', { name: workflow.runAs }) : undefined}
                                >
                                    {savedLabel}
                                </span>
                            ) : null}
                            {accessPill ? (
                                <button
                                    type="button"
                                    className="ml-2 cursor-pointer rounded-full bg-dash-blue/10 px-2 py-0.5 text-[12px]/4 font-medium whitespace-nowrap text-dash-blue disabled:cursor-default"
                                    disabled={!canManage}
                                    onClick={openAccess}
                                >
                                    {accessPill}
                                </button>
                            ) : null}
                            {problemCount && mode === 'edit' && canManage ? (
                                <span className="ml-2 rounded-full bg-status-pending/10 px-2 py-0.5 text-[12px]/4 font-medium whitespace-nowrap text-status-pending" title={Object.values(problems).join('\n')}>
                                    {problemCount === 1 ? trans('1 step needs a look') : trans(':count steps need a look', { count: String(problemCount) })}
                                </span>
                            ) : null}
                        </>
                    ) : undefined
                }
                actions={
                    <>
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button type="button" className="dash-button dash-button--secondary dash-button--icon" aria-label={trans('More')}>
                                    <Ellipsis className="size-4" strokeWidth={1.6} />
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="min-w-52 font-ui" align="end">
                                {canManage ? <DropdownMenuItem onSelect={startRename}>{trans('Rename')}</DropdownMenuItem> : null}
                                <DropdownMenuItem onSelect={() => setView(view === 'easy' ? 'power' : 'easy')}>{view === 'easy' ? trans('Show as a canvas') : trans('Show as a list')}</DropdownMenuItem>
                                {canManage ? <DropdownMenuItem onSelect={openAccess}>{trans('Agent access')}</DropdownMenuItem> : null}
                                {canManage && workflow.trigger === 'webhook' ? <DropdownMenuItem onSelect={rotateWebhook}>{trans('New webhook URL')}</DropdownMenuItem> : null}
                                {canManage ? (
                                    <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem className="text-status-down focus:text-status-down" onSelect={() => setConfirmingDelete(true)}>
                                            {trans('Delete workflow')}
                                        </DropdownMenuItem>
                                    </>
                                ) : null}
                            </DropdownMenuContent>
                        </DropdownMenu>
                        {canManage ? (
                            <button
                                type="button"
                                role="switch"
                                aria-checked={enabled}
                                disabled={!planAllows || saving || (!enabled && problemCount > 0)}
                                title={problemCount && !enabled ? trans('Fix the marked steps to turn it on') : enabled ? trans('It runs when its trigger happens') : trans('Off: it only runs when you press Run now')}
                                className={cn(
                                    'flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-[8px] border pr-1.5 pl-2.5 text-[13px]/5 font-medium tracking-[-0.01em] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring) disabled:cursor-default disabled:opacity-50',
                                    enabled ? 'border-[rgb(62_196_109/0.22)] bg-[rgb(62_196_109/0.1)] text-[#23a050] dark:text-[#5fd88a]' : 'border-edge-control bg-surface-control text-fg-secondary',
                                )}
                                onClick={toggle}
                            >
                                {enabled ? trans('Active') : trans('Off')}
                                <span className={cn('relative h-[18px] w-[30px] rounded-full transition-colors', enabled ? 'bg-[#2fb35f]' : 'bg-edge-checkbox shadow-[inset_0_1px_2px_rgb(0_0_0/0.35)]')} aria-hidden="true">
                                    <span
                                        className={cn(
                                            'absolute top-0.5 left-0.5 size-3.5 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.4)] transition-transform duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
                                            enabled && 'translate-x-3',
                                        )}
                                    />
                                </span>
                            </button>
                        ) : null}
                        <DashButton icon="history" label={mode === 'runs' ? trans('Editor') : trans('Runs')} aria-pressed={mode === 'runs'} onClick={() => (mode === 'runs' ? showEditor() : showRuns())} />
                        {canManage ? <DashButton variant="primary" label={trans('Save')} loading={saving} disabled={!dirty} onClick={() => save()} /> : null}
                    </>
                }
            />

            <WorkflowEditorProvider editor={editor}>
                <div className="flex h-full min-h-[560px] flex-col">
                    {!planAllows ? (
                        <div className="border-b-[0.5px] border-edge bg-status-pending/8 px-5 py-2 text-[13px]/5 text-fg-secondary">
                            {trans('You can look around and edit workflows; turning one on or running it needs') + ' '}
                            {upgrade ? (
                                <Link href={upgrade.href} className="font-medium text-dash-blue hover:underline">
                                    {trans('a plan that includes them')}
                                </Link>
                            ) : (
                                trans('a plan that includes them')
                            )}
                            .
                        </div>
                    ) : null}

                    {view === 'easy' ? (
                        <>
                            {mode === 'runs' ? (
                                <div className="flex flex-wrap items-center gap-3 border-b-[0.5px] border-edge px-5 py-2.5 text-[13px]/5">
                                    {runs.length ? (
                                        <>
                                            <SelectMenu<number | string>
                                                className="h-8 max-w-full rounded-[8px] border-[0.5px] border-edge-field bg-surface-field px-2 text-[13px]/5"
                                                value={run?.id ?? ''}
                                                aria-label={trans('Run')}
                                                options={runs.map((r) => ({ value: r.id, label: `#${r.id} · ${stateLook[r.state].label} · ${whenShown(r.startedAt)} · ${r.trigger}` }))}
                                                onValueChange={(v) => openRun(Number(v))}
                                            />
                                            {run ? <StatusBadge status={stateLook[run.state].badge} label={stateLook[run.state].label} /> : null}
                                            {run ? <span className="text-fg-muted">{trans('took :time', { time: took(run.seconds) })}</span> : null}
                                            {run?.state === 'running' && canManage ? <DashButton size="sm" label={trans('Cancel')} onClick={cancelRun} /> : null}
                                        </>
                                    ) : (
                                        <span className="text-fg-muted">{trans('No runs yet. Press Run now to try it; runs from its trigger show up here too.')}</span>
                                    )}
                                    <DashButton size="sm" className="ml-auto" label={trans('Back to editing')} onClick={showEditor} />
                                </div>
                            ) : canManage ? (
                                <div className="flex items-center gap-2 border-b-[0.5px] border-edge px-5 py-2.5">
                                    <DashButton size="sm" label={trans('Run now')} disabled={!planAllows || saving || problemCount > 0} onClick={runNow} />
                                </div>
                            ) : null}
                            {mode === 'runs' && agentRun ? (
                                <div className="border-b-[0.5px] border-edge px-5 py-3">
                                    <AgentRunPanel run={agentRun} workflowId={workflow.id} canManage={canManage} twoFactor={twoFactor} />
                                </div>
                            ) : mode === 'edit' && waiting.length ? (
                                <div className="flex items-center gap-3 border-b-[0.5px] border-edge bg-status-pending/8 px-5 py-2 text-[13px]/5 text-fg-secondary">
                                    {waitingText}
                                    <DashButton size="sm" label={trans('Review')} onClick={() => openRun(waiting[0])} />
                                </div>
                            ) : null}
                            <WorkflowSimple options={options} webhookUrl={workflow.webhookUrl} twoFactor={twoFactor} problems={shownProblems} onRotateWebhook={rotateWebhook} />
                        </>
                    ) : (
                        <WorkflowCanvas
                            ref={canvas}
                            options={options}
                            webhookUrl={workflow.webhookUrl}
                            twoFactor={twoFactor}
                            problems={shownProblems}
                            insetLeft={mode === 'runs' ? 320 : 0}
                            onRotateWebhook={rotateWebhook}
                            dock={
                                mode === 'runs' ? (
                                    <>
                                        {run?.state === 'running' && canManage ? (
                                            <button type="button" className={dockQuiet} onClick={cancelRun}>
                                                {trans('Cancel run')}
                                            </button>
                                        ) : null}
                                        <button type="button" className={dockPrimary} onClick={showEditor}>
                                            {trans('Back to editing')}
                                        </button>
                                    </>
                                ) : waiting.length || canManage ? (
                                    <>
                                        {waiting.length ? (
                                            <button type="button" className={dockQuiet} onClick={() => openRun(waiting[0])}>
                                                {waitingText}
                                            </button>
                                        ) : null}
                                        {canManage ? (
                                            <button
                                                type="button"
                                                className={dockPrimary}
                                                disabled={!planAllows || saving || problemCount > 0}
                                                title={problemCount ? trans('Fix the steps marked with a warning first') : trans('Run it now, by hand')}
                                                onClick={runNow}
                                            >
                                                {trans('Run now')}
                                            </button>
                                        ) : null}
                                    </>
                                ) : null
                            }
                        >
                            {mode === 'runs' ? (
                                <aside
                                    aria-label={trans('Runs')}
                                    data-canvas-overlay
                                    className="absolute top-5 left-5 z-20 flex max-h-[calc(100%-110px)] w-[min(300px,calc(100%-40px))] flex-col overflow-hidden rounded-[14px] border-[0.5px] border-edge-field bg-[#fafafa] shadow-[0_10px_24px_-6px_rgb(0_0_0/0.45),0_1px_2px_rgb(0_0_0/0.5)] dark:bg-[#171717]"
                                    onPointerDown={(e) => e.stopPropagation()}
                                >
                                    {agentRun ? (
                                        <div className="shrink-0 border-b-[0.5px] border-edge px-4 py-3.5">
                                            <AgentRunPanel run={agentRun} workflowId={workflow.id} canManage={canManage} twoFactor={twoFactor} />
                                        </div>
                                    ) : null}
                                    <div className="flex shrink-0 items-baseline justify-between px-4 pt-3.5 pb-2.5">
                                        <span className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Runs')}</span>
                                        <span className="text-[12px]/4 text-fg-faint">{trans('Last 30')}</span>
                                    </div>
                                    {runs.length ? (
                                        <ol className="min-h-0 overflow-y-auto px-2 pb-2">
                                            {runs.map((r) => (
                                                <li key={r.id}>
                                                    <button
                                                        type="button"
                                                        className={cn(
                                                            'flex w-full cursor-pointer flex-col gap-0.5 rounded-[10px] px-2.5 py-2 text-left hover:bg-black/[0.04] dark:hover:bg-[#1f1f1f]',
                                                            run?.id === r.id && 'bg-black/[0.04] dark:bg-[#1f1f1f]',
                                                        )}
                                                        onClick={() => openRun(r.id)}
                                                    >
                                                        <span className="flex items-center gap-2 text-[13px]/5">
                                                            <span className={cn('size-1.5 shrink-0 rounded-full', stateLook[r.state].dot)} />
                                                            <span className="font-medium text-fg-primary">#{r.id}</span>
                                                            <span className="text-fg-secondary">{stateLook[r.state].label}</span>
                                                            <span className="ml-auto text-[12px] text-fg-faint tabular-nums">{whenShown(r.startedAt)}</span>
                                                        </span>
                                                        <span className="truncate pl-3.5 text-[12px]/4 text-fg-tertiary">
                                                            {r.agent ?? r.trigger} · {took(r.seconds)}
                                                        </span>
                                                    </button>
                                                </li>
                                            ))}
                                        </ol>
                                    ) : (
                                        <p className="px-4 pt-1 pb-5 text-[13px]/5 text-fg-tertiary">{trans('No runs yet. Press Run now to try it; runs from its trigger show up here too.')}</p>
                                    )}
                                </aside>
                            ) : null}

                            {mode === 'edit' && lastRun && lastRunSteps ? (
                                <button
                                    type="button"
                                    data-canvas-overlay
                                    className="absolute bottom-5 left-5 z-20 flex w-[268px] cursor-pointer flex-col gap-2.5 rounded-[12px] border-[0.5px] border-edge-field bg-[#fafafa] px-3.5 pt-3 pb-3.5 text-left shadow-[0_10px_24px_-6px_rgb(0_0_0/0.45),0_1px_2px_rgb(0_0_0/0.5)] hover:border-edge-checkbox-hover focus-visible:outline-2 focus-visible:outline-(--ds-ring) max-md:hidden dark:bg-[#171717]"
                                    title={trans('See what each step did')}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={() => openRun(lastRun.id)}
                                >
                                    <span className="flex w-full items-center gap-2">
                                        <span className="flex-1 text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Last run')}</span>
                                        <StatusBadge status={stateLook[lastRun.state].badge} label={stateLook[lastRun.state].label} />
                                    </span>
                                    <span className="text-[12px]/4 tracking-[-0.005em] whitespace-nowrap text-fg-tertiary">
                                        {trans(':when · took :time · :done of :total steps', {
                                            when: since(lastRun.startedAt) ?? '',
                                            time: took(lastRun.seconds),
                                            done: String(lastRunSteps.done),
                                            total: String(lastRunSteps.total),
                                        })}
                                    </span>
                                    <span className="flex w-full gap-1" aria-hidden="true">
                                        {lastRunSteps.segments.map((state, i) => (
                                            <span key={i} className={cn('h-1.5 min-w-0 flex-1 rounded-[3px]', segmentTone[state ?? ''] ?? 'bg-surface-tile')} />
                                        ))}
                                    </span>
                                </button>
                            ) : null}
                        </WorkflowCanvas>
                    )}
                </div>
            </WorkflowEditorProvider>

            <Dialog open={renaming} onOpenChange={setRenaming}>
                <DialogContent className="gap-0 p-0 font-ui sm:max-w-md">
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            finishRename();
                        }}
                    >
                        <div className="flex flex-col gap-3 p-5">
                            <DialogTitle className="text-[15px]/6 font-medium text-fg-primary">{trans('Rename workflow')}</DialogTitle>
                            <DialogDescription className="sr-only">{trans('Give the workflow a new name.')}</DialogDescription>
                            <label className="dash-field">
                                <span className="sr-only">{trans('Name')}</span>
                                <input value={renameTo} onChange={(e) => setRenameTo(e.target.value)} maxLength={80} className="h-full w-full bg-transparent px-2.5 text-[13px]/5 text-fg-primary outline-none" />
                            </label>
                        </div>
                        <div className="dash-card-footer gap-2">
                            <DashButton label={trans('Cancel')} onClick={() => setRenaming(false)} />
                            <DashButton type="submit" variant="primary" label={trans('Rename')} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={editingAccess} onOpenChange={setEditingAccess}>
                <DialogContent className="gap-0 p-0 font-ui sm:max-w-md">
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            saveAccess();
                        }}
                    >
                        <div className="flex flex-col gap-3 p-5">
                            <div className="flex flex-col gap-1">
                                <DialogTitle className="text-[15px]/6 font-medium text-fg-primary">{trans('Agent access')}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                                    {trans('Whether AI agents (the Fixes agent, Ask AI, MCP and API clients) may run this workflow. Agents never get SSH or tokens: they only run workflows you allow here.')}
                                </DialogDescription>
                            </div>
                            <fieldset className="flex flex-col gap-1.5">
                                <legend className="sr-only">{trans('Agent access')}</legend>
                                {accessOptions.map((option) => (
                                    <label
                                        key={option.value}
                                        className={cn(
                                            'flex cursor-pointer items-start gap-2.5 rounded-[10px] border-[0.5px] border-edge-field px-3 py-2.5',
                                            option.disabled && 'cursor-default opacity-50',
                                            accessChoice === option.value && 'bg-surface-tile',
                                        )}
                                    >
                                        <input
                                            type="radio"
                                            name="agent-access"
                                            className="mt-1"
                                            value={option.value}
                                            checked={accessChoice === option.value}
                                            disabled={option.disabled}
                                            onChange={() => setAccessChoice(option.value)}
                                        />
                                        <span className="flex flex-col">
                                            <span className="text-[13px]/5 font-medium text-fg-primary">{option.label}</span>
                                            <span className="text-[12px]/4 text-fg-tertiary">{option.detail}</span>
                                        </span>
                                    </label>
                                ))}
                            </fieldset>
                            {workflow.agentCeiling !== 'auto' ? (
                                <p className="text-[12px]/4 text-fg-tertiary">
                                    {trans('Agents always need approval here, because it has steps that stop or replace things: :steps.', {
                                        steps: workflow.destructive.map((k) => trans(k)).join(', '),
                                    })}
                                </p>
                            ) : null}
                        </div>
                        <div className="dash-card-footer gap-2">
                            <DashButton label={trans('Cancel')} onClick={() => setEditingAccess(false)} />
                            <DashButton type="submit" variant="primary" loading={savingAccess} label={trans('Save')} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
                <DialogContent className="gap-0 p-0 font-ui sm:max-w-md">
                    <div className="flex flex-col gap-1 p-5">
                        <DialogTitle className="text-[15px]/6 font-medium text-fg-primary">{trans('Delete :name?', { name: workflow.name })}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">{trans('Its runs go with it. Turn it off instead to keep them.')}</DialogDescription>
                    </div>
                    <div className="dash-card-footer gap-2">
                        <DashButton label={trans('Cancel')} onClick={() => setConfirmingDelete(false)} />
                        <DashButton variant="danger" label={trans('Delete workflow')} onClick={destroy} />
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
