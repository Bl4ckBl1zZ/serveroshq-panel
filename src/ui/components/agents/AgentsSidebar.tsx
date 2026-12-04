/** resources/js/components/agents/AgentsSidebar.vue */
import { ChevronDown, GitBranch, GitPullRequest, KeyRound, PanelLeft, Search, SquarePen, SquareTerminal, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import GitHubMark from '@/ui/components/agents/GitHubMark';
import { since, taskStatus, toneDot } from '@/ui/components/agents/agentTasks';
import type { Hosting, TaskRow } from '@/ui/components/agents/agentTasks';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import AccountMenu from '@/ui/components/workspace/AccountMenu';
import AiBrandIcon from '@/ui/components/workspace/AiBrandIcon';
import ProductSwitch from '@/ui/components/workspace/ProductSwitch';
import AiProviders from '@/ui/components/workspace/settings/AiProviders';
import type { AiProvider } from '@/ui/components/workspace/settings/AiProviders';
import WorkspaceMenu from '@/ui/components/workspace/WorkspaceMenu';
import type { AiBrand } from '@/ui/lib/aiBrands';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import agentsRoutes from '@/ui/routes/workspace/agents';

// The Agents side of ServerOS: its own sidebar, like a chat app's. A new
// task, then every task by when it last moved, then what agents run on.
type Props = {
    collapsed?: boolean;
    collapsible?: boolean;
    closable?: boolean;
    onToggle?: () => void;
    onClose?: () => void;
};

// Like a coding app's threads: what's still moving on top as cards (working,
// waiting for room, or a pull request to look at), the rest in History below.
const ACTIVE = ['running', 'queued', 'review'];

const brand = (task: TaskRow): { id: AiBrand; colour: string } | null =>
    task.agent === 'claude' ? { id: 'claude', colour: 'text-[#D97757]' } : task.agent === 'codex' ? { id: 'codex', colour: 'text-(--ds-text-muted)' } : null;

const focusRing = 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)';
const row = `flex h-8 w-full items-center gap-2.5 rounded-[9px] px-2.5 text-[13.5px]/5 transition-colors duration-150 ${focusRing}`;
const iconButton = `flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[8px] text-(--ds-text-muted) transition-colors duration-150 hover:bg-(--ds-hover) hover:text-(--ds-text) ${focusRing}`;

export default function AgentsSidebar({ collapsed = false, collapsible = false, closable = false, onToggle, onClose }: Props) {
    const page = usePage<{
        name: string;
        workspace: { slug: string };
        tasks?: TaskRow[];
        task?: { id: number };
        hosting?: Hosting | null;
        aiKeys?: {
            providers: AiProvider[];
            agentUses: string;
            canManage: boolean;
        };
    }>();

    const [keysOpen, setKeysOpen] = useState(false);

    const agentsHref = onWorkspace(agentsRoutes.index(page.props.workspace.slug)).url;

    function taskHref(id: number): string {
        return onWorkspace(agentsRoutes.show({ workspace: page.props.workspace.slug, task: id })).url;
    }

    const [search, setSearch] = useState('');
    const tasks = page.props.tasks ?? [];
    const current = page.props.task?.id ?? null;

    const matches = (task: TaskRow): boolean => {
        const q = search.trim().toLowerCase();

        return !q || `${task.title} ${task.repo ?? ''}`.toLowerCase().includes(q);
    };
    const active = tasks.filter((t) => ACTIVE.includes(t.status) && matches(t));
    const settled = tasks.filter((t) => !ACTIVE.includes(t.status) && matches(t));
    const [settledOpen, setSettledOpen] = useState(true);
    const [showAll, setShowAll] = useState(false);
    const settledShown = showAll ? settled : settled.slice(0, 10);

    // A clock for "Working 4m", between the page's polls.
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const clock = setInterval(() => setNow(Date.now()), 15_000);
        return () => clearInterval(clock);
    }, []);

    function chip(task: TaskRow): {
        label: string;
        tone: string;
        hint?: string;
    } {
        if (task.status === 'running') {
            const started = task.agents
                .filter((a) => a.state === 'running')
                .map((a) => Date.parse(a.startedAt))
                .sort()[0];
            const minutes = started ? Math.max(0, Math.floor((now - started) / 60_000)) : 0;

            const took = minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;

            // No agent runs longer than an hour: well past that, it's likely stuck.
            const stuck = minutes > 90;

            return {
                label: minutes ? trans('Working · :m', { m: took }) : trans('Working'),
                tone: stuck ? 'text-(--ds-amber)' : 'text-(--ds-blue)',
                hint: stuck ? trans('Running far longer than an agent’s time limit: it may be stuck. Open it to stop it.') : undefined,
            };
        }
        if (task.status === 'queued') return { label: trans('Waiting'), tone: 'text-(--ds-amber)' };

        return { label: trans('To review'), tone: 'text-(--ds-green)' };
    }

    return (
        <div className="flex h-full flex-col font-ui text-(--ds-text)">
            {!collapsed ? (
                <>
                    <div className="flex h-8 shrink-0 items-center gap-0.5 pr-0.5 pl-3">
                        <span className="mr-auto flex min-w-0 items-center gap-2">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src="/images/landing/serveros-logo.svg" alt="" className="size-[18px] shrink-0 object-contain invert dark:invert-0" />
                            <span className="truncate text-[15px]/5 font-semibold tracking-[-0.02em]">{page.props.name}</span>
                        </span>
                        {collapsible ? (
                            <button type="button" className={iconButton} aria-label={trans('Collapse sidebar')} aria-expanded="true" onClick={() => onToggle?.()}>
                                <PanelLeft className="size-4" strokeWidth={1.6} />
                            </button>
                        ) : null}
                        {closable ? (
                            <button type="button" className={iconButton} aria-label={trans('Close navigation')} onClick={() => onClose?.()}>
                                <X className="size-4" strokeWidth={1.75} />
                            </button>
                        ) : null}
                    </div>

                    <ProductSwitch className="mx-2 mt-3" />

                    <div className="mt-3 flex flex-col gap-1 px-2">
                        <Link href={agentsHref} className={cn(row, 'font-medium hover:bg-(--ds-hover)', page.component === 'workspace/Agents' ? 'bg-(--ds-hover)' : '')}>
                            <SquarePen className="size-4 text-(--ds-text-muted)" strokeWidth={1.75} />
                            {trans('New task')}
                        </Link>
                        {tasks.length > 6 ? (
                            <label className="flex h-8 items-center gap-2.5 rounded-[9px] px-2.5 text-(--ds-text-muted) focus-within:bg-(--ds-hover)">
                                <Search className="size-4 shrink-0" strokeWidth={1.75} />
                                <span className="sr-only">{trans('Search tasks')}</span>
                                <input
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                    type="search"
                                    placeholder={trans('Search tasks')}
                                    className="min-w-0 flex-1 bg-transparent text-[13.5px]/5 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) [&::-webkit-search-cancel-button]:hidden"
                                />
                            </label>
                        ) : null}
                    </div>

                    <nav className="mt-3 min-h-0 grow overflow-y-auto px-2 pb-3" aria-label={trans('Tasks')}>
                        {/* Still moving: a card each. */}
                        {active.length ? (
                            <div className="flex flex-col gap-1">
                                {active.map((task) => {
                                    const c = chip(task);
                                    const b = brand(task);
                                    return (
                                        <Link
                                            key={task.id}
                                            href={taskHref(task.id)}
                                            className={cn(
                                                'flex flex-col gap-1 rounded-[11px] px-2.5 py-2.5 transition-colors duration-150',
                                                focusRing,
                                                current === task.id ? 'bg-(--ds-hover)' : 'hover:bg-(--ds-hover)',
                                            )}
                                            aria-current={current === task.id ? 'page' : undefined}
                                        >
                                            <span className="flex items-center gap-1.5 text-[12px]/4 text-(--ds-text-faint)">
                                                {task.repo ? <GitHubMark className="size-3 shrink-0" /> : null}
                                                <span className="min-w-0 truncate">{task.repo ?? task.machine.name}</span>
                                                <span className={cn('ml-auto flex shrink-0 items-center gap-1.5 font-medium', c.tone)} title={c.hint} suppressHydrationWarning>
                                                    {task.status === 'running' ? (
                                                        <span
                                                            className="size-3 animate-spin rounded-full border-[1.5px] border-dashed border-current motion-reduce:animate-none"
                                                            aria-hidden="true"
                                                        />
                                                    ) : task.status === 'review' ? (
                                                        <GitPullRequest className="size-3" strokeWidth={2} />
                                                    ) : (
                                                        <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
                                                    )}
                                                    {c.label}
                                                </span>
                                            </span>
                                            <span className="truncate text-[13.5px]/5 font-medium text-(--ds-text)">{task.title}</span>
                                            <span className="flex items-center gap-1.5 text-[12px]/4 text-(--ds-text-faint)">
                                                {task.repo ? (
                                                    <>
                                                        <GitBranch className="size-3 shrink-0" strokeWidth={1.75} />
                                                        <span className="min-w-0 truncate font-ui-mono">{task.branch}</span>
                                                    </>
                                                ) : (
                                                    <span className="truncate">{task.agentName}</span>
                                                )}
                                                {b ? (
                                                    <AiBrandIcon brand={b.id} className={cn('ml-auto size-3.5 shrink-0', b.colour)} />
                                                ) : (
                                                    <SquareTerminal className="ml-auto size-3.5 shrink-0" strokeWidth={1.75} />
                                                )}
                                            </span>
                                        </Link>
                                    );
                                })}
                            </div>
                        ) : null}

                        {/* The rest, one line each. */}
                        {settled.length ? (
                            <section className={cn(active.length && 'mt-5')}>
                                <button
                                    type="button"
                                    className={cn(
                                        'flex h-7 w-full cursor-pointer items-center gap-1 rounded-[8px] px-2.5 text-[12.5px]/4 text-(--ds-text-faint) hover:text-(--ds-text-muted)',
                                        focusRing,
                                    )}
                                    aria-expanded={settledOpen}
                                    onClick={() => setSettledOpen(!settledOpen)}
                                >
                                    {trans('History')}
                                    <span className="ml-auto tabular-nums">{settled.length}</span>
                                    <ChevronDown className={cn('size-3.5 transition-transform', !settledOpen && '-rotate-90')} strokeWidth={1.75} />
                                </button>
                                {settledOpen ? (
                                    <>
                                        {settledShown.map((task) => (
                                            <Link
                                                key={task.id}
                                                href={taskHref(task.id)}
                                                className={cn(
                                                    row,
                                                    current === task.id
                                                        ? 'bg-(--ds-hover) text-(--ds-text)'
                                                        : 'text-(--ds-text-secondary) hover:bg-(--ds-hover) hover:text-(--ds-text)',
                                                )}
                                                aria-current={current === task.id ? 'page' : undefined}
                                            >
                                                <span className={cn('size-1.5 shrink-0 rounded-full', toneDot[taskStatus(task.status).tone])} title={taskStatus(task.status).label} />
                                                <span className="min-w-0 flex-1 truncate">{task.title}</span>
                                                <span className="shrink-0 text-[12px]/4 text-(--ds-text-faint) tabular-nums" suppressHydrationWarning>
                                                    {since(task.updatedAt)}
                                                </span>
                                            </Link>
                                        ))}
                                        {!showAll && settled.length > 10 ? (
                                            <button
                                                type="button"
                                                className={cn(row, 'cursor-pointer text-(--ds-text-faint) hover:text-(--ds-text-muted)')}
                                                onClick={() => setShowAll(true)}
                                            >
                                                <ChevronDown className="size-3.5" strokeWidth={1.75} />
                                                {trans('Show :count more', {
                                                    count: String(settled.length - 10),
                                                })}
                                            </button>
                                        ) : null}
                                    </>
                                ) : null}
                            </section>
                        ) : null}

                        {!active.length && !settled.length ? (
                            <p className="px-2.5 text-[12.5px]/5 text-(--ds-text-faint)">{tasks.length ? trans('No tasks match.') : trans('Your tasks show here.')}</p>
                        ) : null}
                    </nav>

                    <div className="flex shrink-0 flex-col gap-1 px-2 pb-1">
                        {page.props.hosting ? (
                            <Link href={agentsHref} className={cn(row, 'h-auto py-2 hover:bg-(--ds-hover)')}>
                                <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="text-[12px]/4 text-(--ds-text-faint)">{trans('Agent time')}</span>
                                    <span className="truncate font-medium tabular-nums">
                                        {page.props.hosting.hasTime
                                            ? trans(':balance left', {
                                                  balance: page.props.hosting.balance ?? '',
                                              })
                                            : trans('None yet')}
                                    </span>
                                </span>
                            </Link>
                        ) : null}
                        <button
                            type="button"
                            className={cn(row, 'cursor-pointer text-(--ds-text-secondary) hover:bg-(--ds-hover) hover:text-(--ds-text)')}
                            onClick={() => setKeysOpen(true)}
                        >
                            <KeyRound className="size-4" strokeWidth={1.75} />
                            {trans('AI keys')}
                        </button>
                    </div>
                </>
            ) : (
                <div className="flex h-8 shrink-0 items-center justify-center">
                    <button type="button" className={iconButton} aria-label={trans('Expand sidebar')} aria-expanded="false" onClick={() => onToggle?.()}>
                        <PanelLeft className="size-4" strokeWidth={1.6} />
                    </button>
                </div>
            )}
            {collapsed ? (
                <Link href={agentsHref} className={cn(iconButton, 'mx-auto mt-3 size-8')} aria-label={trans('New task')}>
                    <SquarePen className="size-4" strokeWidth={1.75} />
                </Link>
            ) : null}

            <div className={cn('mt-auto flex shrink-0 items-center gap-1', collapsed ? 'flex-col justify-center' : 'pt-1')}>
                {!collapsed ? <WorkspaceMenu variant="block" className="flex min-w-0 flex-1" /> : null}
                <AccountMenu display="avatar" side={collapsed ? 'right' : 'top'} align={collapsed ? 'end' : 'start'} />
            </div>

            <Dialog open={keysOpen} onOpenChange={setKeysOpen}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-(--ds-text) sm:max-w-xl">
                    <div className="flex flex-col gap-1 px-5 pt-5 pb-4">
                        <DialogTitle className="text-base/6 font-semibold">{trans('AI keys')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                            {trans(
                                'Agents use your own Anthropic or OpenAI key, so model usage is billed to you, not marked up. Keys are stored encrypted and only handed to the runs that need them.',
                            )}
                        </DialogDescription>
                    </div>
                    <div className="max-h-[70vh] overflow-y-auto px-5 pb-5">{page.props.aiKeys ? <AiProviders {...page.props.aiKeys} /> : null}</div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
