/** resources/js/components/agents/TaskRail.vue */
import { PanelLeftClose, Search, SquarePen } from 'lucide-react';
import { useState } from 'react';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import agentsRoutes from '@/ui/routes/workspace/agents';
import { taskStatus, toneDot } from './agentTasks';
import type { TaskRow } from './agentTasks';

const row = 'flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2 text-[13px]/4 transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)';

function startOfToday(): Date {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    return today;
}

export default function TaskRail({ tasks, current, onClose }: { tasks: TaskRow[]; current: number; onClose?: () => void }) {
    const page = usePage<{ workspace: { slug: string } }>();
    // Grouping reads the browser's clock and time zone, so it waits for hydration.
    const mounted = useMounted();
    const agentsHref = onWorkspace(agentsRoutes.index(page.props.workspace.slug)).url;

    function taskHref(id: number): string {
        return onWorkspace(agentsRoutes.show({ workspace: page.props.workspace.slug, task: id })).url;
    }

    const [search, setSearch] = useState('');

    // Today, yesterday and the rest, like a chat app's history.
    const groups = (() => {
        if (!mounted) return null;
        const q = search.trim().toLowerCase();
        const shown = tasks.filter((t) => !q || `${t.title} ${t.repo ?? ''}`.toLowerCase().includes(q));
        const today = startOfToday();
        const yesterday = new Date(today.getTime() - 86_400_000);
        const week = new Date(today.getTime() - 6 * 86_400_000);
        const out: { label: string; tasks: TaskRow[] }[] = [
            { label: trans('Today'), tasks: [] },
            { label: trans('Yesterday'), tasks: [] },
            { label: trans('This week'), tasks: [] },
            { label: trans('Earlier'), tasks: [] },
        ];
        for (const task of shown) {
            const at = new Date(task.updatedAt ?? 0);
            const i = at >= today ? 0 : at >= yesterday ? 1 : at >= week ? 2 : 3;
            out[i].tasks.push(task);
        }

        return out.filter((g) => g.tasks.length);
    })();

    return (
        <nav className="flex h-full w-64 shrink-0 flex-col border-r border-(--ds-divider)" aria-label={trans('Tasks')}>
            <div className="flex h-14 shrink-0 items-center gap-1 px-2.5">
                <Link href={agentsHref} className={cn(row, 'flex-1 font-medium text-(--ds-text) hover:bg-(--ds-hover)')}>
                    <SquarePen className="size-4 text-(--ds-text-muted)" strokeWidth={1.75} />
                    {trans('New task')}
                </Link>
                <button
                    type="button"
                    className="flex size-8 cursor-pointer items-center justify-center rounded-[7px] text-(--ds-text-faint) hover:bg-(--ds-hover) hover:text-(--ds-text)"
                    aria-label={trans('Hide tasks')}
                    title={trans('Hide tasks')}
                    onClick={() => onClose?.()}
                >
                    <PanelLeftClose className="size-4" strokeWidth={1.75} />
                </button>
            </div>
            <label className="mx-2.5 mb-2 flex h-8 shrink-0 items-center gap-2 rounded-[8px] bg-(--ds-subtle) px-2.5">
                <Search className="size-3.5 text-(--ds-text-faint)" strokeWidth={1.75} />
                <span className="sr-only">{trans('Search tasks')}</span>
                <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    type="search"
                    className="min-w-0 grow bg-transparent text-[13px]/4 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) [&::-webkit-search-cancel-button]:hidden"
                    placeholder={trans('Search tasks')}
                />
            </label>
            <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
                {(groups ?? []).map((group) => (
                    <section key={group.label} className="mt-2">
                        <h3 className="px-2 pb-1 text-[11.5px]/4 font-medium text-(--ds-text-faint)">{group.label}</h3>
                        {group.tasks.map((task) => (
                            <Link
                                key={task.id}
                                href={taskHref(task.id)}
                                className={cn(row, task.id === current ? 'bg-(--ds-hover) text-(--ds-text)' : 'text-(--ds-text-secondary) hover:bg-(--ds-hover) hover:text-(--ds-text)')}
                                aria-current={task.id === current ? 'page' : undefined}
                                preserveScroll
                            >
                                <span
                                    className={cn('size-1.5 shrink-0 rounded-full', toneDot[taskStatus(task.status).tone], task.status === 'running' ? 'animate-pulse motion-reduce:animate-none' : '')}
                                    title={taskStatus(task.status).label}
                                />
                                <span className="truncate">{task.title}</span>
                            </Link>
                        ))}
                    </section>
                ))}
                {groups && !groups.length ? <p className="px-2 py-4 text-[12.5px]/5 text-(--ds-text-muted)">{trans('No tasks match.')}</p> : null}
            </div>
        </nav>
    );
}
