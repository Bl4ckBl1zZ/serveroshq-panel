/** resources/js/components/integrations/AiModelPicker.vue */
import { Check, ChevronDown, Search } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, ReactElement } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/components/ui/popover';
import { trans } from '@/ui/lib/i18n';
import { SEARCH_FROM, countModels, filterModelGroups } from '@/ui/lib/modelSearch';
import type { ModelGroup } from '@/ui/lib/modelSearch';
import { cn } from '@/ui/lib/utils';

export type ModelChoice = {
    value: string;
    label: string;
    /** The provider's id for the model, found by the search as well. */
    id?: string;
    /** Shown after the name: the id, or a word like "default". */
    hint?: string;
};

type Props = {
    value: string;
    onValueChange: (value: string) => void;
    groups: ModelGroup<ModelChoice>[];
    label: string;
    disabled?: boolean;
    align?: 'start' | 'center' | 'end';
    side?: 'top' | 'bottom';
    /** Its width, when the default is too wide for where it sits. */
    width?: string;
    /** Replaces the trigger's default look. */
    className?: string;
    /** A trigger of its own (the Vue #trigger slot): one button, given the list's id while it is open. */
    trigger?: (controls: string | undefined) => ReactElement;
};

/** One row after another: a provider's name, then its models. */
type Row = { top: number; height: number } & ({ group: string; first: boolean } | { option: ModelChoice; index: number; of?: string });

const ROW = 32;
/** The list is never taller than the popup's 22rem. */
const VIEW = 352;
/** How far outside the view rows are drawn as well. */
const OVERSCAN = 160;

function layOut(groups: ModelGroup<ModelChoice>[]): { rows: Row[]; options: { option: ModelChoice; top: number }[]; height: number } {
    const rows: Row[] = [];
    const options: { option: ModelChoice; top: number }[] = [];
    let top = 0;
    groups.forEach((group, g) => {
        if (group.label) {
            const height = g === 0 ? 28 : 36;
            rows.push({ top, height, group: group.label, first: g === 0 });
            top += height;
        }
        for (const option of group.options) {
            rows.push({ top, height: ROW, option, index: options.length, of: group.name ?? group.label ?? undefined });
            options.push({ option, top });
            top += ROW;
        }
    });

    return { rows, options, height: top };
}

function accessibleName(option: ModelChoice, of?: string): string {
    const extra = option.hint && option.hint !== option.id ? option.hint : '';

    return [option.label, extra, of].filter(Boolean).join(', ');
}

/** The open list. Only the rows in view are drawn: a list of 500 models is slow to open otherwise. */
function ModelList({ value, onPick, groups, label, id }: { value: string; onPick: (value: string) => void; groups: ModelGroup<ModelChoice>[]; label: string; id: string }) {
    const searchable = countModels(groups) >= SEARCH_FROM;
    const list = useRef<HTMLDivElement>(null);
    const typed = useRef({ text: '', at: 0 });
    const [query, setQuery] = useState('');
    const [highlighted, setHighlighted] = useState(value);
    const [scrollTop, setScrollTop] = useState(0);

    const { rows, options, height } = useMemo(() => layOut(searchable ? filterModelGroups(groups, query) : groups), [searchable, groups, query]);
    // A choice that is not in the list (any more) leaves the first one highlighted.
    const active = Math.max(
        0,
        options.findIndex(({ option }) => option.value === highlighted),
    );
    const optionId = (index: number) => `${id}-${index}`;
    const drawn = rows.filter((row) => (row.top + row.height > scrollTop - OVERSCAN && row.top < scrollTop + VIEW + OVERSCAN) || ('index' in row && row.index === active));

    // Opens on the chosen model, once the popup has its size.
    useEffect(() => {
        const frame = requestAnimationFrame(() => {
            const at = options[active]?.top ?? 0;
            if (list.current) list.current.scrollTop = at - (list.current.clientHeight - ROW) / 2;
        });

        return () => cancelAnimationFrame(frame);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    function highlight(index: number): void {
        const next = options[index];
        const el = list.current;
        if (!next || !el) return;
        setHighlighted(next.option.value);
        // The first model brings its provider's name along.
        if (index === 0) el.scrollTop = 0;
        else if (next.top < el.scrollTop) el.scrollTop = next.top;
        else if (next.top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = next.top + ROW - el.clientHeight;
    }

    function search(text: string): void {
        setQuery(text);
        setHighlighted(filterModelGroups(groups, text)[0]?.options[0]?.value ?? '');
        setScrollTop(0);
        if (list.current) list.current.scrollTop = 0;
    }

    /** A list with no search field goes to the model whose name starts with what is typed. */
    function typeAhead(key: string): void {
        const now = Date.now();
        const text = (now - typed.current.at < 1000 ? typed.current.text : '') + key.toLowerCase();
        typed.current = { text, at: now };
        // The same letter again goes to the next name that starts with it.
        const again = [...text].every((char) => char === text[0]);
        const wanted = again ? text[0] : text;
        const from = active + (again ? 1 : 0);
        for (let i = 0; i < options.length; i++) {
            const at = (from + i) % options.length;
            if (options[at].option.label.toLowerCase().startsWith(wanted)) {
                highlight(at);
                return;
            }
        }
    }

    function onKeyDown(event: KeyboardEvent): void {
        if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
        // A space in the middle of typing a name is part of the name, not a pick.
        const typing = Date.now() - typed.current.at < 1000;
        const to = { ArrowDown: Math.min(active + 1, options.length - 1), ArrowUp: active - 1, Home: 0, End: options.length - 1 }[event.key];
        if (to !== undefined) highlight(to);
        else if (event.key === 'Enter' || (event.key === ' ' && !searchable && !typing)) {
            if (options[active]) onPick(options[active].option.value);
        } else if (!searchable && event.key.length === 1) typeAhead(event.key);
        else return;
        event.preventDefault();
    }

    const activeId = options.length ? optionId(active) : undefined;

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {searchable ? (
                <label className="mx-1 mt-1 mb-1.5 flex h-9 shrink-0 items-center gap-2 rounded-[8px] border border-(--ds-border-strong) bg-(--ds-field) px-2.5">
                    <Search className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.6} />
                    <input
                        value={query}
                        onChange={(event) => search(event.target.value)}
                        onKeyDown={onKeyDown}
                        role="combobox"
                        aria-expanded="true"
                        aria-autocomplete="list"
                        aria-controls={id}
                        aria-activedescendant={activeId}
                        aria-label={trans('Search models')}
                        placeholder={trans('Search models')}
                        spellCheck={false}
                        autoComplete="off"
                        className="min-w-0 grow bg-transparent text-[16px]/5 outline-none placeholder:text-(--ds-text-faint) sm:text-[13px]/5"
                    />
                </label>
            ) : null}
            <div
                ref={list}
                id={id}
                role="listbox"
                aria-label={label}
                // The popup focuses the first thing it can: the search field, or this list.
                tabIndex={searchable ? -1 : 0}
                aria-activedescendant={searchable ? undefined : activeId}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none"
                onKeyDown={searchable ? undefined : onKeyDown}
                onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
            >
                <div role="presentation" className="relative" style={{ height }}>
                    {drawn.map((row) =>
                        'group' in row ? (
                            <div
                                key={`g${row.top}`}
                                role="presentation"
                                data-slot="select-label"
                                className={cn('absolute inset-x-0 flex items-end border-(--ds-menu-rule) pb-1.5', row.first ? 'h-7' : 'h-9 border-t')}
                                style={{ top: row.top }}
                            >
                                {row.group}
                            </div>
                        ) : (
                            <div
                                key={row.option.value}
                                id={optionId(row.index)}
                                role="option"
                                aria-selected={row.option.value === value}
                                aria-label={accessibleName(row.option, row.of)}
                                aria-setsize={options.length}
                                aria-posinset={row.index + 1}
                                data-slot="select-item"
                                data-highlighted={row.index === active ? '' : undefined}
                                title={[row.option.label, row.option.id].filter(Boolean).join(' · ')}
                                className="absolute inset-x-0 flex h-8 cursor-pointer items-center pr-7 pl-2 outline-none select-none"
                                style={{ top: row.top }}
                                onPointerMove={() => setHighlighted(row.option.value)}
                                onClick={() => onPick(row.option.value)}
                            >
                                <span className="min-w-0 truncate">{row.option.label}</span>
                                {row.option.hint ? <span className="ml-auto max-w-[45%] shrink-0 truncate pl-3 text-[12px] text-(--ds-text-faint)">{row.option.hint}</span> : null}
                                {row.option.value === value ? <Check className="absolute right-2 size-3.5 text-(--ds-text)" strokeWidth={2} /> : null}
                            </div>
                        ),
                    )}
                </div>
            </div>
            <div role="status">
                {searchable && options.length === 0 ? (
                    <p className="px-2.5 py-4 text-center text-[13px]/5 text-(--ds-text-muted)">{trans('No models match “:search”.', { search: query.trim() })}</p>
                ) : null}
            </div>
        </div>
    );
}

export default function AiModelPicker({ value, onValueChange, groups, label, disabled, align = 'start', side = 'bottom', width, className, trigger }: Props) {
    const [open, setOpen] = useState(false);
    const listId = useId();
    const controls = open ? listId : undefined;
    const chosen = groups.flatMap((group) => group.options).find((option) => option.value === value);

    function pick(next: string): void {
        setOpen(false);
        if (next !== value) onValueChange(next);
    }

    return (
        // Modal, like the menus it replaces: inside Ask AI's sheet the list would not scroll otherwise.
        <Popover modal open={open} onOpenChange={setOpen}>
            <PopoverTrigger
                asChild
                disabled={disabled}
                // The arrows open it, as they open a select.
                onKeyDown={(event) => {
                    if (disabled || open || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
                    event.preventDefault();
                    setOpen(true);
                }}
            >
                {trigger ? (
                    trigger(controls)
                ) : (
                    <button
                        type="button"
                        className={cn(
                            'group inline-flex min-w-0 cursor-pointer items-center gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-(--ds-ring) disabled:cursor-not-allowed disabled:opacity-60',
                            className
                                ? null
                                : 'h-9 w-full rounded-[8px] border border-(--ds-border) bg-(--ds-field) px-3 text-[13px]/5 text-(--ds-text) transition-colors hover:border-(--ds-border-hover) focus-visible:border-(--ds-ring) data-[state=open]:border-(--ds-border-hover)',
                            className,
                        )}
                        disabled={disabled}
                        aria-label={label}
                        role="combobox"
                        aria-expanded={open}
                        aria-haspopup="listbox"
                        aria-controls={controls}
                        data-slot="select-menu-trigger"
                    >
                        <span className="min-w-0 flex-1 truncate">{chosen?.label ?? value}</span>
                        <ChevronDown className="mi-drop size-3.5 shrink-0 text-(--ds-text-faint) group-data-[state=open]:rotate-180" strokeWidth={1.75} />
                    </button>
                )}
            </PopoverTrigger>
            <PopoverContent
                side={side}
                align={align}
                sideOffset={4}
                collisionPadding={8}
                data-slot="select-content"
                aria-label={label}
                // React sends keys through the portal: Escape would close the Ask AI panel too.
                onKeyDown={(event) => event.stopPropagation()}
                className={cn(
                    'z-50 flex max-h-[min(22rem,var(--reka-popover-content-available-height,22rem))] max-w-[calc(100vw-1rem)] flex-col overflow-hidden font-ui outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98]',
                    width ?? (countModels(groups) >= SEARCH_FROM ? 'w-[26rem]' : 'w-(--reka-popover-trigger-width) min-w-60'),
                )}
            >
                <ModelList value={value} onPick={pick} groups={groups} label={label} id={listId} />
            </PopoverContent>
        </Popover>
    );
}
