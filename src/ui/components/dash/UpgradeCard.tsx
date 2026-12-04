/* eslint-disable @next/next/no-img-element -- fixed-size decorative art, as in the Vue component */
/** resources/js/components/dash/UpgradeCard.vue */
import close from '@/ui/components/dash/assets/close-small.svg';
import DashButton from '@/ui/components/dash/DashButton';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

export default function UpgradeCard({
    title,
    description,
    actionLabel,
    href,
    external = false,
    dismissible = true,
    onDismiss,
    onAction,
    className,
}: {
    title: string;
    description?: string;
    actionLabel: string;
    href?: string;
    external?: boolean;
    dismissible?: boolean;
    onDismiss?: () => void;
    onAction?: () => void;
    className?: string;
}) {
    return (
        <div className={cn('relative flex w-full flex-col overflow-clip rounded-[9px] border-[0.5px] border-edge-row bg-surface-main shadow-card', className)}>
            <img src="/images/dash/upgrade-art.svg" alt="" width="200" height="64" className="h-16 w-[200px] max-w-none shrink-0" draggable="false" />
            <div className="flex flex-col gap-0.5 px-3 pt-0.5 pb-3">
                <p className="text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary">{title}</p>
                {description ? <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{description}</p> : null}
                <div className="pt-2.5">
                    <DashButton size="sm" block href={href} external={external} label={actionLabel} onClick={() => onAction?.()} />
                </div>
            </div>
            {dismissible ? (
                <button
                    type="button"
                    className="absolute top-[5.5px] right-[5.5px] flex size-5 cursor-pointer items-center justify-center rounded-[5px] text-fg-faint transition-colors hover:bg-surface-raised hover:text-fg-tertiary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                    aria-label={trans('Dismiss')}
                    onClick={() => onDismiss?.()}
                >
                    <span className="flex size-3" aria-hidden="true" dangerouslySetInnerHTML={{ __html: close }} />
                </button>
            ) : null}
        </div>
    );
}
