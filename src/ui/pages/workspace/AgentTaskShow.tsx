/** resources/js/pages/workspace/AgentTaskShow.vue */
import { ArrowUp, ArrowUpRight, Check, ChevronDown, ChevronLeft, ChevronRight, Clock, Ellipsis, GitMerge, Globe, LoaderCircle, Plus, Rocket } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import AgentActivity from '@/ui/components/agents/AgentActivity';
import AgentChanges from '@/ui/components/agents/AgentChanges';
import AgentSetup from '@/ui/components/agents/AgentSetup';
import type { Setup } from '@/ui/components/agents/AgentSetup';
import { agentState, prNumber, taskStatus, toneDot, toneText } from '@/ui/components/agents/agentTasks';
import type { AgentDetail, TaskDetail, TaskRow, Waiting } from '@/ui/components/agents/agentTasks';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { appButtonClasses } from '@/ui/lib/appButton';
import { useMounted, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, useForm } from '@/ui/lib/inertia';
import { jobStatus } from '@/ui/lib/jobStatus';
import { renderMarkdown } from '@/ui/lib/markdown';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import agentsRoutes from '@/ui/routes/workspace/agents';
import runsRoutes from '@/ui/routes/workspace/agents/runs';
import machinesRoutes from '@/ui/routes/workspace/machines';
import type { Workspace } from '@/ui/types';

type Props = {
    workspace: Workspace;
    task: TaskDetail;
    canManage: boolean;
    twoFactor: boolean;
    maxAgents: number;
    tasks?: TaskRow[];
    /** ServerOS's machine still being made for it. */
    setup?: Setup | null;
};

const iconButton =
    'inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-(--ds-text-muted) transition-colors hover:bg-(--ds-hover) hover:text-(--ds-text) focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)';

const noSubscription = () => () => {};

/** "+19 -4, 2 files" as its parts, for the changes card. */
function stat(agent: AgentDetail): { added: string; removed: string; files: number | null } | null {
    const m = agent.stat?.match(/\+(\d+)\s+-(\d+)(?:,\s*(\d+))?/);
    if (!m) return null;

    return { added: m[1], removed: m[2], files: m[3] ? Number(m[3]) : null };
}

function host(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
}

export default function AgentTaskShow({ workspace, task, canManage, twoFactor, setup }: Props) {
    const agentsHref = onWorkspace(agentsRoutes.index(workspace.slug)).url;

    function machineHref(machine: number, job?: string): string {
        return onWorkspace(machinesRoutes.show({ workspace: workspace.slug, machine }, job === undefined ? undefined : { query: { job } })).url;
    }

    const status = taskStatus(task.status);
    const running = task.status === 'running';
    const live = ['running', 'queued'].includes(task.status);
    const canRun = canManage && twoFactor;

    const number = (agent: AgentDetail): number => task.agents.indexOf(agent) + 1;
    const byRun = (run: number | null): AgentDetail | null => task.agents.find((a) => a.run === run) ?? null;

    // The agent you're looking at: from the address, else the one most worth
    // looking at (working, then one with a pull request open, then the newest).
    const search = useSyncExternalStore(noSubscription, () => window.location.search, () => '');
    const fromAddress = Number(new URLSearchParams(search).get('agent')) || null;
    const [picked, setPicked] = useState<{ run: number | null } | null>(null);
    const selectedRun = picked ? picked.run : fromAddress;
    const selected: AgentDetail | null = (() => {
        const agents = task.agents;

        return byRun(selectedRun) ?? agents.find((a) => a.state === 'running') ?? [...agents].reverse().find((a) => a.prState === 'open') ?? agents[agents.length - 1] ?? null;
    })();

    // The thread for the agent you're looking at: the agents it follows on
    // from, oldest first, then it. Each turn is what was asked, then what it did.
    const chain: AgentDetail[] = (() => {
        const out: AgentDetail[] = [];
        const seenRuns = new Set<number>();
        let agent: AgentDetail | null = selected;
        while (agent && !seenRuns.has(agent.run)) {
            seenRuns.add(agent.run);
            out.unshift(agent);
            agent = agent.after ? byRun(agent.after) : null;
        }

        return out;
    })();

    const detail = useRef<HTMLDivElement>(null);
    const [changesOpen, setChangesOpen] = useState<Record<number, boolean>>({});
    const [outputOpen, setOutputOpen] = useState<Record<number, boolean>>({});

    // Like a chat, the thread opens at its latest turn.
    function toEnd(): void {
        const el = detail.current;
        if (el) el.scrollTo({ top: el.scrollHeight });
    }
    useEffect(() => {
        const frame = requestAnimationFrame(toEnd);

        return () => cancelAnimationFrame(frame);
    }, []);

    function select(agent: AgentDetail): void {
        setPicked({ run: agent.run });
        const url = new URL(window.location.href);
        url.searchParams.set('agent', String(agent.run));
        window.history.replaceState(window.history.state, '', url);
        requestAnimationFrame(toEnd);
    }

    function waitingText(item: Waiting): string {
        if (!item.tonight) return trans('Waiting for room on :machine', { machine: task.machine.name });
        const at = item.at ? new Date(item.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '1:00';

        return trans('Starts after :time, once :machine is quiet', { time: at, machine: task.machine.name });
    }

    const waitingLine = (() => {
        const items = task.waiting;
        if (!items.length) return null;
        const first = waitingText(items[0]);

        return items.length === 1 ? first : trans(':count agents waiting. :why', { count: String(items.length), why: first });
    })();

    const [promptOpen, setPromptOpen] = useState(false);
    const [contextOpen, setContextOpen] = useState(false);
    // renderMarkdown needs the DOM (DOMPurify): the summary is drawn once mounted, as hydration keeps server HTML as is.
    const mounted = useMounted();

    // A clock for the agents that are working, so their time ticks between polls.
    // It starts at 0 (the server's figures) and reads the clock once mounted.
    const [now, setNow] = useState(0);
    const runningRef = useRef(running);
    const pollState = useRef({ live, deploying: false });
    const deploying = task.agents.some((a) => a.deploy && ['queued', 'running'].includes(a.deploy.state));
    useEffect(() => {
        runningRef.current = running;
        pollState.current = { live, deploying };
    });
    useEffect(() => {
        const first = setTimeout(() => setNow(Date.now()), 0);
        const clock = setInterval(() => {
            if (runningRef.current) setNow(Date.now());
        }, 1000);

        // One poll at a time while anything is working or deploying; the rail of
        // other tasks every fourth.
        let polling = false;
        let ticks = 0;
        const poll = setInterval(() => {
            const { live: isLive, deploying: isDeploying } = pollState.current;
            if ((isLive || isDeploying) && !polling && document.visibilityState === 'visible') {
                polling = true;
                ticks++;
                router.reload({
                    only: ticks % 4 === 0 ? ['task', 'setup', 'tasks'] : ['task', 'setup'],
                    onFinish: () => (polling = false),
                });
            }
        }, 2500);

        return () => {
            clearTimeout(first);
            clearInterval(clock);
            clearInterval(poll);
        };
    }, []);

    // The tab says when agents are working, so you can look away.
    useWatch(`${task.status}\n${task.title}`, () => {
        document.title = task.status === 'running' ? `● ${task.title}` : task.status === 'queued' ? `◌ ${task.title}` : task.title;
    });

    // Say so when an agent finishes.
    const seen = useRef<Map<number, string> | null>(null);
    const agentsKey = JSON.stringify(task.agents.map((a) => [a.run, a.state, a.pr]));
    useEffect(() => {
        if (seen.current === null) {
            seen.current = new Map(task.agents.map((a) => [a.run, a.state]));

            return;
        }
        for (const agent of task.agents) {
            const before = seen.current.get(agent.run);
            seen.current.set(agent.run, agent.state);
            if (before !== 'running' || agent.state === 'running') continue;
            const name = trans('Agent :n', { n: String(task.agents.indexOf(agent) + 1) });
            if (agent.state === 'succeeded') {
                toast.success(agent.pr ? trans(':agent opened :pr.', { agent: name, pr: prNumber(agent.pr) ?? '' }) : trans(':agent finished.', { agent: name }));
            } else if (agent.state === 'failed') {
                toast.error(trans(':agent failed.', { agent: name }));
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [agentsKey]);

    // Merge, deploy, preview: each checked again on the server.
    const [acting, setActing] = useState<string | null>(null);
    function act(agent: AgentDetail, what: 'merge' | 'deploy' | 'preview'): void {
        if (what === 'merge') {
            const siblings = task.agents.filter((a) => a.run !== agent.run && a.turn === agent.turn && a.prState === 'open');
            const question = trans('Merge pull request :n into :branch?', {
                n: prNumber(agent.pr) ?? '',
                branch: agent.base || task.branch,
            });
            const closing = siblings.length ? ' ' + trans('The other agents’ pull requests for it (:prs) will be closed.', { prs: siblings.map((a) => prNumber(a.pr)).join(', ') }) : '';
            if (!window.confirm(question + closing)) return;
        }
        setActing(what);
        const route = { merge: runsRoutes.merge, deploy: runsRoutes.deploy, preview: runsRoutes.preview }[what];
        router.post(
            onWorkspace(route({ workspace: workspace.slug, task: task.id, run: agent.run })).url,
            {},
            {
                preserveScroll: true,
                onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t do that.')),
                onFinish: () => setActing(null),
            },
        );
    }

    const reply = useForm({ notes: '', agents: 1, after: null as number | null });
    const replyBox = useRef<HTMLTextAreaElement>(null);

    function grow(): void {
        const el = replyBox.current;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
    }

    function sendReply(): void {
        const agent = selected;
        if (!agent || !reply.data.notes.trim() || !canRun || agent.state === 'running') return;
        reply.transform((d) => ({ ...d, after: agent.run }));
        reply.post(onWorkspace(runsRoutes.store({ workspace: workspace.slug, task: task.id })).url, {
            preserveScroll: true,
            onSuccess: () => {
                reply.reset();
                setPicked({ run: null });
                requestAnimationFrame(grow);
            },
            onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t start it.')),
        });
    }

    function anotherAgent(): void {
        router.post(
            onWorkspace(runsRoutes.store({ workspace: workspace.slug, task: task.id })).url,
            { agents: 1 },
            {
                preserveScroll: true,
                onSuccess: () => setPicked({ run: null }),
                onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t start it.')),
            },
        );
    }

    function stop(): void {
        router.post(onWorkspace(agentsRoutes.stop({ workspace: workspace.slug, task: task.id })).url, {}, { preserveScroll: true });
    }

    function destroy(): void {
        if (!window.confirm(trans('Delete this task and its history?'))) return;
        router.delete(onWorkspace(agentsRoutes.destroy({ workspace: workspace.slug, task: task.id })).url, {
            onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t delete it.')),
        });
    }

    const workingCount = task.agents.filter((a) => a.state === 'running').length;
    const replyReady = canRun && reply.data.notes.trim() !== '' && !reply.processing;

    return (
        <>
            <Head title={task.title} />

            <div className="workspace-panel flex h-full min-h-[520px] flex-col font-ui text-(--ds-text)">
                {/* The task, and which agent's thread you're reading */}
                <header className="flex h-12 shrink-0 items-center gap-2 border-b border-(--ds-divider) px-3 sm:px-4">
                    <Link href={agentsHref} className={cn(iconButton, 'lg:hidden')} aria-label={trans('Agents')}>
                        <ChevronLeft className="size-4" strokeWidth={1.75} />
                    </Link>
                    <h1 className="min-w-0 truncate text-[14px]/5 font-medium">{task.title}</h1>
                    <span className={cn('shrink-0 text-[12.5px]/4 max-sm:hidden', toneText[status.tone])}>{status.label}</span>

                    <div className="ml-auto flex shrink-0 items-center gap-1.5">
                        {/* The agents on this task: which one's thread you're reading. */}
                        {task.agents.length > 1 || canManage ? (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button type="button" className={appButtonClasses('quiet', 'sm')} aria-label={trans('Agents on this task')}>
                                        <span className="text-(--ds-text)">{selected ? trans('Agent :n', { n: String(number(selected)) }) : trans('Agents')}</span>
                                        {task.agents.length > 1 ? <span className="text-(--ds-text-faint) tabular-nums">{trans('of :count', { count: String(task.agents.length) })}</span> : null}
                                        <ChevronDown className="size-3.5 text-(--ds-text-muted)" strokeWidth={2} />
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-64 font-ui" align="end">
                                    {task.agents.map((agent) => (
                                        <DropdownMenuItem key={agent.run} className="gap-3" onSelect={() => select(agent)}>
                                            <span className="w-4 shrink-0">{selected?.run === agent.run ? <Check className="size-3.5 text-(--ds-text)" strokeWidth={2.25} /> : null}</span>
                                            <span className="flex min-w-0 flex-col">
                                                <span className="text-[13px]/5">{trans('Agent :n', { n: String(number(agent)) })}</span>
                                                <span className={cn('truncate text-[12px]/4', toneText[agentState(agent).tone])}>
                                                    {agentState(agent).label}
                                                    {agent.pr ? <> · {prNumber(agent.pr)}</> : null}
                                                </span>
                                            </span>
                                        </DropdownMenuItem>
                                    ))}
                                    {canManage ? (
                                        <>
                                            {task.agents.length ? <DropdownMenuSeparator /> : null}
                                            <DropdownMenuItem className="gap-3" disabled={!canRun} onSelect={anotherAgent}>
                                                <span className="w-4 shrink-0">
                                                    <Plus className="size-3.5" strokeWidth={2} />
                                                </span>
                                                {trans('Another agent')}
                                            </DropdownMenuItem>
                                        </>
                                    ) : null}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        ) : null}
                        {canManage ? (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button type="button" className={iconButton} aria-label={trans('Task actions')}>
                                        <Ellipsis className="size-4" strokeWidth={1.75} />
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-48 font-ui" align="end">
                                    <DropdownMenuItem asChild>
                                        <Link href={machineHref(task.machine.id)}>{trans('Open :machine', { machine: task.machine.name })}</Link>
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem className="text-(--ds-red)" disabled={running} onSelect={destroy}>
                                        {trans('Delete the task')}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        ) : null}
                    </div>
                </header>

                {/* Its machine is still being made: their words, and how it's going. */}
                {setup ? (
                    <AgentSetup setup={setup} agent={task.agent} agentName={task.agentName} prompt={task.prompt} meta={[task.repo, task.repo ? task.branch : null].filter(Boolean).join(' · ')} />
                ) : (
                    <>
                        <div ref={detail} className="min-h-0 flex-1 overflow-y-auto">
                            <div className="mx-auto flex w-full max-w-[51rem] flex-col gap-8 px-4 pt-8 pb-10 sm:px-6">
                                {!chain.length ? (
                                    <div className="flex flex-col items-end gap-1.5">
                                        <p className="max-w-[85%] rounded-[16px] bg-(--ds-hover) px-4 py-2.5 text-[14px]/6 whitespace-pre-wrap">{task.prompt}</p>
                                    </div>
                                ) : null}

                                {chain.map((agent, i) => {
                                    const s = stat(agent);

                                    return (
                                        <section key={agent.run} className="flex flex-col gap-5" aria-label={trans('Agent :n', { n: String(number(agent)) })}>
                                            {/* What was asked */}
                                            <div className="flex flex-col items-end gap-1.5">
                                                {i === 0 ? (
                                                    <>
                                                        <p className={cn('max-w-[85%] rounded-[16px] bg-(--ds-hover) px-4 py-2.5 text-[14px]/6 whitespace-pre-wrap', !promptOpen && 'line-clamp-6')}>{task.prompt}</p>
                                                        {task.prompt.length > 400 || task.prompt.split('\n').length > 6 ? (
                                                            <button type="button" className="cursor-pointer px-1 text-[12px]/4 text-(--ds-text-muted) hover:text-(--ds-text)" onClick={() => setPromptOpen(!promptOpen)}>
                                                                {promptOpen ? trans('Less') : trans('More')}
                                                            </button>
                                                        ) : null}
                                                        <p className="flex max-w-full flex-wrap justify-end gap-x-1.5 px-1 text-[12px]/4 text-(--ds-text-faint)">
                                                            {task.repo ? (
                                                                <span className="font-ui-mono text-[11.5px]">
                                                                    {task.repo}@{task.branch}
                                                                </span>
                                                            ) : null}
                                                            {task.repo ? <span aria-hidden="true">·</span> : null}
                                                            <span>{task.machine.name}</span>
                                                            {task.context ? (
                                                                <>
                                                                    <span aria-hidden="true">·</span>
                                                                    <button
                                                                        type="button"
                                                                        className="cursor-pointer underline decoration-(--ds-border-strong) underline-offset-2 hover:text-(--ds-text)"
                                                                        aria-expanded={contextOpen}
                                                                        onClick={() => setContextOpen(!contextOpen)}
                                                                    >
                                                                        {task.context.label}
                                                                    </button>
                                                                </>
                                                            ) : null}
                                                        </p>
                                                        {contextOpen && task.context?.text ? (
                                                            <pre className="max-h-56 w-full overflow-auto rounded-[10px] bg-(--ds-subtle) px-3 py-2 font-ui-mono text-[11px]/4.5 whitespace-pre-wrap text-(--ds-text-muted)">{task.context.text}</pre>
                                                        ) : null}
                                                    </>
                                                ) : null}
                                                {agent.notes ? <p className="max-w-[85%] rounded-[16px] bg-(--ds-hover) px-4 py-2.5 text-[14px]/6 whitespace-pre-wrap">{agent.notes}</p> : null}
                                            </div>

                                            {/* What it did */}
                                            <div className="flex flex-col gap-4">
                                                <p className="flex items-center gap-2 text-[12.5px]/4 text-(--ds-text-muted)">
                                                    <span className="font-medium text-(--ds-text)">{trans('Agent :n', { n: String(number(agent)) })}</span>
                                                    <span className={toneText[agentState(agent).tone]}>{agentState(agent).label}</span>
                                                </p>

                                                {agent.state === 'failed' && (agent.error || agent.message) ? <p className="text-[14px]/6 text-(--ds-red)">{agent.error ?? agent.message}</p> : null}
                                                {/* renderMarkdown sanitises */}
                                                {agent.summary ? <div className="agent-prose text-[14px]/6.5 text-(--ds-text)" dangerouslySetInnerHTML={{ __html: mounted ? renderMarkdown(agent.summary, true) : '' }} /> : null}

                                                {agent.shots?.length ? (
                                                    <ul className="grid gap-3 sm:grid-cols-2" aria-label={trans('What it looks like')}>
                                                        {agent.shots.map((shot) => (
                                                            <li key={shot.url}>
                                                                <a
                                                                    href={shot.url}
                                                                    target="_blank"
                                                                    rel="noopener"
                                                                    className="group block overflow-hidden rounded-[10px] border border-(--ds-border) bg-(--ds-subtle) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                                                                >
                                                                    {/* eslint-disable-next-line @next/next/no-img-element -- the agent's own screenshot */}
                                                                    <img src={shot.url} alt={shot.name} loading="lazy" className="aspect-[16/10] w-full object-cover object-top transition-opacity group-hover:opacity-90" />
                                                                </a>
                                                            </li>
                                                        ))}
                                                    </ul>
                                                ) : null}

                                                <AgentActivity key={agent.run} agent={agent} now={now} />

                                                {/* Its pull request: the changes, and what's next for them */}
                                                {agent.pr ? (
                                                    <div className="overflow-hidden rounded-[12px] border border-(--ds-border) bg-(--ds-card)">
                                                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2 pr-2 pl-3">
                                                            <button
                                                                type="button"
                                                                className="flex h-8 min-w-0 cursor-pointer items-center gap-2 rounded-[7px] pr-2 text-[13px]/4 focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                                                aria-expanded={!!changesOpen[agent.run]}
                                                                onClick={() => setChangesOpen((o) => ({ ...o, [agent.run]: !o[agent.run] }))}
                                                            >
                                                                <ChevronRight
                                                                    className={cn('size-3.5 shrink-0 text-(--ds-text-muted) transition-transform duration-150 motion-reduce:transition-none', changesOpen[agent.run] && 'rotate-90')}
                                                                    strokeWidth={2}
                                                                />
                                                                <span className="font-medium">{s?.files ? trans(':n files changed', { n: String(s.files) }) : trans('Changes')}</span>
                                                                {s ? (
                                                                    <span className="text-[12.5px] tabular-nums">
                                                                        <span className="text-(--ds-green)">+{s.added}</span> <span className="ml-1 text-(--ds-red)">−{s.removed}</span>
                                                                    </span>
                                                                ) : null}
                                                            </button>

                                                            <div className="ml-auto flex flex-wrap items-center gap-1.5">
                                                                {agent.preview?.state === 'live' && agent.preview.url ? (
                                                                    <a href={agent.preview.url} target="_blank" rel="noopener" className={appButtonClasses('quiet', 'sm')} title={host(agent.preview.url)}>
                                                                        <Globe className="size-3.5" strokeWidth={1.75} />
                                                                        {trans('Preview')}
                                                                    </a>
                                                                ) : canManage && agent.preview?.state === 'none' && agent.prState === 'open' ? (
                                                                    <button type="button" className={appButtonClasses('quiet', 'sm')} disabled={acting !== null || !twoFactor} onClick={() => act(agent, 'preview')}>
                                                                        <Globe className="size-3.5" strokeWidth={1.75} />
                                                                        {trans('Preview')}
                                                                    </button>
                                                                ) : null}
                                                                <a href={agent.pr} target="_blank" rel="noopener" className={appButtonClasses('quiet', 'sm')}>
                                                                    {prNumber(agent.pr)}
                                                                    <ArrowUpRight className="size-3 text-(--ds-text-muted)" strokeWidth={2} />
                                                                </a>
                                                                {canManage ? (
                                                                    agent.prState === 'open' ? (
                                                                        <button type="button" className={appButtonClasses('primary', 'sm')} disabled={acting !== null || !twoFactor} onClick={() => act(agent, 'merge')}>
                                                                            <GitMerge className="size-3.5" strokeWidth={1.75} />
                                                                            {trans('Merge')}
                                                                        </button>
                                                                    ) : agent.prState === 'merged' && agent.canDeploy && !agent.deploy && agent.base === task.branch ? (
                                                                        <button type="button" className={appButtonClasses('primary', 'sm')} disabled={acting !== null || !twoFactor} onClick={() => act(agent, 'deploy')}>
                                                                            <Rocket className="size-3.5" strokeWidth={1.75} />
                                                                            {trans('Deploy :service', { service: agent.canDeploy.service ?? '' })}
                                                                        </button>
                                                                    ) : agent.deploy ? (
                                                                        <Link href={machineHref(agent.deploy.machine.id, agent.deploy.id)} className={appButtonClasses('quiet', 'sm')}>
                                                                            <span className={cn('size-1.5 rounded-full', toneDot[jobStatus(agent.deploy.state).tone === 'amber' ? 'blue' : jobStatus(agent.deploy.state).tone])} />
                                                                            {agent.deploy.state === 'succeeded' ? trans('Live on :machine', { machine: agent.deploy.machine.name }) : jobStatus(agent.deploy.state).label}
                                                                        </Link>
                                                                    ) : null
                                                                ) : null}
                                                            </div>
                                                        </div>
                                                        {changesOpen[agent.run] ? <AgentChanges className="border-t border-(--ds-divider)" taskId={task.id} agent={agent} /> : null}
                                                    </div>
                                                ) : null}

                                                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]/4 text-(--ds-text-faint)">
                                                    {agent.model ? <span className="font-ui-mono">{agent.model}</span> : null}
                                                    {agent.isolation ? (
                                                        <span
                                                            title={
                                                                agent.isolation === 'container'
                                                                    ? trans('It could reach only its model’s API, GitHub, the common package registries and the hosts you allowed.')
                                                                    : trans('Update the ServerOS daemon on the machine to give each run a fresh container.')
                                                            }
                                                        >
                                                            {agent.isolation === 'container' ? trans('Fresh container') : trans('Shared container')}
                                                        </span>
                                                    ) : null}
                                                    {agent.cost !== null ? (
                                                        <span className="tabular-nums" title={trans('What the model’s API charged for it.')}>
                                                            ${agent.cost.toFixed(2)}
                                                        </span>
                                                    ) : null}
                                                    <button
                                                        type="button"
                                                        className="cursor-pointer hover:text-(--ds-text)"
                                                        aria-expanded={!!outputOpen[agent.run]}
                                                        onClick={() => setOutputOpen((o) => ({ ...o, [agent.run]: !o[agent.run] }))}
                                                    >
                                                        {outputOpen[agent.run] ? trans('Hide the output') : trans('Raw output')}
                                                    </button>
                                                </p>
                                                {agent.blocked.length ? (
                                                    <p className="text-[12px]/4 text-(--ds-amber)">
                                                        {trans('Blocked: :hosts. To let an agent reach them, add them under Also allow when you start a task.', { hosts: agent.blocked.join(', ') })}
                                                    </p>
                                                ) : null}
                                                {outputOpen[agent.run] ? (
                                                    <pre className="max-h-96 overflow-auto rounded-[10px] bg-(--ds-subtle) px-3.5 py-3 font-ui-mono text-[11.5px]/5 whitespace-pre-wrap text-(--ds-text-secondary)">
                                                        {agent.log.length ? agent.log.join('\n') : trans('Nothing yet. The machine sends its output as the agent works.')}
                                                    </pre>
                                                ) : null}
                                            </div>
                                        </section>
                                    );
                                })}

                                {waitingLine ? (
                                    <p className="flex items-center gap-2 text-[13px]/5 text-(--ds-text-muted)" suppressHydrationWarning>
                                        <Clock className="size-3.5 shrink-0 text-(--ds-amber)" strokeWidth={2} />
                                        {waitingLine}
                                    </p>
                                ) : null}
                            </div>
                        </div>

                        {/* Follow up: a new agent picks up from this one */}
                        {canManage && selected ? (
                            <form
                                className="shrink-0 px-4 pt-1 pb-4 sm:px-6"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    sendReply();
                                }}
                            >
                                <div className="mx-auto max-w-3xl rounded-[16px] border border-(--ds-border-strong) bg-(--ds-card) shadow-[0_1px_2px_rgb(2_3_14/.04)] transition-colors focus-within:border-(--ds-border-focus)">
                                    {selected.state === 'running' ? (
                                        <div className="flex h-14 items-center gap-2.5 pr-2.5 pl-4 text-[13.5px]/5 text-(--ds-text-muted)">
                                            <LoaderCircle className="size-4 animate-spin text-(--ds-blue) motion-reduce:animate-none" strokeWidth={2} />
                                            {workingCount > 1 ? trans(':count agents are working', { count: String(workingCount) }) : trans('Working on it')}
                                            <button type="button" className={cn('ml-auto', appButtonClasses('secondary', 'sm'))} onClick={stop}>
                                                {workingCount > 1 ? trans('Stop all') : trans('Stop')}
                                            </button>
                                        </div>
                                    ) : (
                                        <>
                                            <label htmlFor="agent-reply" className="sr-only">
                                                {trans('Follow up')}
                                            </label>
                                            <textarea
                                                id="agent-reply"
                                                ref={replyBox}
                                                value={reply.data.notes}
                                                onChange={(e) => {
                                                    reply.setData('notes', e.target.value);
                                                    grow();
                                                }}
                                                rows={1}
                                                maxLength={4000}
                                                className="block max-h-50 min-h-12 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[14px]/6 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint)"
                                                placeholder={twoFactor ? trans('Ask for a change') : trans('Turn on two-factor authentication to run agents.')}
                                                disabled={!twoFactor}
                                                onKeyDown={(e) => {
                                                    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
                                                        e.preventDefault();
                                                        sendReply();
                                                    }
                                                }}
                                            />
                                            <div className="flex items-center gap-2 pr-2 pb-2 pl-4">
                                                <p className="min-w-0 truncate text-[12px]/4 text-(--ds-text-faint)">
                                                    {selected.pr && selected.prState === 'open'
                                                        ? trans('Agent :n’s branch, as a pull request on top of :pr', {
                                                              n: String(number(selected)),
                                                              pr: prNumber(selected.pr) ?? '',
                                                          })
                                                        : trans('A new agent from :branch, with agent :n’s notes', {
                                                              branch: task.branch,
                                                              n: String(number(selected)),
                                                          })}
                                                </p>
                                                <button
                                                    type="submit"
                                                    className={cn(
                                                        'ml-auto flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-[background-color,color,scale] duration-150 active:scale-95 disabled:cursor-default motion-reduce:active:scale-100',
                                                        replyReady ? 'bg-(--ds-primary-bg) text-(--ds-primary-text) hover:bg-(--ds-primary-bg-hover)' : 'bg-(--ds-hover) text-(--ds-text-faint)',
                                                    )}
                                                    disabled={!replyReady}
                                                    aria-label={trans('Send')}
                                                >
                                                    <ArrowUp className="size-4" strokeWidth={2.25} />
                                                </button>
                                            </div>
                                        </>
                                    )}
                                </div>
                            </form>
                        ) : null}
                    </>
                )}
            </div>
        </>
    );
}

