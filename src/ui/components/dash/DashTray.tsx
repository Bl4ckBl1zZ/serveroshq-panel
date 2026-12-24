/** resources/js/components/dash/DashTray.vue */
import { createElement, useId } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { cn } from '@/ui/lib/utils';

type Props = Omit<HTMLAttributes<HTMLElement>, 'title'> & {
    /** A filled icon's name, or a node (the #icon slot). */
    icon?: FilledIconName | ReactNode;
    title?: ReactNode;
    meta?: ReactNode;
    as?: string;
    panelClass?: string;
    /** Puts the meta on its own line under the title, for a sentence too long to sit beside it. */
    stacked?: boolean;
    /** The #actions slot. */
    actions?: ReactNode;
};

export default function DashTray({ icon, title = '', meta = null, as = 'section', panelClass = '', stacked = false, actions, className, children, ...rest }: Props) {
    const headingId = useId();
    const titled = title !== '' && title !== null && title !== undefined && title !== false;
    const hasMeta = meta !== null && meta !== undefined && meta !== '' && meta !== false;

    const mark = typeof icon === 'string' ? <FilledIcon name={icon as FilledIconName} size={15} className="text-fg-muted" /> : (icon ?? null);
    const heading = titled ? (
        <h2 id={headingId} className={cn('min-w-0 shrink-0 truncate text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary', stacked && 'max-w-full')}>
            {title}
        </h2>
    ) : null;
    const detail = hasMeta ? <span className={cn('min-w-0 text-[13px]/5 tracking-[-0.005em] text-fg-muted', stacked ? 'text-pretty' : 'truncate')}>{meta}</span> : null;

    return createElement(
        as,
        {
            ...rest,
            className: cn('flex min-w-0 flex-col rounded-[14px] border-[0.5px] border-edge-tray bg-surface-tray px-[5px] pb-[5px] shadow-card', className),
            'aria-labelledby': titled ? headingId : undefined,
        },
        <header className={cn('flex min-h-[43px] min-w-0 items-center gap-[9px] pt-3 pr-[11px] pb-[11px] pl-[13px]', stacked && 'max-sm:flex-wrap max-sm:gap-y-3')}>
            {stacked ? (
                <>
                    {mark ? <span className="flex h-5 shrink-0 items-center self-start">{mark}</span> : null}
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5 max-sm:basis-[calc(100%-24px)]">
                        {heading}
                        {detail}
                    </div>
                    {actions ? <div className="flex shrink-0 items-center gap-[9px] max-sm:w-full max-sm:pl-6">{actions}</div> : null}
                </>
            ) : (
                <>
                    {mark}
                    {heading}
                    {detail}
                    <span className="grow" />
                    {actions}
                </>
            )}
        </header>,
        <div className={cn('flex min-h-0 grow flex-col overflow-hidden rounded-[10px] border-[0.5px] border-edge-tray-panel bg-surface-tray-panel shadow-[0_-0.5px_0_var(--dash-tray-panel-lip)]', panelClass)}>{children}</div>,
    );
}
