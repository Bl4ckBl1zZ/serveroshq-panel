/** resources/js/components/machines/settings/FieldSelect.vue */
import { Check } from 'lucide-react';
import { Fragment } from 'react';
import type { ReactNode } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { cn } from '@/ui/lib/utils';

export type FieldOption<T> = {
    value: T;
    label: string;
    hint?: string;
    disabled?: boolean;
    separated?: boolean;
    danger?: boolean;
};

/** v-model → value / onValueChange; `#lead` → lead; the scoped `#option` slot → the option render prop. */
export default function FieldSelect<V extends string | number | null>({
    value,
    onValueChange,
    options,
    label,
    width = 232,
    disabled = false,
    display,
    tone = 'field',
    align = 'end',
    lead,
    option: renderOption,
}: {
    value: V;
    onValueChange?: (value: V) => void;
    options: FieldOption<V>[];
    label: string;
    width?: number;
    disabled?: boolean;
    display?: string;
    tone?: 'field' | 'plain';
    align?: 'start' | 'end';
    lead?: ReactNode;
    option?: (option: FieldOption<V>) => ReactNode;
}) {
    const current = options.find((option) => option.value === value) ?? null;

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild disabled={disabled}>
                <button
                    type="button"
                    aria-label={label}
                    disabled={disabled}
                    className={cn(
                        'group/field flex shrink-0 cursor-pointer items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring) disabled:cursor-default',
                        tone === 'field'
                            ? 'dash-field max-w-full pr-[9px] disabled:opacity-60 data-[state=open]:border-edge-checkbox-hover'
                            : 'h-5 rounded-sm text-[13px]/5 tracking-[-0.005em] text-fg-secondary hover:text-fg-primary data-[state=open]:text-fg-primary',
                    )}
                    style={tone === 'field' ? { width: `${width}px` } : undefined}
                >
                    {lead}
                    <span className={cn('min-w-0 truncate', tone === 'field' ? 'flex-1' : '')}>{display ?? current?.label ?? ''}</span>
                    {tone === 'field' ? <FilledIcon name="chevron-down" size={13} className="text-fg-muted" /> : null}
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
                className="ds-modal max-w-80 min-w-(--reka-dropdown-menu-trigger-width) font-ui"
                align={align}
            >
                {options.map((option) => (
                    <Fragment key={String(option.value)}>
                        {option.separated ? <DropdownMenuSeparator /> : null}
                        <DropdownMenuItem disabled={option.disabled} className={cn('items-start text-[13px]/5', option.danger ? 'text-status-down!' : '')} onSelect={() => onValueChange?.(option.value)}>
                            <span className="flex min-w-0 grow flex-col">
                                {renderOption ? renderOption(option) : <span className="truncate">{option.label}</span>}
                                {option.hint ? <span className="text-[12px]/4 text-fg-muted">{option.hint}</span> : null}
                            </span>
                            {option.value === value && !option.danger ? <Check className="mt-0.5 size-3.5 shrink-0" strokeWidth={2} /> : null}
                        </DropdownMenuItem>
                    </Fragment>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
