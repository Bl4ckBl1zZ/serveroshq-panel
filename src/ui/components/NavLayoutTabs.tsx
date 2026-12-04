/** resources/js/components/NavLayoutTabs.vue */
import { PanelLeft, PanelTop } from 'lucide-react';
import { useNavLayout } from '@/ui/composables/useNavLayout';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

export default function NavLayoutTabs() {
    const { layout, setLayout } = useNavLayout();

    const options = [
        { value: 'top', Icon: PanelTop, label: trans('Top bar') },
        { value: 'sidebar', Icon: PanelLeft, label: trans('Sidebar') },
    ] as const;

    return (
        <div role="radiogroup" aria-label={trans('Navigation')} className="inline-flex gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-800">
            {options.map(({ value, Icon, label }) => (
                <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={layout === value}
                    className={cn(
                        'flex items-center rounded-md px-3.5 py-1.5 transition-colors',
                        layout === value
                            ? 'bg-white shadow-xs dark:bg-neutral-700 dark:text-neutral-100'
                            : 'text-neutral-500 hover:bg-neutral-200/60 hover:text-black dark:text-neutral-400 dark:hover:bg-neutral-700/60',
                    )}
                    onClick={() => setLayout(value)}
                >
                    <Icon className="-ml-1 h-4 w-4" strokeWidth={1.75} />
                    <span className="ml-1.5 text-sm">{label}</span>
                </button>
            ))}
        </div>
    );
}
