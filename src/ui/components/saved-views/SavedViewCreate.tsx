/** resources/js/components/saved-views/SavedViewCreate.vue */
import { useState } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import SavedViewForm from '@/ui/components/saved-views/SavedViewForm';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/components/ui/popover';
import type { SavedViewFilters, SavedViews, SavedViewSummaryRow } from '@/ui/composables/useSavedViews';
import { trans } from '@/ui/lib/i18n';

export default function SavedViewCreate<F extends SavedViewFilters>({ views, name, summary }: { views: SavedViews<F>; name: string; summary: SavedViewSummaryRow[] }) {
    const [open, setOpen] = useState(false);
    const [error, setError] = useState<string | null>(null);

    function onOpenChange(isOpen: boolean): void {
        if (isOpen) setError(null);
        setOpen(isOpen);
    }

    async function save(value: string): Promise<void> {
        const errors = await views.create(value);
        if (errors) {
            setError(Object.values(errors)[0] ?? null);

            return;
        }
        setOpen(false);
    }

    return (
        <Popover open={open} onOpenChange={onOpenChange}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    className="flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-fg-muted transition-colors hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:text-fg-secondary"
                    aria-label={trans('Save a view')}
                >
                    <FilledIcon name="plus-fill" />
                </button>
            </PopoverTrigger>
            <PopoverContent
                align="start"
                sideOffset={8}
                collisionPadding={12}
                className="workspace-panel ds-modal z-50 overflow-hidden text-fg-primary data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
            >
                {/* Mounted per opening, like reka's content, so the name starts fresh. */}
                <SavedViewForm title={trans('Save this view')} name={name} summary={summary} submitLabel={trans('Save view')} busy={views.busy} error={error} onSubmit={save} onCancel={() => setOpen(false)} />
            </PopoverContent>
        </Popover>
    );
}
