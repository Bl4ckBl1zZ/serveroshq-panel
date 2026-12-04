/** resources/js/components/home/HomeAttention.vue */
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import { issueHref } from '@/ui/components/home/home';
import type { HomeIssue } from '@/ui/components/home/home';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { useAssistant } from '@/ui/composables/useAssistant';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import issueRoutes from '@/ui/routes/workspace/issues';

const SHOWN = 4;

const tone: Record<HomeIssue['severity'], string> = {
    critical: 'bg-status-down',
    warning: 'bg-[#d4900f] dark:bg-[#f5a833]',
    notice: 'bg-fg-faint',
};

function action(issue: HomeIssue): string {
    return issue.action.startsWith('Open ') ? trans('Open') : issue.action;
}

export default function HomeAttention({ issues, canDismiss, className }: { issues: HomeIssue[]; canDismiss: boolean; className?: string }) {
    const page = usePage<{ workspace: { slug: string; url: string } }>();
    const assistant = useAssistant();

    const [expanded, setExpanded] = useState(false);
    const [opened, setOpened] = useState<string | null>(null);
    const [dismissing, setDismissing] = useState<string[]>([]);

    const shown = expanded ? issues : issues.slice(0, SHOWN);
    const rest = expanded ? [] : issues.slice(SHOWN);
    const dismissible = issues.filter((issue) => issue.dismissible);

    const restLine = (() => {
        const titles = rest.slice(0, 2).map((issue) => issue.title);
        const others = rest.length - titles.length;
        const list = others > 0 ? [...titles, trans(':count others', { count: String(others) })].join(' · ') : titles.join(' · ');

        return trans(':count more: :list', { count: String(rest.length), list });
    })();

    function dismiss(ids: string[]): void {
        setDismissing(ids);
        router.post(
            onWorkspace(issueRoutes.dismiss(page.props.workspace.slug)).url,
            { ids },
            {
                preserveScroll: true,
                preserveState: true,
                only: ['issues', 'overview'],
                onFinish: () => setDismissing([]),
            },
        );
    }

    return (
        <DashTray
            icon="info-fill"
            title={trans('Needs a look')}
            meta={issues.length ? issues.length : null}
            className={className}
            actions={
                <>
                    {expanded && canDismiss && dismissible.length > 1 ? (
                        <button
                            type="button"
                            className="cursor-pointer rounded-md text-[13px]/5 tracking-[-0.005em] text-fg-muted transition-colors hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:opacity-50"
                            disabled={dismissing.length > 0}
                            onClick={() => dismiss(dismissible.map((issue) => issue.id))}
                        >
                            {trans('Mark all as read')}
                        </button>
                    ) : null}
                    <button
                        type="button"
                        className="flex cursor-pointer items-center gap-[9px] rounded-md text-[13px]/5 tracking-[-0.005em] text-fg-secondary transition-colors hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:cursor-default disabled:text-fg-muted"
                        aria-expanded={expanded}
                        disabled={issues.length === 0}
                        onClick={() => setExpanded(!expanded)}
                    >
                        {expanded ? trans('Show fewer') : trans('View all')}
                        <FilledIcon name={expanded ? 'chevron-up' : 'chevron-right'} size={14} className="text-fg-muted" />
                    </button>
                </>
            }
        >
            {issues.length ? (
                <ul>
                    {shown.map((issue) => (
                        <li key={issue.id} className="group flex items-center gap-3 border-b-[0.5px] border-edge-tabs py-2.5 pr-3 pl-4">
                            <span className={cn('size-2 shrink-0 rounded-full', tone[issue.severity])} role="img" aria-label={issue.severity} />
                            <button
                                type="button"
                                className="flex min-w-0 grow cursor-pointer flex-col items-start text-left focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                aria-expanded={opened === issue.id}
                                onClick={() => setOpened(opened === issue.id ? null : issue.id)}
                            >
                                <span className="max-w-full truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{issue.title}</span>
                                <span className={cn('max-w-full text-[12px]/4 tracking-[-0.005em] text-pretty text-fg-tertiary', opened !== issue.id && 'truncate')}>
                                    {opened === issue.id ? issue.detail : issue.brief}
                                </span>
                            </button>
                            <div className="flex shrink-0 items-center gap-1.5">
                                {issue.ask ? (
                                    <DashButton
                                        size="sm"
                                        icon={Sparkles}
                                        disabled={assistant.streaming}
                                        title={trans('Fix with Ask AI')}
                                        aria-label={trans('Fix with Ask AI: :title', { title: issue.title })}
                                        className="focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
                                        onClick={() => void assistant.askAbout(issue.ask as string)}
                                    />
                                ) : null}
                                {canDismiss && issue.dismissible ? (
                                    <DashButton
                                        size="sm"
                                        icon="check"
                                        disabled={dismissing.includes(issue.id)}
                                        title={trans('Mark as read')}
                                        aria-label={trans('Mark as read: :title', { title: issue.title })}
                                        className="focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
                                        onClick={() => dismiss([issue.id])}
                                    />
                                ) : null}
                                {issue.linked ? (
                                    <a
                                        href={issue.linked.url}
                                        target="_blank"
                                        rel="noopener"
                                        className="flex h-6 items-center gap-1 rounded-[6px] px-1.5 font-ui-mono text-[12px]/4 text-fg-secondary hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                        title={trans('Its issue in Linear')}
                                    >
                                        {issue.linked.key}
                                        <FilledIcon name="open-fill" size={11} className="text-fg-muted" />
                                    </a>
                                ) : null}
                                <DashButton size="sm" href={issueHref(issue.href, page.props.workspace.url)} label={action(issue)} />
                            </div>
                        </li>
                    ))}
                    {rest.length ? (
                        <li>
                            <button
                                type="button"
                                className="w-full cursor-pointer truncate pt-2.5 pr-4 pb-[11px] pl-9 text-left text-[12px]/4 tracking-[-0.005em] text-fg-muted transition-colors hover:text-fg-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
                                onClick={() => setExpanded(true)}
                            >
                                {restLine}
                            </button>
                        </li>
                    ) : !expanded ? (
                        <li className="truncate pt-2.5 pr-4 pb-[11px] pl-9 text-[12px]/4 tracking-[-0.005em] text-fg-muted">{trans('Nothing else needs a look.')}</li>
                    ) : null}
                </ul>
            ) : (
                <p className="flex grow items-center justify-center px-4 py-10 text-[13px]/5 text-fg-muted">{trans('Nothing needs a look right now.')}</p>
            )}
        </DashTray>
    );
}
