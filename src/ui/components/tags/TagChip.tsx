import { X } from 'lucide-react';
import type { CSSProperties } from 'react';
import { tagColorVar } from '@/ui/components/tags/tags';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

export default function TagChip({
    name,
    color = 'gray',
    removable = false,
    size = 'md',
    onRemove,
    className,
}: {
    name: string;
    color?: string;
    removable?: boolean;
    size?: 'sm' | 'md';
    onRemove?: () => void;
    className?: string;
}) {
    return (
        <span
            className={cn(
                'inline-flex max-w-48 shrink-0 items-center gap-1 rounded-[6px] border border-[color-mix(in_srgb,var(--tint)_22%,transparent)] bg-[color-mix(in_srgb,var(--tint)_11%,transparent)] font-medium tracking-[-0.005em] whitespace-nowrap text-(--tint)',
                size === 'sm' ? 'h-[18px] px-1.5 text-[11px]/4' : 'h-[22px] px-2 text-[12px]/4',
                className,
            )}
            style={{ '--tint': tagColorVar(color) } as CSSProperties}
            title={name}
        >
            <span className="size-1.5 shrink-0 rounded-full bg-(--tint)" aria-hidden="true" />
            <span className="truncate">{name}</span>
            {removable ? (
                <button
                    type="button"
                    className="-mr-1 flex size-4 cursor-pointer items-center justify-center rounded-[4px] opacity-70 hover:bg-[color-mix(in_srgb,var(--tint)_18%,transparent)] hover:opacity-100 focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                    aria-label={trans('Remove :name', { name })}
                    onClick={(event) => {
                        event.stopPropagation();
                        onRemove?.();
                    }}
                >
                    <X className="size-3" strokeWidth={2} />
                </button>
            ) : null}
        </span>
    );
}
