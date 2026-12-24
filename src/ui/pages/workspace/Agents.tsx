/** resources/js/pages/workspace/Agents.vue */
import { useEffect, useRef, useState } from 'react';
import AgentComposer from '@/ui/components/agents/AgentComposer';
import type { AgentComposerHandle, Box } from '@/ui/components/agents/AgentComposer';
import AgentStatus from '@/ui/components/agents/AgentStatus';
import { ago, taskPhrase, taskStatus } from '@/ui/components/agents/agentTasks';
import type { Hosting, StartContext, TaskRow } from '@/ui/components/agents/agentTasks';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import FilterPills from '@/ui/components/dash/FilterPills';
import type { FilterPill } from '@/ui/components/dash/FilterPills';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import PlanLock from '@/ui/components/workspace/PlanLock';
import AiProviders from '@/ui/components/workspace/settings/AiProviders';
import type { AiProvider } from '@/ui/components/workspace/settings/AiProviders';
import { docsUrl } from '@/ui/lib/docs';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import agentsRoutes from '@/ui/routes/workspace/agents';
import machinesRoutes from '@/ui/routes/workspace/machines';
import settingsRoutes from '@/ui/routes/workspace/settings';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

type Props = {
    workspace: Workspace;
    tasks: TaskRow[];
    boxes: Box[];
    planAllows: boolean;
    twoFactor: boolean;
    context: StartContext | null;
    hosting?: Hosting | null;
};

type Filter = 'all' | 'working' | 'review' | 'done' | 'failed';

const FILTERS: Record<Exclude<Filter, 'all'>, TaskRow['status'][]> = {
    working: ['running', 'queued', 'new'],
    review: ['review'],
    done: ['merged', 'done', 'stopped'],
    failed: ['failed'],
};

// What still needs someone first, then the newest.
const order = ['review', 'running', 'queued', 'failed'];

export default function Agents(props: Props) {
    const { workspace, tasks, boxes, planAllows, twoFactor, context, hosting } = props;
    const page = usePage<{
        workspaceAccess: WorkspaceAccess | null;
        docsUrl: string;
        aiKeys?: {
            providers: AiProvider[];
            agentUses: string;
            canManage: boolean;
        };
    }>();
    const docsBase = page.props.docsUrl;
    const [keysOpen, setKeysOpen] = useState(false);
    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;

    const composer = useRef<AgentComposerHandle>(null);

    // Ways in for a first task; each fills the prompt to finish in your words.
    const starters = [
        { label: trans('Fix a bug'), prompt: trans('Fix this bug: ') },
        { label: trans('Add tests'), prompt: trans('Add tests for ') },
        {
            label: trans('Find security problems'),
            prompt: trans('Review this repository for security problems. Change nothing. List the most important first, each with the file and line and why it matters.'),
        },
        {
            label: trans('Update dependencies'),
            prompt: trans('Update dependencies with patch and minor releases only, fix anything that breaks, and keep the change small.'),
        },
        { label: trans('Explain the code'), prompt: trans('Explain how this works, and change nothing: ') },
    ];

    const working = tasks.filter((t) => t.status === 'running').length;
    const [filter, setFilter] = useState<Filter>('all');
    const count = (key: Exclude<Filter, 'all'>): number => tasks.filter((t) => FILTERS[key].includes(t.status)).length;
    const pills: FilterPill<Filter>[] = [
        { value: 'all', label: trans('All'), count: tasks.length },
        { value: 'working', label: trans('Working'), count: count('working') },
        { value: 'review', label: trans('To review'), count: count('review') },
        { value: 'done', label: trans('Done'), count: count('done') },
        { value: 'failed', label: trans('Failed'), count: count('failed') },
    ];

    const rows = tasks
        .filter((t) => filter === 'all' || FILTERS[filter].includes(t.status))
        .sort((a, b) => {
            const rank = (s: string) => (order.includes(s) ? order.indexOf(s) : order.length);

            return rank(a.status) - rank(b.status) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '');
        });

    // The composer stays shut until these are in place. Say which one, with the way to do it:
    // a greyed-out box with nothing to press reads as broken.
    const blocker = ((): { text: string; action: string; href: string } | null => {
        if (!canManage || (!planAllows && !hosting)) return null;
        if (!twoFactor)
            return {
                text: trans('Agents can change your code and servers, so starting one needs two-factor sign-in on your account.'),
                action: trans('Turn on two-factor'),
                href: onWorkspace(settingsRoutes.security(workspace.slug)).url,
            };
        if (!boxes.length && !hosting)
            return {
                text: trans('Agents run on your own machines. Connect one, then set it up for agents here.'),
                action: trans('Connect a machine'),
                href: onWorkspace(machinesRoutes.index(workspace.slug)).url,
            };

        return null;
    })();

    function taskHref(id: number): string {
        return onWorkspace(agentsRoutes.show({ workspace: workspace.slug, task: id })).url;
    }

    const busy = working > 0 || tasks.some((t) => t.status === 'queued');
    const busyRef = useRef(busy);
    useEffect(() => {
        busyRef.current = busy;
    });

    useEffect(() => {
        const poll = setInterval(() => {
            if (busyRef.current && document.visibilityState === 'visible') {
                router.reload({ only: ['tasks'] });
            }
        }, 3000);

        return () => clearInterval(poll);
    }, []);

    return (
        <>
            <Head title={trans('Agents')} />

            <DashHeader
                crumbs={[{ label: trans('Agents') }]}
                actions={
                    <>
                        <DashButton icon="docs-fill" label={trans('What agents can do')} href={docsUrl(docsBase, '/guides/agents')} external className="max-sm:hidden!" />
                        {page.props.aiKeys ? <DashButton icon="key-fill" label={trans('AI keys')} aria-haspopup="dialog" onClick={() => setKeysOpen(true)} /> : null}
                    </>
                }
            />

            <div className="mx-auto flex w-full max-w-[880px] min-w-0 flex-col gap-10 px-5 pt-8 pb-12 sm:px-8">
                <section className="flex min-w-0 flex-col gap-3" aria-label={trans('New task')}>
                    <p className="text-[13px]/5 text-fg-tertiary">
                        {hosting
                            ? trans('Claude Code, Codex or OpenCode, on your machines or ours. Each agent hands back a pull request.')
                            : trans('Claude Code, Codex or OpenCode on your own machines. Each agent hands back a pull request.')}
                    </p>
                    {blocker ? (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[10px] border-[0.5px] border-edge-card bg-surface-card px-3.5 py-2.5" role="status">
                            <FilledIcon name="lock-fill" size={14} className="shrink-0 text-fg-muted" />
                            <p className="min-w-0 flex-1 basis-64 text-[13px]/5 text-fg-secondary">{blocker.text}</p>
                            <DashButton variant="primary" label={blocker.action} href={blocker.href} />
                        </div>
                    ) : null}
                    <PlanLock
                        locked={!planAllows && !hosting}
                        feature="Agents"
                        plan="pro"
                        description={trans('Run coding agents on the machines you already pay for, side by side, with a pull request at the end.')}
                    >
                        <AgentComposer
                            ref={composer}
                            className="w-full"
                            boxes={boxes}
                            twoFactor={twoFactor}
                            planAllows={planAllows}
                            canManage={canManage}
                            context={context}
                            hosting={hosting}
                        />
                    </PlanLock>
                    {!context && canManage ? (
                        <div className="-ml-2 flex flex-wrap gap-0.5">
                            {starters.map((s) => (
                                <button
                                    key={s.label}
                                    type="button"
                                    className="flex h-7 cursor-pointer items-center rounded-[7px] px-2 text-[12.5px]/4 text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)"
                                    onClick={() => composer.current?.suggest(s.prompt)}
                                >
                                    {s.label}
                                </button>
                            ))}
                        </div>
                    ) : null}
                </section>

                <section className="flex min-w-0 flex-col gap-3" aria-label={trans('Tasks')}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <h2 className="flex items-center gap-2 text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">
                            {trans('Tasks')}
                            {working ? (
                                <span className="size-1.5 animate-pulse rounded-full bg-status-live motion-reduce:animate-none" title={trans('Working')} aria-hidden="true" />
                            ) : null}
                        </h2>
                        {tasks.length ? <FilterPills value={filter} onValueChange={setFilter} options={pills} label={trans('Show')} /> : null}
                    </div>

                    {rows.length ? (
                        <ul className="flex flex-col overflow-hidden rounded-[12px] border-[0.5px] border-edge-card bg-surface-card">
                            {rows.map((task) => (
                                <li key={task.id} className="border-edge-row not-last:border-b-[0.5px]">
                                    <Link
                                        href={taskHref(task.id)}
                                        prefetch
                                        className="group flex min-h-[56px] min-w-0 items-center gap-4 px-4 py-2.5 transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
                                    >
                                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                            <span className="truncate text-[13.5px]/5 font-medium tracking-[-0.01em] text-fg-primary">{task.title}</span>
                                            <span className="truncate font-ui-mono text-[11.5px]/4 text-fg-muted">{task.repo ?? task.machine.name}</span>
                                        </span>
                                        <span className="w-28 shrink-0 truncate text-[12.5px]/4 text-fg-tertiary max-md:hidden">{task.agentName}</span>
                                        <AgentStatus
                                            className="w-36 shrink-0 text-[12.5px]/4 text-fg-secondary"
                                            label={taskPhrase(task)}
                                            tone={taskStatus(task.status).tone}
                                            busy={task.status === 'running'}
                                        />
                                        <span className="w-16 shrink-0 text-right text-[12px]/4 whitespace-nowrap text-fg-muted tabular-nums max-sm:hidden" suppressHydrationWarning>
                                            {ago(task.updatedAt)}
                                        </span>
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="rounded-[12px] border-[0.5px] border-dashed border-edge-strong px-4 py-10 text-center text-[13px]/5 text-fg-muted">
                            {tasks.length ? trans('Nothing matches.') : trans('Your tasks show here.')}
                        </p>
                    )}
                </section>
            </div>

            <Dialog open={keysOpen} onOpenChange={setKeysOpen}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-(--ds-text) sm:max-w-xl">
                    <div className="flex flex-col gap-1 px-5 pt-5 pb-4">
                        <DialogTitle className="text-base/6 font-semibold">{trans('AI keys')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                            {trans('Agents use your own Anthropic or OpenAI key, so model usage is billed to you, not marked up. Keys are stored encrypted and only handed to the runs that need them.')}
                        </DialogDescription>
                    </div>
                    <div className="max-h-[70vh] overflow-y-auto px-5 pb-5">{page.props.aiKeys ? <AiProviders {...page.props.aiKeys} /> : null}</div>
                </DialogContent>
            </Dialog>
        </>
    );
}
