'use client';

import { X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import * as React from 'react';
import { Button } from '@/ui/components/ui/button';
import { cn } from '@/ui/lib/utils';

export function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
    return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

export function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
    return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

export function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
    return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

export function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
    return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

export function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
    return (
        <DialogPrimitive.Overlay
            data-slot="dialog-overlay"
            className={cn(
                'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/80',
                className,
            )}
            {...props}
        />
    );
}

/**
 * In the phone layout (html.mobile-ui, under 768px) every dialog is a bottom sheet (app.css), with
 * a handle at the top to drag it closed the way a phone's own sheets close. Elsewhere the handle
 * isn't drawn and none of this runs.
 */
function DialogGrab() {
    const close = React.useRef<HTMLButtonElement>(null);
    const held = React.useRef<{ sheet: HTMLElement; startY: number; startedAt: number; dragged: number } | null>(null);

    function grab(event: React.TouchEvent<HTMLElement>): void {
        const sheet = event.currentTarget.closest<HTMLElement>("[data-slot='dialog-content']");
        if (!sheet) return;

        held.current = { sheet, startY: event.touches[0].clientY, startedAt: performance.now(), dragged: 0 };
        sheet.style.transition = 'none';
    }

    function drag(event: React.TouchEvent<HTMLElement>): void {
        const now = held.current;
        if (!now) return;

        now.dragged = Math.max(0, event.touches[0].clientY - now.startY);
        now.sheet.style.transform = `translateY(${now.dragged}px)`;
    }

    function release(): void {
        const now = held.current;
        held.current = null;
        if (!now) return;

        const { sheet, dragged, startedAt } = now;
        // Far enough, or a quick flick down: it goes. Otherwise it springs back.
        const speed = dragged / Math.max(1, performance.now() - startedAt);
        if (dragged > 120 || (dragged > 40 && speed > 0.5)) {
            sheet.style.transition = 'transform 200ms cubic-bezier(0.4, 0, 1, 1)';
            sheet.style.transform = 'translateY(100%)';
            window.setTimeout(() => {
                // It's already off screen, so the usual closing animation would only jump it back.
                sheet.style.animation = 'none';
                close.current?.click();
                window.setTimeout(() => {
                    sheet.style.removeProperty('animation');
                    sheet.style.removeProperty('transform');
                    sheet.style.removeProperty('transition');
                }, 400);
            }, 190);

            return;
        }

        sheet.style.transition = 'transform 280ms cubic-bezier(0.32, 0.72, 0, 1)';
        sheet.style.transform = '';
    }

    return (
        <div data-slot="dialog-grab" aria-hidden="true" onTouchStart={grab} onTouchMove={drag} onTouchEnd={release} onTouchCancel={release}>
            <span />
            {/* Radix keeps the dialog's own close to itself, so the drag presses this. */}
            <DialogPrimitive.Close ref={close} hidden tabIndex={-1} />
        </div>
    );
}

export function DialogContent({
    className,
    children,
    showCloseButton = true,
    ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & { showCloseButton?: boolean }) {
    return (
        <DialogPortal>
            <DialogOverlay />
            <DialogPrimitive.Content
                data-slot="dialog-content"
                className={cn(
                    'bg-background data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid grid-cols-1 w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-lg border p-6 shadow-lg duration-200 sm:max-w-lg',
                    className,
                )}
                {...props}
            >
                <DialogGrab />

                {children}

                {showCloseButton && (
                    <DialogPrimitive.Close
                        data-slot="dialog-close"
                        className="absolute top-4 right-4 cursor-pointer rounded-md opacity-70 transition-opacity outline-none hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring) disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
                    >
                        <X className="mi-close" />
                        <span className="sr-only">Close</span>
                    </DialogPrimitive.Close>
                )}
            </DialogPrimitive.Content>
        </DialogPortal>
    );
}

/** A dialog that scrolls with the page when it is taller than the window. */
export function DialogScrollContent({
    className,
    children,
    onPointerDownOutside,
    ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) {
    return (
        <DialogPortal>
            <DialogPrimitive.Overlay className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/80  data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0">
                <DialogPrimitive.Content
                    className={cn(
                        'relative z-50 grid w-full max-w-lg my-8 gap-4 border border-border bg-background p-6 shadow-lg duration-200 sm:rounded-lg md:w-full',
                        className,
                    )}
                    onPointerDownOutside={(event) => {
                        // A click on the overlay's scrollbar is not a click outside.
                        const originalEvent = event.detail.originalEvent;
                        const target = originalEvent.target as HTMLElement;
                        if (originalEvent.offsetX > target.clientWidth || originalEvent.offsetY > target.clientHeight) {
                            event.preventDefault();
                        }
                        onPointerDownOutside?.(event);
                    }}
                    {...props}
                >
                    {children}

                    <DialogPrimitive.Close className="absolute top-4 right-4 p-0.5 transition-colors rounded-md hover:bg-secondary">
                        <X className="w-4 h-4" />
                        <span className="sr-only">Close</span>
                    </DialogPrimitive.Close>
                </DialogPrimitive.Content>
            </DialogPrimitive.Overlay>
        </DialogPortal>
    );
}

export function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
    return <div data-slot="dialog-header" className={cn('flex flex-col gap-2 text-center sm:text-left', className)} {...props} />;
}

export function DialogFooter({
    className,
    showCloseButton = false,
    children,
    ...props
}: React.ComponentProps<'div'> & { showCloseButton?: boolean }) {
    return (
        <div data-slot="dialog-footer" className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)} {...props}>
            {children}
            {showCloseButton && (
                <DialogPrimitive.Close asChild>
                    <Button variant="outline">Close</Button>
                </DialogPrimitive.Close>
            )}
        </div>
    );
}

export function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
    return <DialogPrimitive.Title data-slot="dialog-title" className={cn('text-lg leading-none font-semibold', className)} {...props} />;
}

export function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
    return (
        <DialogPrimitive.Description data-slot="dialog-description" className={cn('text-muted-foreground text-sm', className)} {...props} />
    );
}
