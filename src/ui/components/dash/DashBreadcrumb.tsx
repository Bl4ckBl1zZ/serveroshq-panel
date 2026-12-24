/* eslint-disable @next/next/no-img-element -- a crumb's own image, as in the Vue component */
/** resources/js/components/dash/DashBreadcrumb.vue */
import separator from '@/ui/components/dash/assets/crumb-separator.svg';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { DashCrumb } from '@/ui/composables/useDashShell';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

export default function DashBreadcrumb({ crumbs, leading = true, className }: { crumbs: DashCrumb[]; leading?: boolean; className?: string }) {
    return (
        <ol className={cn('flex min-w-0 items-center gap-2.5', className)}>
            {crumbs.map((crumb, index) => {
                const last = index === crumbs.length - 1;
                const linkClass = cn(
                    'flex min-w-0 items-center gap-1.5 rounded-[5px] text-[13px]/5 font-medium tracking-[-0.01em] whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)',
                    last ? 'text-fg-primary' : 'text-fg-secondary transition-colors hover:text-fg-primary',
                );
                const inner = (
                    <>
                        {crumb.image ? (
                            <img src={crumb.image} alt="" className="size-4 shrink-0 rounded-[4px] object-cover" />
                        ) : crumb.logo ? (
                            <BrandLogo name={crumb.logo} fallback={false} />
                        ) : crumb.icon ? (
                            <FilledIcon name={crumb.icon} className="text-fg-muted" />
                        ) : null}
                        <span className="truncate">{crumb.label}</span>
                    </>
                );

                return (
                    <li key={`${index}-${crumb.label}`} className={cn('flex min-w-0 items-center gap-2.5', last ? 'shrink' : 'shrink-0')}>
                        {leading || index > 0 ? <span className="flex h-[9px] w-1 shrink-0 overflow-visible text-fg-faint" aria-hidden="true" dangerouslySetInnerHTML={{ __html: separator }} /> : null}
                        {crumb.href && !last ? (
                            <Link href={crumb.href} prefetch cacheFor={['15s', '60s']} className={linkClass}>
                                {inner}
                            </Link>
                        ) : (
                            <span className={linkClass} aria-current={last ? 'page' : undefined}>
                                {inner}
                            </span>
                        )}
                    </li>
                );
            })}
        </ol>
    );
}
