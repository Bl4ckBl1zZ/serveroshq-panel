/** resources/js/components/home/HomeNotice.vue */
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

export default function HomeNotice({
    href,
    title,
    detail,
    action,
    tone = 'blue',
}: {
    href: string;
    title: string;
    detail?: string | null;
    action: string;
    tone?: 'blue' | 'amber';
}) {
    return (
        <Link
            href={href}
            className="dash-card flex items-center gap-3 px-[18px] py-3 transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
        >
            <span className="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
                <span className={cn('size-3.5 rounded-full border-2', tone === 'amber' ? 'border-status-pending' : 'border-dash-blue')} />
            </span>
            <span className="min-w-0 grow truncate text-[13px]/5">
                <span className="font-medium text-fg-primary">{title}</span>
                {detail ? <span className="text-fg-tertiary"> · {detail}</span> : null}
            </span>
            <span className="flex shrink-0 items-center gap-1 text-[12px]/4 font-medium text-fg-tertiary">
                {action}
                <FilledIcon name="chevron-right" size={14} />
            </span>
        </Link>
    );
}
