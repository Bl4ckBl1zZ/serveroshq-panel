/** resources/js/components/saved-views/SavedViewTab.vue */
import { useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTab from '@/ui/components/dash/DashTab';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import SavedViewForm from '@/ui/components/saved-views/SavedViewForm';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { Popover, PopoverAnchor, PopoverContent } from '@/ui/components/ui/popover';
import type { SavedView, SavedViewFilters, SavedViews } from '@/ui/composables/useSavedViews';
import { trans } from '@/ui/lib/i18n';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';

export default function SavedViewTab<F extends SavedViewFilters>({ view, views, icon = 'filter-fill' }: { view: SavedView<F>; views: SavedViews<F>; icon?: FilledIconName }) {
    const active = views.active?.id === view.id;
    const changed = active && views.changed;
    const matches = views.matches(view);

    const [menuOpen, setMenuOpen] = useState(false);
    const fromChevron = useRef(false);
    const next = useRef<'rename' | 'delete' | null>(null);
    const [renaming, setRenaming] = useState(false);
    const [renameError, setRenameError] = useState<string | null>(null);
    const [deleting, setDeleting] = useState(false);

    function onPointerDown(event: PointerEvent<HTMLButtonElement>): void {
        fromChevron.current = event.target instanceof Element && event.target.closest('[data-view-menu]') !== null;
    }

    function onMenu(open: boolean): void {
        const chevron = fromChevron.current;
        fromChevron.current = false;
        if (open && !active && !chevron) {
            views.select(view);

            return;
        }
        setMenuOpen(open);
    }

    function after(action: 'rename' | 'delete'): void {
        next.current = action;
    }

    function onMenuClosed(event: Event): void {
        if (next.current === null) return;
        event.preventDefault();
        if (next.current === 'rename') {
            setRenameError(null);
            setRenaming(true);
        } else {
            setDeleting(true);
        }
        next.current = null;
    }

    async function run(work: Promise<Record<string, string> | null>): Promise<boolean> {
        const errors = await work;
        if (errors) {
            toast.error(Object.values(errors)[0] ?? trans('That didn’t work.'));
        }

        return !errors;
    }

    async function rename(name: string): Promise<void> {
        const errors = await views.rename(view, name);
        if (errors) {
            setRenameError(Object.values(errors)[0] ?? null);

            return;
        }
        setRenaming(false);
    }

    async function remove(): Promise<void> {
        if (await run(views.remove(view))) setDeleting(false);
    }

    return (
        <>
            <Popover open={renaming} onOpenChange={setRenaming}>
                <PopoverAnchor className="flex shrink-0">
                    <DropdownMenu open={menuOpen} onOpenChange={onMenu}>
                        <DropdownMenuTrigger asChild>
                            <DashTab
                                label={view.name}
                                icon={icon}
                                active={active}
                                onPointerDown={onPointerDown}
                                onContextMenu={(e) => {
                                    e.preventDefault();
                                    setMenuOpen(true);
                                }}
                                suffix={
                                    <>
                                        {changed ? <span className="size-1.5 shrink-0 rounded-full bg-status-pending" title={trans('Changed')} /> : null}
                                        {changed ? <span className="sr-only">{trans('Changed')}</span> : null}
                                        <span
                                            data-view-menu
                                            className={cn(
                                                '-mr-1 flex size-4 shrink-0 items-center justify-center rounded-[4px] transition-colors hover:bg-surface-hover hover:text-fg-secondary',
                                                active ? 'text-fg-muted' : 'text-fg-faint',
                                            )}
                                        >
                                            <FilledIcon name="chevron-down" size={12} />
                                        </span>
                                    </>
                                }
                            />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="ds-modal min-w-52 font-ui" align="start" onCloseAutoFocus={onMenuClosed}>
                            {changed ? (
                                <>
                                    <DropdownMenuItem onSelect={() => void run(views.save(view))}>{trans('Save changes')}</DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => views.revert()}>{trans('Revert')}</DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                </>
                            ) : !active ? (
                                <DropdownMenuItem disabled={matches} onSelect={() => void run(views.save(view))}>
                                    {trans('Update with current filters')}
                                </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem onSelect={() => after('rename')}>{trans('Rename')}</DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => void run(views.duplicate(view))}>{trans('Duplicate')}</DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem variant="destructive" onSelect={() => after('delete')}>
                                {trans('Delete')}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </PopoverAnchor>
                <PopoverContent
                    align="start"
                    sideOffset={2}
                    collisionPadding={12}
                    className="workspace-panel ds-modal z-50 overflow-hidden text-fg-primary data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
                >
                    <SavedViewForm title={trans('Rename view')} name={view.name} submitLabel={trans('Save')} busy={views.busy} error={renameError} onSubmit={rename} onCancel={() => setRenaming(false)} />
                </PopoverContent>
            </Popover>

            <Dialog open={deleting} onOpenChange={setDeleting}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-fg-primary sm:max-w-md">
                    <div className="flex flex-col gap-4 p-5">
                        <div className="flex flex-col gap-1">
                            <DialogTitle className="text-[15px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Delete “:name”?', { name: view.name })}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-pretty text-fg-tertiary">{trans('This only removes the saved view. Nothing in the list changes.')}</DialogDescription>
                        </div>
                        <div className="flex justify-end gap-2">
                            <DashButton label={trans('Cancel')} onClick={() => setDeleting(false)} />
                            <DashButton variant="danger" label={trans('Delete view')} loading={views.busy} onClick={() => void remove()} />
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
