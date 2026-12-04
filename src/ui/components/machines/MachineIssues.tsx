/** resources/js/components/machines/MachineIssues.vue */
import { Check } from 'lucide-react';
import { useState } from 'react';
import AskAiButton from '@/ui/components/workspace/AskAiButton';
import type { HealthIssue } from '@/ui/lib/healthIssues';
import { trans } from '@/ui/lib/i18n';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import issueRoutes from '@/ui/routes/workspace/issues';

const dot: Record<HealthIssue['severity'], string> = {
    critical: 'bg-(--ds-red)',
    warning: 'bg-(--ds-amber)',
    notice: 'bg-(--ds-text-faint)',
};

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

export default function MachineIssues({ issues }: { issues: HealthIssue[] }) {
    const page = usePage<{
        workspace: { slug: string };
        workspaceAccess?: { permissions: string[] };
    }>();

    const shown = issues.filter((issue) => issue.ask && issue.severity !== 'notice');

    const canDismiss = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;
    const [dismissing, setDismissing] = useState<string[]>([]);

    function dismiss(id: string): void {
        setDismissing([id]);
        router.post(
            onWorkspace(issueRoutes.dismiss(page.props.workspace.slug)).url,
            { ids: [id] },
            {
                preserveScroll: true,
                preserveState: true,
                only: ['issues'],
                onFinish: () => setDismissing([]),
            },
        );
    }

    if (!shown.length) return null;

    return (
        <section className="ds-tile divide-y divide-(--ds-divider)" aria-label={trans('Needs attention')}>
            {shown.map((issue) => (
                <div key={issue.id} className="flex items-center gap-3 px-4 py-3 max-sm:flex-col max-sm:items-start">
                    <span className={cn('size-2 shrink-0 rounded-full max-sm:hidden', dot[issue.severity])} aria-label={issue.severity} />
                    <div className="min-w-0 grow">
                        <p className="text-[13px]/5 font-medium text-(--ds-text)">{issue.title}</p>
                        <p className="line-clamp-1 text-[13px]/5 text-(--ds-text-secondary)" title={issue.detail}>
                            {issue.detail}
                        </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                        <AskAiButton prompt={issue.ask!} />
                        <Link href={workspacePath(issue.href)} className={cn('ds-raised-button shrink-0 text-[13px]!', focusRing)}>
                            {issue.action}
                        </Link>
                        {canDismiss ? (
                            <button
                                type="button"
                                className={cn('ds-raised-button flex size-8 shrink-0 cursor-pointer items-center justify-center p-0! disabled:opacity-50', focusRing)}
                                disabled={dismissing.includes(issue.id)}
                                title={trans('Mark as read')}
                                aria-label={trans('Mark as read: :title', {
                                    title: String(issue.title),
                                })}
                                onClick={() => dismiss(issue.id)}
                            >
                                <Check className="size-3.5" strokeWidth={1.9} />
                            </button>
                        ) : null}
                    </div>
                </div>
            ))}
        </section>
    );
}
