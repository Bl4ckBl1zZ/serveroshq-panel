import { Check } from 'lucide-react';
import ToolbarButton from '@/ui/components/dash/ToolbarButton';
import TagChip from '@/ui/components/tags/TagChip';
import type { Tag, TagMatch } from '@/ui/components/tags/tags';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

/** A toolbar button that filters a list by tags: any of them, or all. */
export default function TagFilter({
    tags,
    counts,
    value: picked,
    onValueChange,
    match,
    onMatchChange,
}: {
    tags: Tag[];
    counts?: Record<number, number>;
    value: number[];
    onValueChange: (value: number[]) => void;
    match: TagMatch;
    onMatchChange: (match: TagMatch) => void;
}) {
    const names = tags.filter((tag) => picked.includes(tag.id)).map((tag) => tag.name);
    const label =
        names.length === 0
            ? trans('Tags')
            : names.length === 1
              ? names[0]
              : match === 'all'
                ? trans('All of :count tags', { count: String(names.length) })
                : trans('Any of :count tags', { count: String(names.length) });

    function toggle(id: number): void {
        onValueChange(picked.includes(id) ? picked.filter((other) => other !== id) : [...picked, id]);
    }

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <ToolbarButton icon="tag-fill" label={label} active={picked.length > 0} />
            </DropdownMenuTrigger>
            <DropdownMenuContent className="ds-modal max-h-[60svh] min-w-52 overflow-y-auto font-ui" align="start">
                {picked.length > 1 ? (
                    <div role="radiogroup" aria-label={trans('Match')} className="m-1 flex gap-0.5 rounded-[7px] bg-(--ds-subtle) p-0.5">
                        {[
                            { value: 'any' as const, label: trans('Any of them') },
                            { value: 'all' as const, label: trans('All of them') },
                        ].map((option) => (
                            <button
                                key={option.value}
                                type="button"
                                role="radio"
                                aria-checked={match === option.value}
                                className={cn(
                                    'h-6 grow cursor-pointer rounded-[5px] px-2 text-[12px]/4 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                    match === option.value ? 'bg-(--ds-panel) text-(--ds-text) shadow-sm' : 'text-(--ds-text-muted) hover:text-(--ds-text)',
                                )}
                                onClick={() => onMatchChange(option.value)}
                            >
                                {option.label}
                            </button>
                        ))}
                    </div>
                ) : (
                    <DropdownMenuLabel className="text-[11.5px]/4 font-medium text-fg-muted">{trans('Tags')}</DropdownMenuLabel>
                )}
                {tags.map((tag) => (
                    <DropdownMenuItem
                        key={tag.id}
                        role="menuitemcheckbox"
                        aria-checked={picked.includes(tag.id)}
                        onSelect={(event) => {
                            event.preventDefault();
                            toggle(tag.id);
                        }}
                    >
                        <TagChip name={tag.name} color={tag.color} size="sm" />
                        {counts && counts[tag.id] !== undefined ? <span className="text-[11.5px] text-fg-faint tabular-nums">{counts[tag.id]}</span> : null}
                        {picked.includes(tag.id) ? <Check className="ml-auto size-3.5" /> : null}
                    </DropdownMenuItem>
                ))}
                {!tags.length ? <p className="px-2 py-2 text-[12.5px]/5 text-fg-muted">{trans('No tags yet.')}</p> : null}
                {picked.length ? (
                    <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => onValueChange([])}>{trans('Clear tags')}</DropdownMenuItem>
                    </>
                ) : null}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
