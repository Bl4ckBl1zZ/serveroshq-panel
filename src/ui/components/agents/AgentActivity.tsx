/** resources/js/components/agents/AgentActivity.vue */
import { Check, ChevronRight, Circle, FilePen, FilePlus, FileText, Globe, LoaderCircle, Search, SquareTerminal, Wrench } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { duration } from './agentTasks';
import type { AgentDetail, Step } from './agentTasks';

const kinds: Record<string, { icon: LucideIcon; verb: string; many: string }> = {
    read: { icon: FileText, verb: 'Read', many: 'Read :n files' },
    find: { icon: Search, verb: 'Found', many: 'Searched for files :n times' },
    search: { icon: Search, verb: 'Searched for', many: 'Searched :n times' },
    edit: { icon: FilePen, verb: 'Edited', many: 'Edited :n files' },
    write: { icon: FilePlus, verb: 'Wrote', many: 'Wrote :n files' },
    run: { icon: SquareTerminal, verb: 'Ran', many: 'Ran :n commands' },
    web: { icon: Globe, verb: 'Looked up', many: 'Looked up :n pages' },
    tool: { icon: Wrench, verb: 'Used', many: 'Used :n tools' },
};

// Reads and searches in a row fold into one line, like "Read 5 files".
type Row = { type: 'note'; text: string; key: number } | { type: 'group'; kind: string; steps: Step[]; key: number };

function label(row: Extract<Row, { type: 'group' }>): string {
    const kind = kinds[row.kind] ?? kinds.tool;
    if (row.steps.length > 1) return trans(kind.many, { n: String(row.steps.length) });

    return trans(kind.verb);
}

export default function AgentActivity({
    agent,
    now,
    expanded,
}: {
    agent: AgentDetail;
    now: number;
    /** Stays open once the agent's done, where it's the whole view. */
    expanded?: boolean;
}) {
    const running = agent.state === 'running';

    // Open while it works, so you watch it think; folded once it's done.
    const [open, setOpen] = useState(!!expanded || running);
    useWatch(running, (isRunning) => {
        if (!isRunning && !expanded) setOpen(false);
    });

    const seconds = running ? Math.max(agent.seconds, Math.floor((now - Date.parse(agent.startedAt)) / 1000)) : agent.seconds;

    const rows: Row[] = [];
    agent.steps.forEach((step, i) => {
        if (step.k === 'note') {
            rows.push({ type: 'note', text: step.t, key: i });

            return;
        }
        const last = rows[rows.length - 1];
        const foldable = ['read', 'find', 'search', 'web'].includes(step.k);
        if (foldable && last?.type === 'group' && last.kind === step.k) {
            last.steps.push(step);
        } else {
            rows.push({ type: 'group', kind: step.k, steps: [step], key: i });
        }
    });

    const [groupsOpen, setGroupsOpen] = useState<Record<number, boolean>>({});

    const n = (k: string[]) => agent.steps.filter((s) => k.includes(s.k)).length;
    const files = new Set(agent.steps.filter((s) => ['edit', 'write'].includes(s.k)).map((s) => s.t)).size;
    const counts = [
        n(['read']) && trans(':n read', { n: String(n(['read'])) }),
        files && (files === 1 ? trans('1 file changed') : trans(':n files changed', { n: String(files) })),
        n(['run']) && (n(['run']) === 1 ? trans('1 command') : trans(':n commands', { n: String(n(['run'])) })),
    ].filter(Boolean) as string[];

    const time = duration(seconds);
    const headline = running
        ? agent.phase === 'pull_request'
            ? trans('Opening the pull request…')
            : trans('Working for :time', { time })
        : agent.state === 'failed'
          ? trans('Failed after :time', { time })
          : agent.state === 'cancelled'
            ? trans('Stopped after :time', { time })
            : trans('Worked for :time', { time });

    const lastKey = rows[rows.length - 1]?.key;

    const planDone = agent.plan?.filter((t) => t.s === 'completed').length ?? 0;

    return (
        <div className="agent-activity flex flex-col gap-2.5">
            <button
                type="button"
                className="group inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-[6px] text-[13.5px]/5 text-(--ds-text-muted) hover:text-(--ds-text)"
                aria-expanded={open}
                onClick={() => setOpen(!open)}
            >
                <span className={cn(running && 'agent-shimmer')} suppressHydrationWarning>
                    {headline}
                </span>
                {counts.length && !running ? <span className="text-(--ds-text-faint) max-sm:hidden">· {counts.join(' · ')}</span> : null}
                {agent.steps.length ? <ChevronRight className={cn('size-3.5 text-(--ds-text-faint) transition-transform duration-200 ease-out', open && 'rotate-90')} strokeWidth={2} /> : null}
            </button>

            {/* The agent's own plan, as it keeps it. */}
            {agent.plan?.length && (open || running) ? (
                <div className="flex flex-col">
                    <p className="mb-2 flex items-center justify-between text-[12px]/4 font-medium text-(--ds-text-muted)">
                        {trans('Plan')}
                        <span className="font-normal text-(--ds-text-faint) tabular-nums">
                            {trans(':done of :all done', {
                                done: String(planDone),
                                all: String(agent.plan.length),
                            })}
                        </span>
                    </p>
                    <ul className="flex flex-col gap-1.5">
                        {agent.plan.map((todo, i) => (
                            <li key={i} className={cn('flex items-start gap-2 text-[13px]/5', todo.s === 'completed' ? 'text-(--ds-text-muted)' : 'text-(--ds-text)')}>
                                <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                                    {todo.s === 'completed' ? (
                                        <Check className="size-3.5 text-(--ds-green)" strokeWidth={2.5} />
                                    ) : todo.s === 'in_progress' && running ? (
                                        <LoaderCircle className="size-3.5 animate-spin text-(--ds-blue) motion-reduce:animate-none" strokeWidth={2.25} />
                                    ) : (
                                        <Circle className="size-3 text-(--ds-text-faint)" strokeWidth={2} />
                                    )}
                                </span>
                                <span className={cn(todo.s === 'completed' && 'line-through decoration-(--ds-text-faint)')}>{todo.t}</span>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}

            {open && rows.length ? (
                <ol className="relative ml-[7px] flex flex-col gap-0.5 border-l border-(--ds-divider) pl-4">
                    {rows.map((row) => {
                        if (row.type === 'note') {
                            return (
                                <li key={row.key} className="agent-step">
                                    <p className={cn('py-1 text-[13px]/5 text-(--ds-text-secondary)', running && row.key === lastKey && 'agent-shimmer')}>{row.text}</p>
                                </li>
                            );
                        }
                        const Icon = (kinds[row.kind] ?? kinds.tool).icon;
                        const many = row.steps.length > 1;

                        return (
                            <li key={row.key} className="agent-step">
                                <button
                                    type="button"
                                    className={cn('flex w-full min-w-0 items-center gap-2 rounded-[6px] py-1 text-left text-[13px]/5', many ? 'cursor-pointer hover:text-(--ds-text)' : 'cursor-default')}
                                    aria-expanded={many ? !!groupsOpen[row.key] : undefined}
                                    onClick={() => {
                                        if (many) setGroupsOpen({ ...groupsOpen, [row.key]: !groupsOpen[row.key] });
                                    }}
                                >
                                    <Icon className="size-3.5 shrink-0 text-(--ds-text-faint)" strokeWidth={1.75} />
                                    <span className={cn('shrink-0 text-(--ds-text-muted)', running && row.key === lastKey && 'agent-shimmer')}>{label(row)}</span>
                                    {!many ? (
                                        <>
                                            <code className="min-w-0 truncate rounded-[5px] font-ui-mono text-[12px] text-(--ds-text)" title={row.steps[0].t}>
                                                {row.steps[0].t}
                                            </code>
                                            {row.steps[0].d ? <span className="truncate text-[12px] text-(--ds-text-faint) max-md:hidden">{row.steps[0].d}</span> : null}
                                        </>
                                    ) : (
                                        <ChevronRight className={cn('size-3 shrink-0 text-(--ds-text-faint) transition-transform duration-200 ease-out', groupsOpen[row.key] && 'rotate-90')} strokeWidth={2} />
                                    )}
                                </button>
                                {many && groupsOpen[row.key] ? (
                                    <ul className="mb-1 ml-5.5 flex flex-col gap-0.5">
                                        {row.steps.map((step, i) => (
                                            <li key={i} className="truncate font-ui-mono text-[12px]/5 text-(--ds-text-secondary)" title={step.t}>
                                                {step.t}
                                            </li>
                                        ))}
                                    </ul>
                                ) : null}
                            </li>
                        );
                    })}
                </ol>
            ) : null}
        </div>
    );
}
