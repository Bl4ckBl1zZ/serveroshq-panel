/** resources/js/components/home/HomeIssues.vue */
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import { issueHref } from '@/ui/components/home/home';
import { useAssistant } from '@/ui/composables/useAssistant';
import type { HealthIssue } from '@/ui/lib/healthIssues';
import { trans } from '@/ui/lib/i18n';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import issueRoutes from '@/ui/routes/workspace/issues';

const SHOWN = 4;

const tone: Record<HealthIssue['severity'], string> = {
    critical: 'bg-status-down',
    warning: 'bg-status-pending',
    notice: 'bg-fg-faint',
};

function clockNow(): number {
    return Date.now();
}

function since(iso: string | null): string | null {
    if (!iso) return null;
    const seconds = Math.max(0, Math.round((clockNow() - new Date(iso).getTime()) / 1000));
    if (seconds < 60) return trans('just now');
    if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} h`;

    return `${Math.floor(seconds / 86400)} d`;
}

export default function HomeIssues({ issues, canDismiss }: { issues: HealthIssue[]; canDismiss: boolean }) {
    const page = usePage<{ workspace: { slug: string; url: string }; workspaceBase?: string | null }>();
    const assistant = useAssistant();

    const [expanded, setExpanded] = useState(false);
    const shown = expanded ? issues : issues.slice(0, SHOWN);
    const [dismissing, setDismissing] = useState<string[]>([]);

    function href(path: string): string {
        if (/^https?:\/\//.test(path)) {
            return issueHref(path, page.props.workspace.url);
        }
        const base = page.props.workspaceBase ?? '';
        if (base && path.startsWith(`${base}/`)) {
            return path;
        }

        return workspacePath(path);
    }

    function dismiss(ids: string[]): void {
        setDismissing(ids);
        router.post(
            onWorkspace(issueRoutes.dismiss(page.props.workspace.slug)).url,
            { ids },
            {
                preserveScroll: true,
                preserveState: true,
                only: ['issues'],
                onFinish: () => setDismissing([]),
            },
        );
    }

    return (
        <section className="dash-card" aria-labelledby="issues-heading">
            <div className="flex items-center gap-2 px-[18px] py-3">
                <h2 id="issues-heading" className="text-[14px]/5 font-medium text-fg-primary">
                    {trans('Needs attention')}
                </h2>
                <span className="text-[13px]/5 text-fg-tertiary tabular-nums">{issues.length}</span>
                {canDismiss && issues.length > 1 ? (
                    <button
                        type="button"
                        className="ml-auto cursor-pointer rounded-md text-[12px]/4 font-medium text-fg-muted transition-colors hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:opacity-50"
                        disabled={dismissing.length > 0}
                        onClick={() => dismiss(issues.map((issue) => issue.id))}
                    >
                        {trans('Mark all as read')}
                    </button>
                ) : null}
            </div>
            <ul>
                {shown.map((issue) => {
                    const ago = since(issue.since);

                    return (
                        <li key={issue.id} className="relative flex items-center gap-3 border-t-[0.5px] border-edge-tabs px-[18px] py-3 transition-colors hover:bg-surface-hover">
                            <span className="flex size-5 shrink-0 items-center justify-center" aria-label={issue.severity}>
                                <span className={cn('size-2 rounded-full', tone[issue.severity])} />
                            </span>
                            <Link
                                href={href(issue.href)}
                                className="flex min-w-0 grow flex-col items-start text-left after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-(--ds-ring)"
                            >
                                <span className="max-w-full truncate text-[13px]/5 font-medium text-fg-primary">
                                    {issue.title}{' '}
                                    {ago ? (
                                        <span className="ml-1 font-normal text-fg-muted tabular-nums" suppressHydrationWarning>
                                            {ago}
                                        </span>
                                    ) : null}
                                </span>
                                <span className="max-w-full truncate text-[12px]/4 text-pretty text-fg-tertiary">{issue.detail}</span>
                            </Link>
                            <div className="relative flex shrink-0 items-center gap-1.5">
                                {issue.ask ? (
                                    <DashButton
                                        size="sm"
                                        icon={Sparkles}
                                        label={trans('Fix with Ask AI')}
                                        disabled={assistant.streaming}
                                        className="max-md:hidden!"
                                        onClick={() => void assistant.askAbout(issue.ask as string)}
                                    />
                                ) : null}
                                <DashButton size="sm" href={href(issue.href)} label={issue.action} />
                                {canDismiss ? (
                                    <DashButton
                                        size="sm"
                                        icon="check"
                                        disabled={dismissing.includes(issue.id)}
                                        title={trans('Mark as read')}
                                        aria-label={trans('Mark as read: :title', { title: String(issue.title) })}
                                        onClick={() => dismiss([issue.id])}
                                    />
                                ) : null}
                            </div>
                        </li>
                    );
                })}
            </ul>
            {issues.length > SHOWN ? (
                <button
                    type="button"
                    className="w-full cursor-pointer border-t-[0.5px] border-edge-tabs px-[18px] py-2.5 text-left text-[12px]/4 font-medium text-fg-tertiary transition-colors hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                    onClick={() => setExpanded(!expanded)}
                >
                    {expanded ? trans('Show fewer') : trans('Show :value more', { value: String(issues.length - SHOWN) })}
                </button>
            ) : null}
        </section>
    );
}
