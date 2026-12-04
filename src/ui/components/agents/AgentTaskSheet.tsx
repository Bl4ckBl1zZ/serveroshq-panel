/** resources/js/components/agents/AgentTaskSheet.vue */
import { Search } from 'lucide-react';
import { useState } from 'react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/ui/components/ui/sheet';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import agentsRoutes from '@/ui/routes/workspace/agents';
import { since, taskPhrase, taskPhraseClass } from './agentTasks';
import type { TaskRow, TaskStatus } from './agentTasks';

type Filter = 'all' | 'running' | 'review' | 'failed';

export default function AgentTaskSheet({ tasks, open, onOpenChange }: { tasks: TaskRow[]; open: boolean; onOpenChange: (open: boolean) => void }) {
    const page = usePage<{ workspace: { slug: string } }>();

    function taskHref(id: number): string {
        return onWorkspace(agentsRoutes.show({ workspace: page.props.workspace.slug, task: id })).url;
    }

    const [filter, setFilter] = useState<Filter>('all');
    const [search, setSearch] = useState('');

    const count = (s: TaskStatus) => tasks.filter((t) => t.status === s).length;
    const tabs = [
        { value: 'all' as Filter, label: 'All', count: tasks.length },
        { value: 'running' as Filter, label: 'Working', count: count('running') },
        { value: 'review' as Filter, label: 'To review', count: count('review') },
        { value: 'failed' as Filter, label: 'Failed', count: count('failed') },
    ].filter((tab) => tab.value === 'all' || tab.count > 0);

    const q = search.trim().toLowerCase();
    const shown = tasks.filter((t) => (filter === 'all' || t.status === filter) && (!q || `${t.title} ${t.repo ?? ''} ${t.machine.name}`.toLowerCase().includes(q)));

    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent side="right" className="workspace-panel ds-modal inset-y-2 right-2 h-auto w-[calc(100%-1rem)] gap-0 rounded-[14px] p-0 font-ui text-(--ds-text) sm:max-w-md">
                <div className="px-4 pt-4">
                    <SheetTitle className="text-[15px]/6 font-semibold">{trans('Tasks')}</SheetTitle>
                    <SheetDescription className="sr-only">{trans('Everything you’ve handed to agents in this workspace.')}</SheetDescription>
                </div>

                <label className="mx-4 mt-3 flex h-8 cursor-text items-center gap-2 border-b border-(--ds-divider) focus-within:border-(--ds-text-muted)">
                    <Search className="size-3.5 shrink-0 text-(--ds-text-faint)" strokeWidth={1.6} />
                    <span className="sr-only">{trans('Search tasks')}</span>
                    <input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        type="search"
                        placeholder={trans('Search tasks')}
                        className="h-full min-w-0 grow bg-transparent text-[13px]/4 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) [&::-webkit-search-cancel-button]:hidden"
                    />
                </label>

                <nav className="flex gap-5 border-b border-(--ds-divider) px-4" aria-label={trans('Filter by status')}>
                    {tabs.map((tab) => (
                        <button
                            key={tab.value}
                            type="button"
                            className={cn(
                                '-mb-px h-10 cursor-pointer border-b text-[13px]/4 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)',
                                filter === tab.value ? 'border-(--ds-text) text-(--ds-text)' : 'border-transparent text-(--ds-text-muted) hover:text-(--ds-text)',
                            )}
                            aria-pressed={filter === tab.value}
                            onClick={() => setFilter(tab.value)}
                        >
                            {trans(tab.label)}
                            <span className="ml-1 text-(--ds-text-faint) tabular-nums">{tab.count}</span>
                        </button>
                    ))}
                </nav>

                <ul className="min-h-0 flex-1 divide-y divide-(--ds-divider) overflow-y-auto" aria-label={trans('Tasks')}>
                    {shown.map((task) => (
                        <li key={task.id}>
                            <Link
                                href={taskHref(task.id)}
                                className="flex flex-col gap-0.5 px-4 py-2.5 transition-colors hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-(--ds-ring)"
                                onClick={() => onOpenChange(false)}
                            >
                                <span className="flex items-baseline gap-3 text-[13px]/5">
                                    <span className="min-w-0 flex-1 truncate text-(--ds-text)">{task.title}</span>
                                    <span className="shrink-0 text-[12px] text-(--ds-text-faint) tabular-nums">{since(task.updatedAt)}</span>
                                </span>
                                <span className="flex min-w-0 items-center gap-1.5 text-[12px]/4 text-(--ds-text-faint)">
                                    {task.status === 'running' ? <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-(--ds-blue) motion-reduce:animate-none" aria-hidden="true" /> : null}
                                    <span className={cn('shrink-0', taskPhraseClass(task))}>{taskPhrase(task)}</span>
                                    {task.repo ? (
                                        <>
                                            <span aria-hidden="true">·</span>
                                            <span className="truncate">{task.repo}</span>
                                        </>
                                    ) : null}
                                </span>
                            </Link>
                        </li>
                    ))}
                    {!shown.length ? <li className="px-4 py-6 text-center text-[13px]/5 text-(--ds-text-muted)">{tasks.length ? trans('No tasks match.') : trans('No tasks yet.')}</li> : null}
                </ul>
            </SheetContent>
        </Sheet>
    );
}
