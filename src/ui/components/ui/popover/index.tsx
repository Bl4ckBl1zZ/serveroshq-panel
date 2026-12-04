'use client';

import { Popover as PopoverPrimitive } from 'radix-ui';
import * as React from 'react';

/**
 * The app's popovers bring their own look (the Vue pages used reka's Popover
 * directly), so PopoverContent adds no classes and no offsets of its own.
 */
export function Popover({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Root>) {
    return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

export function PopoverTrigger({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
    return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

export function PopoverAnchor({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
    return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />;
}

export function PopoverClose({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Close>) {
    return <PopoverPrimitive.Close data-slot="popover-close" {...props} />;
}

export const PopoverPortal = PopoverPrimitive.Portal;

/** Portalled. Pass portal={false} to render it in place. */
export function PopoverContent({
    portal = true,
    style,
    ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content> & { portal?: boolean }) {
    const content = (
        <PopoverPrimitive.Content
            data-slot="popover-content"
            // Class strings ported from the Vue pages read reka's names.
            style={
                {
                    '--reka-popover-content-available-height': 'var(--radix-popover-content-available-height)',
                    '--reka-popover-content-available-width': 'var(--radix-popover-content-available-width)',
                    '--reka-popover-content-transform-origin': 'var(--radix-popover-content-transform-origin)',
                    '--reka-popover-trigger-width': 'var(--radix-popover-trigger-width)',
                    '--reka-popover-trigger-height': 'var(--radix-popover-trigger-height)',
                    ...style,
                } as React.CSSProperties
            }
            {...props}
        />
    );

    return portal ? <PopoverPrimitive.Portal>{content}</PopoverPrimitive.Portal> : content;
}
