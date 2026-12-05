/** resources/js/components/workspace/GroupDialog.vue */
import { Search } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import TickBox from '@/ui/components/workspace/TickBox';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';

export type GroupDialogItem<T> = {
    id: T;
    label: string;
    detail?: string;
    groupName?: string | null;
};

const labelClass = 'text-[13px]/5 font-medium text-(--ds-text-muted)';

export default function GroupDialog<Id extends string | number>({
    noun,
    items,
    editing,
    initialName,
    initialSelected,
    processing,
    errors,
    open = false,
    onOpenChange,
    onSave,
    onDelete,
    extra,
}: {
    noun: string;
    items: GroupDialogItem<Id>[];
    editing?: boolean;
    initialName?: string;
    initialSelected?: Id[];
    processing?: boolean;
    errors?: Record<string, string>;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    onSave?: (value: { name: string; ids: Id[] }) => void;
    onDelete?: () => void;
    extra?: ReactNode;
}) {
    const [name, setName] = useState('');
    const [chosen, setChosen] = useState<Set<Id>>(() => new Set());
    const [filter, setFilter] = useState('');

    useWatch(open, (isOpen) => {
        if (isOpen) {
            setName(initialName ?? '');
            setChosen(new Set(initialSelected ?? []));
            setFilter('');
        }
    });

    const needle = filter.trim().toLowerCase();
    const visible = items.filter((item) => !needle || `${item.label} ${item.detail ?? ''}`.toLowerCase().includes(needle));

    function toggle(id: Id, on: boolean): void {
        const next = new Set(chosen);

        if (on) {
            next.add(id);
        } else {
            next.delete(id);
        }

        setChosen(next);
    }

    function submit(): void {
        onSave?.({
            name: name.trim(),
            ids: items.map((item) => item.id).filter((id) => chosen.has(id)),
        });
    }

    // `parent` belongs to a field the caller adds in `extra`, which shows its own error.
    const itemsError = Object.entries(errors ?? {}).find(([key]) => key !== 'name' && key !== 'parent')?.[1];

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent className="workspace-panel ds-modal gap-0 overflow-hidden p-0 font-ui text-foreground sm:max-w-md">
                <form
                    className="flex min-w-0 flex-col"
                    onSubmit={(event) => {
                        event.preventDefault();
                        submit();
                    }}
                >
                    <div className="flex flex-col gap-1 px-5 pt-5">
                        <DialogTitle className="text-base/6 font-semibold">{editing ? trans('Edit group') : trans('New group')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                            {' ' + trans('Grouped :nouns show as one row with their combined stats. Click it to see what’s inside.', { noun }) + ' '}
                        </DialogDescription>
                    </div>

                    <div className="flex flex-col gap-4 p-5">
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="group-name" className={labelClass}>
                                {' ' + trans('Name') + ' '}
                            </label>
                            <Input id="group-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={60} placeholder={trans('Web stack')} autoComplete="off" required />
                            <InputError message={errors?.name} />
                        </div>

                        {extra}

                        <div className="flex flex-col gap-1.5">
                            <div className="flex items-center justify-between">
                                <span className={labelClass}>{noun[0].toUpperCase() + noun.slice(1)}s</span>
                                <span className="text-xs/4 text-(--ds-text-faint) tabular-nums">
                                    {trans(':size chosen', {
                                        size: String(items.filter((item) => chosen.has(item.id)).length),
                                    }) + ' '}
                                </span>
                            </div>
                            {items.length > 6 ? (
                                <label className="ds-raised-button cursor-text focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-(--ds-ring)">
                                    <Search className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.6} />
                                    <span className="sr-only">{trans('Filter :nouns', { noun })}</span>
                                    <input
                                        value={filter}
                                        onChange={(event) => setFilter(event.target.value)}
                                        type="search"
                                        placeholder={trans('Filter :nouns', { noun: String(noun) })}
                                        className="h-full min-w-0 grow bg-transparent text-[13px]/4 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) [&::-webkit-search-cancel-button]:hidden"
                                    />
                                </label>
                            ) : null}
                            <ul className="max-h-64 overflow-y-auto rounded-[10px] border border-(--ds-border)">
                                {visible.map((item) => (
                                    <li key={String(item.id)} className="border-t border-(--ds-border) first:border-t-0">
                                        <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-[13px]/4 hover:bg-(--ds-row-hover)">
                                            <TickBox value={chosen.has(item.id)} onValueChange={(on) => toggle(item.id, on)} />
                                            <span className="flex min-w-0 grow flex-col">
                                                <span className="truncate">{item.label}</span>
                                                {item.detail ? <span className="truncate text-xs text-(--ds-text-muted)">{item.detail}</span> : null}
                                            </span>
                                            {item.groupName && !chosen.has(item.id) ? (
                                                <span
                                                    className="shrink-0 rounded-[4px] bg-(--ds-hover) px-1.5 text-[11px]/4 text-(--ds-text-muted)"
                                                    title={trans('In :groupName; choosing it moves it here', {
                                                        groupName: String(item.groupName),
                                                    })}
                                                >
                                                    {item.groupName}
                                                </span>
                                            ) : null}
                                        </label>
                                    </li>
                                ))}
                                {visible.length === 0 ? <li className="px-3 py-4 text-center text-[13px]/5 text-(--ds-text-muted)">{' ' + trans('Nothing matches.') + ' '}</li> : null}
                            </ul>
                            <InputError message={itemsError} />
                        </div>
                    </div>

                    <div className="flex items-center gap-2 border-t border-(--ds-border) px-4 py-3">
                        {editing ? (
                            <AppButton size="sm" variant="quiet" className="text-(--ds-red)!" onClick={() => onDelete?.()}>
                                {' ' + trans('Delete group') + ' '}
                            </AppButton>
                        ) : null}
                        <span className="grow" />
                        <AppButton size="sm" variant="quiet" onClick={() => onOpenChange?.(false)}>
                            {' ' + trans('Cancel') + ' '}
                        </AppButton>
                        <SubmitButton label={editing ? trans('Save group') : trans('Create group')} busyLabel={trans('Saving…')} processing={processing ?? false} disabled={name.trim() === ''} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
