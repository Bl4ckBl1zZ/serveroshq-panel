/** resources/js/components/workspace/WorkspacePage.vue */
import type { ReactNode } from 'react';
import { cn } from '@/ui/lib/utils';

type Props = {
    title: string;
    description?: string;
    toolbar?: boolean;
    /** The header already names the page: keep the heading for screen readers only. */
    quiet?: boolean;
    /** The #title slot (replaces the h1). */
    titleSlot?: ReactNode;
    /** The #description slot. */
    descriptionSlot?: ReactNode;
    actions?: ReactNode;
    tabs?: ReactNode;
    children?: ReactNode;
};

export default function WorkspacePage({ title, description, toolbar, quiet, titleSlot, descriptionSlot, actions, tabs, children }: Props) {
    return (
        <div
            data-theme-part="page"
            className={cn('workspace-panel @container flex min-h-full w-full flex-col px-4 pt-8 pb-12 font-ui text-(--ds-text) sm:px-8', toolbar ? 'gap-4' : 'gap-6', quiet && 'pt-5!')}
        >
            <header data-theme-part="page-header" className="flex flex-col gap-5">
                {quiet ? (
                    <h1 className="sr-only">{title}</h1>
                ) : (
                    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
                        <div className="flex min-w-0 flex-1 basis-80 flex-col gap-1">
                            {titleSlot ?? (
                                <h1 data-theme-part="page-title" className="text-[21px]/7 font-semibold tracking-[-0.01em]">
                                    {title}
                                </h1>
                        )}
                        {description || descriptionSlot ? <p className="text-[14px]/5 text-(--ds-text-muted)">{descriptionSlot ?? description}</p> : null}
                    </div>
                    {actions && !tabs ? <div className="ds-page-actions flex flex-wrap items-center gap-2 max-sm:w-full">{actions}</div> : null}
                </div>
                )}

                {tabs ? (
                    <div className="flex flex-wrap items-center gap-2 @min-[1190px]:flex-nowrap">
                        <div className="max-w-full min-w-0 max-sm:w-full @min-[1190px]:shrink-0">{tabs}</div>
                        {actions ? (
                            <div className="ds-page-actions ml-auto flex grow flex-wrap items-center justify-end gap-2 @min-[1190px]:min-w-0 @min-[1190px]:flex-nowrap @min-[1190px]:[&>*:not(label)]:shrink-0 [&>label]:grow @min-[1190px]:[&>label]:grow-0">
                                {actions}
                            </div>
                        ) : null}
                    </div>
                ) : null}
            </header>

            {children}
        </div>
    );
}
