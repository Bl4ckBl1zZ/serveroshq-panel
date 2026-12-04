'use client';

import { Check, ChevronDown } from 'lucide-react';
import { Select as SelectPrimitive } from 'radix-ui';
import * as React from 'react';
import { cn } from '@/ui/lib/utils';

export type SelectMenuOption<V> = {
    value: V;
    label: string;
    hint?: string;
    disabled?: boolean;
};

export type SelectMenuGroup<V> = {
    label: string;
    options: SelectMenuOption<V>[];
};

export type SelectMenuProps<T extends string | number | null> = Omit<
    React.ComponentProps<typeof SelectPrimitive.Trigger>,
    'value' | 'defaultValue' | 'onChange' | 'children' | 'id' | 'disabled'
> & {
    /** Like a select's value: it can be looser than the options (5 or '5'). */
    value: string | number | null | undefined;
    options: (SelectMenuOption<T> | SelectMenuGroup<T>)[];
    /** The Vue update:modelValue. */
    onValueChange?: (value: T) => void;
    /** The Vue change event: called with the picked value, like onValueChange. */
    onChange?: (value: T) => void;
    id?: string;
    name?: string;
    placeholder?: string;
    disabled?: boolean;
    required?: boolean;
    align?: 'start' | 'center' | 'end';
};

const same = (a: unknown, b: unknown) => a === b || String(a ?? '') === String(b ?? '');

/**
 * A dropdown in place of the browser's select. Options can be any string or
 * number, '' and null included (Radix's select can't take an empty value), so
 * each gets a key by position and the value prop keeps the real value. Like a
 * select, '' and null count as the same choice, and so do 5 and '5'.
 *
 * className replaces the trigger's default look; other props go to the trigger.
 */
export function SelectMenu<T extends string | number | null>({
    value,
    options,
    onValueChange,
    onChange,
    id,
    name,
    placeholder,
    disabled,
    required,
    align,
    className,
    ref,
    ...attrs
}: SelectMenuProps<T>) {
    const trigger = React.useRef<HTMLButtonElement | null>(null);
    const native = React.useRef<HTMLSelectElement | null>(null);
    const pendingChange = React.useRef(false);

    const groups = React.useMemo(() => {
        let i = 0;

        return options.map((entry) =>
            'options' in entry
                ? { label: entry.label as string | null, options: entry.options.map((o) => ({ ...o, key: `o${i++}` })) }
                : { label: null as string | null, options: [{ ...entry, key: `o${i++}` }] },
        );
    }, [options]);

    const flat = React.useMemo(() => groups.flatMap((g) => g.options), [groups]);

    /**
     * What was just picked, until the value prop catches up. A select shows
     * the new choice straight away, even when the page only saves it to the
     * server and waits for the new props. It is dropped as soon as the value
     * prop changes.
     */
    const [picked, setPicked] = React.useState<{ value: T; base: typeof value } | null>(null);
    if (picked && !Object.is(picked.base, value)) {
        setPicked(null);
    }
    const current = picked && Object.is(picked.base, value) ? picked.value : value;

    const chosen = flat.find((o) => same(o.value, current));
    const key = chosen?.key ?? '';

    const setKey = (next: string) => {
        const option = flat.find((o) => o.key === next);
        if (option && !same(option.value, current)) {
            setPicked({ value: option.value, base: value });
            pendingChange.current = true;
            onValueChange?.(option.value);
            onChange?.(option.value);
        }
    };

    // Clears a "Choose one." note from an earlier submit, once the native
    // select holds the new value.
    React.useEffect(() => {
        if (pendingChange.current) {
            pendingChange.current = false;
            native.current?.dispatchEvent(new Event('change', { bubbles: true }));
        }
    });

    const setTriggerRef = React.useCallback(
        (node: HTMLButtonElement | null) => {
            trigger.current = node;
            if (typeof ref === 'function') {
                ref(node);
            } else if (ref) {
                ref.current = node;
            }
        },
        [ref],
    );

    return (
        <>
            <SelectPrimitive.Root value={key} onValueChange={setKey} disabled={disabled} required={required}>
                <SelectPrimitive.Trigger
                    id={id}
                    ref={setTriggerRef}
                    {...attrs}
                    className={cn(
                        'group inline-flex min-w-0 cursor-pointer items-center gap-2 text-left outline-none disabled:cursor-not-allowed disabled:opacity-60',
                        className
                            ? null
                            : 'h-9 w-full rounded-[8px] border border-(--ds-border) bg-(--ds-field) px-3 text-[13px]/5 text-(--ds-text) transition-colors hover:border-(--ds-border-hover) focus-visible:border-(--ds-ring) data-[state=open]:border-(--ds-border-hover)',
                        className,
                    )}
                    data-slot="select-menu-trigger"
                >
                    <span className={cn('min-w-0 flex-1 truncate', !chosen && 'text-(--ds-text-faint)')}>{chosen?.label ?? placeholder ?? ''}</span>
                    <ChevronDown
                        className="mi-drop size-3.5 shrink-0 text-(--ds-text-faint) group-data-[state=open]:rotate-180"
                        strokeWidth={1.75}
                    />
                </SelectPrimitive.Trigger>
                <SelectPrimitive.Portal>
                    <SelectPrimitive.Content
                        data-slot="select-content"
                        position="popper"
                        align={align ?? 'start'}
                        sideOffset={4}
                        collisionPadding={8}
                        className="z-50 max-h-[min(20rem,var(--radix-select-content-available-height))] min-w-(--radix-select-trigger-width) overflow-hidden font-ui data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98] data-[side=bottom]:slide-in-from-top-1 data-[side=top]:slide-in-from-bottom-1"
                    >
                        <SelectPrimitive.Viewport className="max-h-[inherit]">
                            {groups.map((group, g) => (
                                <React.Fragment key={group.options[0]?.key ?? g}>
                                    {group.label && g > 0 && <SelectPrimitive.Separator data-slot="select-separator" />}
                                    <SelectPrimitive.Group>
                                        {group.label && <SelectPrimitive.Label data-slot="select-label">{group.label}</SelectPrimitive.Label>}
                                        {group.options.map((option) => (
                                            <SelectPrimitive.Item
                                                key={option.key}
                                                value={option.key}
                                                disabled={option.disabled}
                                                textValue={option.label}
                                                data-slot="select-item"
                                                className="relative flex cursor-pointer items-center px-2 pr-7 outline-none select-none data-disabled:cursor-default data-disabled:opacity-50"
                                            >
                                                <SelectPrimitive.ItemText className="truncate">{option.label}</SelectPrimitive.ItemText>
                                                {option.hint && (
                                                    <span className="ml-auto shrink-0 pl-3 text-[12px] text-(--ds-text-faint)">{option.hint}</span>
                                                )}
                                                <SelectPrimitive.ItemIndicator className="absolute right-2 flex items-center">
                                                    <Check className="size-3.5 text-(--ds-text)" strokeWidth={2} />
                                                </SelectPrimitive.ItemIndicator>
                                            </SelectPrimitive.Item>
                                        ))}
                                    </SelectPrimitive.Group>
                                </React.Fragment>
                            ))}
                        </SelectPrimitive.Viewport>
                    </SelectPrimitive.Content>
                </SelectPrimitive.Portal>
            </SelectPrimitive.Root>
            {/* Sends the value with a plain form, and lets the browser check required. */}
            {(name || required) && (
                <select
                    ref={native}
                    name={name}
                    required={required}
                    value={String(current ?? '')}
                    onChange={() => {}}
                    tabIndex={-1}
                    aria-hidden="true"
                    className="sr-only"
                    onFocus={() => trigger.current?.focus()}
                >
                    <option value={String(current ?? '')}>{chosen?.label ?? ''}</option>
                </select>
            )}
        </>
    );
}
