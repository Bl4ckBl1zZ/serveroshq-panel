/** resources/js/components/workspace/PickerMenu.vue */
import { Check, ChevronDown, Plus } from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { cn } from '@/ui/lib/utils';

export type PickerOption<V> = {
    value: V;
    label: string;
    hint?: string;
    disabled?: boolean;
};

const row =
    'flex h-8 cursor-pointer items-center gap-2 rounded-[7px] px-2 text-[13.5px]/5 text-(--ds-text-secondary) data-highlighted:text-(--ds-text)';

export default function PickerMenu<T extends string | number | null>({
    id,
    options,
    createLabel,
    placeholder,
    value,
    onValueChange,
    onCreate,
}: {
    id?: string;
    options: PickerOption<T>[];
    createLabel?: string;
    placeholder?: string;
    value: T;
    onValueChange: (value: T) => void;
    onCreate?: () => void;
}) {
    const chosen = options.find((option) => option.value === value);

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    id={id}
                    type="button"
                    className="group flex h-9 w-full cursor-pointer items-center gap-2 rounded-[8px] border border-(--ds-border) bg-(--ds-field) px-3 text-left text-[13.5px]/5 transition-colors hover:border-(--ds-border-hover) focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring) data-[state=open]:border-(--ds-border-hover)"
                >
                    <span className={cn('truncate', !chosen && 'text-(--ds-text-faint)')}>{chosen?.label ?? placeholder ?? ''}</span>
                    {chosen?.hint ? <span className="shrink-0 text-(--ds-text-faint)">{chosen.hint}</span> : null}
                    <ChevronDown
                        className="mi-drop ml-auto size-3.5 shrink-0 text-(--ds-text-faint) group-data-[state=open]:rotate-180"
                        strokeWidth={1.75}
                    />
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="ds-modal w-(--reka-dropdown-menu-trigger-width) rounded-[10px] p-1 font-ui" align="start" sideOffset={4}>
                {options.map((option) => (
                    <DropdownMenuItem key={String(option.value)} className={row} disabled={option.disabled} onSelect={() => onValueChange(option.value)}>
                        <span className={cn('truncate', option.value === value && 'text-(--ds-text)')}>{option.label}</span>
                        {option.hint ? <span className="shrink-0 text-[12.5px] text-(--ds-text-faint)">{option.hint}</span> : null}
                        {option.value === value ? <Check className="ml-auto size-3.5 shrink-0 text-(--ds-text)" strokeWidth={2} /> : null}
                    </DropdownMenuItem>
                ))}
                {createLabel ? (
                    <>
                        <DropdownMenuSeparator className="-mx-1 my-1" />
                        <DropdownMenuItem className={cn(row, 'text-(--ds-text-muted)')} onSelect={() => onCreate?.()}>
                            <Plus className="size-3.5 shrink-0" strokeWidth={1.75} />
                            {createLabel}
                        </DropdownMenuItem>
                    </>
                ) : null}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
