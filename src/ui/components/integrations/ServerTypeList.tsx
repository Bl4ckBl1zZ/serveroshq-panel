/** resources/js/components/integrations/ServerTypeList.vue */
import type { ServerTypeOption } from '@/ui/components/integrations/integrations';
import { money, sizeLine } from '@/ui/components/integrations/integrations';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

type Props = {
    types: ServerTypeOption[];
    currency: string;
    location?: string | null;
    label: string;
    value?: string | null;
    onValueChange?: (value: string | null) => void;
};

export default function ServerTypeList({ types, currency, location = null, label, value: picked = null, onValueChange }: Props) {
    function monthly(type: ServerTypeOption): number | null {
        if (type.monthly !== undefined && type.monthly !== null) return type.monthly;
        if (location && type.prices?.[location]) return type.prices[location].monthly;

        return null;
    }

    function kind(type: ServerTypeOption): string {
        const cpu = type.cpu === 'dedicated' ? trans('Dedicated') : trans('Shared');

        return type.architecture === 'arm' ? `${cpu} · Arm` : `${cpu} · x86`;
    }

    return (
        <div role="radiogroup" aria-label={label} className="flex max-h-[264px] flex-col overflow-y-auto rounded-[10px] border-[0.5px] border-edge-card bg-surface-card">
            {types.map((type) => (
                <button
                    key={type.name}
                    type="button"
                    role="radio"
                    aria-checked={picked === type.name}
                    className="flex w-full cursor-pointer items-center gap-3 border-t-[0.5px] border-edge py-2 pr-3 pl-3 text-left first:border-t-0 hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
                    onClick={() => onValueChange?.(type.name)}
                >
                    <span
                        className={cn(
                            'flex size-[15px] shrink-0 items-center justify-center rounded-full border-[0.5px]',
                            picked === type.name ? 'border-dash-blue bg-dash-blue' : 'border-edge-checkbox bg-surface-checkbox',
                        )}
                        aria-hidden="true"
                    >
                        {picked === type.name ? <span className="size-[5px] rounded-full bg-white" /> : null}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                        <span className="text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{type.label}</span>
                        <span className="truncate text-[12px]/4 text-fg-muted">
                            {sizeLine(type)} · {kind(type)}
                        </span>
                    </span>
                    {monthly(type) !== null ? (
                        <span className="text-right text-[12.5px]/4 whitespace-nowrap text-fg-secondary tabular-nums">
                            {trans(':price a month', { price: money(monthly(type) ?? 0, currency) })}
                        </span>
                    ) : null}
                </button>
            ))}
            {types.length === 0 ? <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted">{trans('No server types fit here.')}</p> : null}
        </div>
    );
}
