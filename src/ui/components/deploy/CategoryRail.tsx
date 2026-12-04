/** resources/js/components/deploy/CategoryRail.vue */
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { trans } from '@/ui/lib/i18n';
import { OWN_CODE, RAIL } from './catalog';

const item =
    'group/rail relative flex h-8 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-[6px] px-2.5 text-left font-ui text-[13px]/5 font-medium tracking-[-0.01em] text-fg-tertiary transition-colors duration-100 hover:text-fg-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring) aria-pressed:bg-white aria-pressed:text-fg-primary aria-pressed:shadow-[0_1px_2px_rgb(0_0_0/0.08),0_0_0_0.5px_rgb(0_0_0/0.1)] dark:aria-pressed:bg-[#212121] dark:aria-pressed:shadow-[inset_0_1px_0_rgb(255_255_255/0.05),0_1px_1.5px_rgb(0_0_0/0.5)]';
const icon = 'text-fg-tertiary group-aria-pressed/rail:text-fg-primary';

export default function CategoryRail({
    counts,
    value: category,
    onValueChange,
}: {
    counts: Record<string, number>;
    value: string;
    onValueChange: (value: string) => void;
}) {
    return (
        <nav
            className="hidden w-[212px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r-[0.5px] border-[#e8e8e8] bg-[#f7f7f7] px-2.5 py-3 sm:flex dark:border-[#262626] dark:bg-[#141414]"
            aria-label={trans('Category')}
        >
            <button type="button" className={item} aria-pressed={category === OWN_CODE} onClick={() => onValueChange(OWN_CODE)}>
                <FilledIcon name="code-fill" className={icon} />
                <span className="min-w-0 flex-1 truncate">{trans('Your own code')}</span>
            </button>
            <div className="my-1.5 h-[0.5px] w-full shrink-0 bg-[#e8e8e8] dark:bg-[#262626]" aria-hidden="true" />
            {RAIL.map((option) => (
                <button
                    key={option.value}
                    type="button"
                    className={item}
                    aria-pressed={category === option.value}
                    onClick={() => onValueChange(option.value)}
                >
                    <FilledIcon name={option.icon} className={icon} />
                    <span className="min-w-0 flex-1 truncate">{option.value === 'All' ? trans('All services') : trans(option.value)}</span>
                    <span className="shrink-0 font-ui-mono text-[12px]/4 font-normal text-fg-faint tabular-nums group-aria-pressed/rail:text-fg-secondary">
                        {counts[option.value] ?? 0}
                    </span>
                </button>
            ))}
        </nav>
    );
}
