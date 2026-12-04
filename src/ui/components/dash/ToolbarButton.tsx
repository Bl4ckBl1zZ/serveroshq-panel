import type { ComponentProps } from 'react';
import chevron from '@/ui/components/dash/assets/chevron-small.svg';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { cn } from '@/ui/lib/utils';

/** Spreads the rest onto the button, so it works as a Radix `asChild` trigger. */
export default function ToolbarButton({
    icon,
    label,
    menu = false,
    active = false,
    children,
    className,
    ...rest
}: Omit<ComponentProps<'button'>, 'type'> & {
    icon?: FilledIconName;
    label?: string;
    menu?: boolean;
    active?: boolean;
}) {
    return (
        <button
            type="button"
            {...rest}
            className={cn(
                'flex h-8 shrink-0 cursor-pointer items-center gap-[7px] rounded-[8px] border-[0.5px] border-edge-control bg-surface-control pr-3 pl-2.5 font-ui text-[13px]/5 font-medium tracking-[-0.01em] whitespace-nowrap transition-colors duration-150 hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring) data-[state=open]:text-fg-primary',
                active ? 'text-fg-primary' : 'text-fg-secondary',
                className,
            )}
        >
            {icon ? <FilledIcon name={icon} className="text-fg-muted" /> : null}
            {children ?? label}
            {menu ? <span className="flex size-[13px] shrink-0 text-fg-muted" aria-hidden="true" dangerouslySetInnerHTML={{ __html: chevron }} /> : null}
        </button>
    );
}
