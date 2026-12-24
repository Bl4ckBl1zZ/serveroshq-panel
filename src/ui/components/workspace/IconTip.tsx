/** resources/js/components/workspace/IconTip.vue */
import { Tooltip as TooltipPrimitive } from 'radix-ui';
import type { ReactElement } from 'react';
import { Tooltip, TooltipProvider, TooltipTrigger } from '@/ui/components/ui/tooltip';

export default function IconTip({
    label,
    hint = null,
    side = 'bottom',
    align = 'center',
    children,
}: {
    label: string;
    hint?: string | null;
    side?: 'top' | 'bottom' | 'left' | 'right';
    align?: 'start' | 'center' | 'end';
    /** The one element the tooltip is for. */
    children: ReactElement;
}) {
    return (
        <TooltipProvider delayDuration={150} skipDelayDuration={300}>
            <Tooltip>
                <TooltipTrigger asChild>{children}</TooltipTrigger>
                <TooltipPrimitive.Portal>
                    <TooltipPrimitive.Content
                        side={side}
                        align={align}
                        sideOffset={6}
                        collisionPadding={8}
                        className="ds-modal z-50 max-w-60 rounded-lg! px-2.5 py-1.5 font-ui text-[12.5px]/4.5 text-(--ds-text) data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0"
                    >
                        <span className="block font-medium">{label}</span>
                        {hint ? <span className="mt-0.5 flex items-center gap-1.5 text-(--ds-text-muted)">{hint}</span> : null}
                    </TooltipPrimitive.Content>
                </TooltipPrimitive.Portal>
            </Tooltip>
        </TooltipProvider>
    );
}
