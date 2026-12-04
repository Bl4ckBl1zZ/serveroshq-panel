import { useImperativeHandle, useRef, type Ref } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { cn } from '@/ui/lib/utils';

export type SearchWellHandle = { focus: () => void };

export default function SearchWell({
    value = '',
    onValueChange,
    placeholder,
    label,
    width,
    shortcut,
    className,
    ref,
}: {
    value?: string;
    onValueChange?: (value: string) => void;
    placeholder?: string;
    label?: string;
    width?: number;
    shortcut?: string;
    className?: string;
    ref?: Ref<SearchWellHandle>;
}) {
    const input = useRef<HTMLInputElement>(null);

    useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }), []);

    return (
        <label
            className={cn(
                'flex h-8 min-w-0 cursor-text items-center gap-2 rounded-[8px] border-[0.5px] border-edge-field bg-surface-well px-2.5 focus-within:border-edge-checkbox-hover',
                className,
            )}
            style={width ? { width: `${width}px` } : undefined}
        >
            <FilledIcon name="search-fill" className="text-fg-muted" />
            <span className="sr-only">{label ?? placeholder}</span>
            <input
                ref={input}
                value={value}
                onChange={(event) => onValueChange?.(event.target.value)}
                type="search"
                placeholder={placeholder}
                className="h-full min-w-0 grow bg-transparent font-ui text-[13px]/5 tracking-[-0.005em] text-fg-primary outline-none placeholder:text-fg-faint [&::-webkit-search-cancel-button]:hidden"
            />
            {shortcut ? (
                <kbd
                    className="flex size-[18px] shrink-0 items-center justify-center rounded-[4px] border-[0.5px] border-edge-control font-ui text-[11px]/3.5 text-fg-muted"
                    aria-hidden="true"
                >
                    {shortcut}
                </kbd>
            ) : null}
        </label>
    );
}
