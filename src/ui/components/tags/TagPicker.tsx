import { Check, Plus, Search } from 'lucide-react';
import { useRef, useState } from 'react';
import TagChip from '@/ui/components/tags/TagChip';
import { sameTag, scopeOf, withTag } from '@/ui/components/tags/tags';
import type { Tag } from '@/ui/components/tags/tags';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/components/ui/popover';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

const row =
    'flex h-8 w-full cursor-pointer items-center gap-2 rounded-[7px] px-2 text-left text-[13px]/4 transition-colors hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)';

/**
 * Picks tags by name. Known tags come first; typing a name that isn't a tag
 * yet offers to make it (the server makes it on save). A scoped tag
 * ("team:infra") takes the place of the one in the same scope.
 */
export default function TagPicker({
    tags,
    disabled = false,
    allowCreate = true,
    addLabel,
    id,
    value: names,
    onValueChange,
    className,
}: {
    tags: Tag[];
    disabled?: boolean;
    allowCreate?: boolean;
    addLabel?: string;
    id?: string;
    value: string[];
    onValueChange: (names: string[]) => void;
    /** Vue let a caller's class fall through to the root (MachineDetails passes justify-end). */
    className?: string;
}) {
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState('');
    const input = useRef<HTMLInputElement>(null);

    function onOpenChange(isOpen: boolean): void {
        setOpen(isOpen);
        if (isOpen) setSearch('');
    }

    function known(name: string): Tag | undefined {
        return tags.find((tag) => sameTag(tag.name, name));
    }

    const chosen = names.map((name) => ({
        name: known(name)?.name ?? name,
        color: known(name)?.color ?? 'gray',
    }));

    const query = search.trim().toLowerCase();
    const options = tags.filter((tag) => !query || tag.name.toLowerCase().includes(query)).slice(0, 80);

    const typed = (() => {
        const value = search.trim().replace(/\s+/g, ' ');
        if (!allowCreate || !value || value.length > 100 || /,/.test(value)) return null;

        return tags.some((tag) => sameTag(tag.name, value)) || names.some((name) => sameTag(name, value)) ? null : value;
    })();

    function isChosen(name: string): boolean {
        return names.some((other) => sameTag(other, name));
    }

    function toggle(name: string): void {
        onValueChange(isChosen(name) ? names.filter((other) => !sameTag(other, name)) : withTag(names, name));
        setSearch('');
        input.current?.focus();
    }

    function remove(name: string): void {
        onValueChange(names.filter((other) => !sameTag(other, name)));
    }

    // Enter picks a tag that matches before it makes a new one, so "team:inf"
    // doesn't turn into a near copy of team:infra. "Make" is still a click away.
    function enter(): void {
        const match = options.find((tag) => !isChosen(tag.name));
        if (match && search.trim()) toggle(match.name);
        else if (typed) toggle(typed);
    }

    return (
        <div className={cn('flex min-w-0 flex-wrap items-center gap-1.5', className)}>
            {chosen.map((tag) => (
                <TagChip key={tag.name} name={tag.name} color={tag.color} removable={!disabled} onRemove={() => remove(tag.name)} />
            ))}
            {!disabled ? (
                <Popover open={open} onOpenChange={onOpenChange}>
                    <PopoverTrigger asChild>
                        <button
                            id={id}
                            type="button"
                            className="flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] border border-dashed border-(--ds-border-strong) px-2 text-[12px]/4 text-(--ds-text-muted) transition-colors hover:border-(--ds-border-hover) hover:text-(--ds-text) focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:border-(--ds-border-hover)"
                        >
                            <Plus className="size-3" strokeWidth={2} />
                            {addLabel ?? trans('Add tag')}
                        </button>
                    </PopoverTrigger>
                    <PopoverContent
                        align="start"
                        sideOffset={6}
                        collisionPadding={12}
                        className="workspace-panel ds-modal z-50 flex max-h-[min(22rem,var(--reka-popover-content-available-height))] w-[min(17rem,calc(100vw-1.5rem))] flex-col overflow-hidden font-ui text-(--ds-text) data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
                        onOpenAutoFocus={(event) => {
                            event.preventDefault();
                            input.current?.focus();
                        }}
                    >
                        <label className="m-2 flex h-8 shrink-0 items-center gap-2 rounded-[8px] border border-(--ds-border-strong) bg-(--ds-field) px-2.5">
                            <Search className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.6} />
                            <span className="sr-only">{trans('Tag')}</span>
                            <input
                                ref={input}
                                value={search}
                                onChange={(event) => setSearch(event.target.value)}
                                maxLength={100}
                                className="min-w-0 grow bg-transparent text-[13px]/4 outline-none placeholder:text-(--ds-text-faint)"
                                placeholder={allowCreate ? trans('Find or make a tag') : trans('Find a tag')}
                                spellCheck={false}
                                autoComplete="off"
                                onKeyDown={(event) => {
                                    if (event.key !== 'Enter') return;
                                    event.preventDefault();
                                    enter();
                                }}
                            />
                        </label>
                        <div className="min-h-0 flex-1 overflow-y-auto border-t border-(--ds-divider) p-1.5">
                            {options.map((tag) => (
                                <button key={tag.id} type="button" role="menuitemcheckbox" aria-checked={isChosen(tag.name)} className={row} onClick={() => toggle(tag.name)}>
                                    <TagChip name={tag.name} color={tag.color} size="sm" />
                                    {isChosen(tag.name) ? <Check className="ml-auto size-3.5 shrink-0" /> : null}
                                </button>
                            ))}
                            {typed ? (
                                <button type="button" className={row} onClick={() => toggle(typed)}>
                                    <Plus className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={2} />
                                    <span className="truncate">{trans('Make “:name”', { name: typed })}</span>
                                    {scopeOf(typed) ? (
                                        <span className="ml-auto shrink-0 text-[11.5px] text-(--ds-text-faint)">{trans('one :scope tag', { scope: scopeOf(typed) ?? '' })}</span>
                                    ) : null}
                                </button>
                            ) : null}
                            {!options.length && !typed ? (
                                <p className="px-2 py-3 text-[12.5px]/5 text-(--ds-text-muted)">{allowCreate ? trans('No tags yet. Type a name to make one.') : trans('No tags match.')}</p>
                            ) : null}
                        </div>
                    </PopoverContent>
                </Popover>
            ) : null}
        </div>
    );
}
