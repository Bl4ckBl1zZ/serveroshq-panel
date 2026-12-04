/** resources/js/pages/workspace/Agents.vue */
import { useEffect, useRef, useState } from 'react';
import AgentComposer from '@/ui/components/agents/AgentComposer';
import type { AgentComposerHandle, Box } from '@/ui/components/agents/AgentComposer';
import AgentStatus from '@/ui/components/agents/AgentStatus';
import { ago, taskPhrase, taskStatus } from '@/ui/components/agents/agentTasks';
import type { Hosting, StartContext, TaskRow } from '@/ui/components/agents/agentTasks';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import PlanLock from '@/ui/components/workspace/PlanLock';
import AiProviders from '@/ui/components/workspace/settings/AiProviders';
import type { AiProvider } from '@/ui/components/workspace/settings/AiProviders';
import { docsUrl } from '@/ui/lib/docs';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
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
    const queued = tasks.filter((t) => t.status === 'queued').length;
    const toReview = tasks.filter((t) => t.status === 'review').length;
    const finished = tasks.filter((t) => ['merged', 'done'].includes(t.status)).length;
    const failed = tasks.filter((t) => t.status === 'failed').length;

    const standing = (() => {
        if (!tasks.length) return trans('No tasks yet. Start one below.');
        if (toReview) return toReview === 1 ? trans('1 task has a pull request to review.') : trans(':count tasks have pull requests to review.', { count: String(toReview) });
        if (working) return working === 1 ? trans('1 task is being worked on.') : trans(':count tasks are being worked on.', { count: String(working) });

        return trans('Nothing is running right now.');
    })();

    const figures: { key: string; icon: FilledIconName; label: string; value: number; foot: string; dot: string | null }[] = [
        {
            key: 'working',
            icon: 'activity-fill',
            label: trans('Working'),
            value: working,
            foot: queued ? trans(':count waiting for room', { count: String(queued) }) : trans('None waiting'),
            dot: working ? 'bg-status-live' : null,
        },
        {
            key: 'review',
            icon: 'branch-fill',
            label: trans('To review'),
            value: toReview,
            foot: trans('Pull requests open'),
            dot: toReview ? 'bg-status-pending' : null,
        },
        {
            key: 'finished',
            icon: 'list-checks',
            label: trans('Finished'),
            value: finished,
            foot: trans('Merged or done'),
            dot: null,
        },
        {
            key: 'failed',
            icon: 'info-fill',
            label: trans('Failed'),
            value: failed,
            foot: failed ? trans('Open one to see why') : trans('None'),
            dot: failed ? 'bg-status-down' : null,
        },
    ];

    const rows = [...tasks].sort((a, b) => {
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

            <div className="@container flex min-w-0 flex-col gap-6 px-4 pt-7 pb-8 sm:px-8">
                <div className="flex min-w-0 flex-col gap-1">
                    <h1 className="truncate text-[20px]/7 font-medium tracking-[-0.015em] text-fg-primary">{trans('Agents')}</h1>
                    <p className="text-[13px]/5 tracking-[-0.005em] text-fg-tertiary">{standing}</p>
                </div>

                <div className="flex min-w-0 flex-col gap-3">
                    <DashTray icon="sparkle-fill" title={trans('Overview')} meta={busy ? trans('live') : null}>
                        <dl className="grid grid-cols-2 @3xl:grid-cols-4">
                            {figures.map((figure) => (
                                <div
                                    key={figure.key}
                                    className="flex min-w-0 flex-col border-[#e3e3e3] px-4 py-3.5 @max-3xl:odd:border-r-[0.5px] @3xl:not-last:border-r-[0.5px] dark:border-[#2a2a2a] @max-3xl:[&:nth-child(-n+2)]:border-b-[0.5px]"
                                >
                                    <dt className="flex min-w-0 items-center gap-[7px] text-[13px]/5 tracking-[-0.005em] text-fg-secondary">
                                        <FilledIcon name={figure.icon} size={14} className="text-fg-muted" />
                                        <span className="truncate">{figure.label}</span>
                                    </dt>
                                    <dd className="mt-2 text-[24px]/8 tracking-[-0.02em] text-fg-primary tabular-nums">{figure.value}</dd>
                                    <dd className="mt-[22px] flex min-w-0 items-center gap-[7px] text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                        {figure.dot ? <span className={cn('size-1.5 shrink-0 rounded-full', figure.dot)} aria-hidden="true" /> : null}
                                        <span className="truncate">{figure.foot}</span>
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    </DashTray>

                    <DashTray
                        icon="plus-fill"
                        title={trans('New task')}
                        panelClass="overflow-visible! p-3 sm:p-4"
                        meta={
                            hosting
                                ? trans('Claude Code, Codex or OpenCode, on your machines or ours. Each agent hands back a pull request.')
                                : trans('Claude Code, Codex or OpenCode on your own machines. Each agent hands back a pull request.')
                        }
                    >
                        {blocker ? (
                            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[10px] border-[0.5px] border-edge-control bg-surface-control px-3.5 py-2.5" role="status">
                                <FilledIcon name="lock-fill" size={14} className="shrink-0 text-status-pending" />
                                <p className="min-w-0 flex-1 basis-64 text-[13px]/5 tracking-[-0.005em] text-fg-secondary">{blocker.text}</p>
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
                            <div className="mt-3 flex flex-wrap gap-2">
                                {starters.map((s) => (
                                    <button
                                        key={s.label}
                                        type="button"
                                        className="flex h-7 cursor-pointer items-center rounded-[7px] border-[0.5px] border-edge-control bg-surface-control px-2.5 text-[12px]/4 font-medium tracking-[-0.005em] text-fg-secondary transition-colors duration-150 hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                                        onClick={() => composer.current?.suggest(s.prompt)}
                                    >
                                        {s.label}
                                    </button>
                                ))}
                            </div>
                        ) : null}
                    </DashTray>

                    <DashTray icon="history" title={trans('Tasks')} meta={tasks.length ? String(tasks.length) : null}>
                        {rows.length ? (
                            <ul className="flex flex-col">
                                {rows.map((task) => (
                                    <li key={task.id} className="border-edge-row not-last:border-b-[0.5px]">
                                        <Link
                                            href={taskHref(task.id)}
                                            prefetch
                                            className="flex min-h-[52px] min-w-0 items-center gap-4 px-4 py-2.5 transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
                                        >
                                            <span className="flex min-w-0 flex-1 flex-col">
                                                <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{task.title}</span>
                                                <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                                    {[task.repo, task.agentName, task.machine.name].filter(Boolean).join(' · ')}
                                                </span>
                                            </span>
                                            <AgentStatus className="shrink-0 text-[12px]/4 text-fg-secondary" label={taskPhrase(task)} tone={taskStatus(task.status).tone} busy={task.status === 'running'} />
                                            <span className="w-[72px] shrink-0 text-right text-[12px]/4 whitespace-nowrap text-fg-muted tabular-nums max-sm:hidden" suppressHydrationWarning>
                                                {ago(task.updatedAt)}
                                            </span>
                                            <FilledIcon name="chevron-right" className="shrink-0 text-fg-muted" />
                                        </Link>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className="px-4 py-10 text-center text-[13px]/5 text-fg-muted">{trans('Your tasks show here.')}</p>
                        )}
                    </DashTray>
                </div>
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
