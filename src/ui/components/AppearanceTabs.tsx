/** resources/js/components/AppearanceTabs.vue */
import { useAppearance } from '@/ui/composables/useAppearance';
import { trans } from '@/ui/lib/i18n';
import { SolarMonitor as Monitor, SolarMoon as Moon, SolarSun as Sun } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';

export default function AppearanceTabs() {
    const { appearance, updateAppearance } = useAppearance();

    const tabs = [
        { value: 'light', Icon: Sun, label: trans('Light') },
        { value: 'dark', Icon: Moon, label: trans('Dark') },
        { value: 'system', Icon: Monitor, label: trans('System') },
    ] as const;

    return (
        <div className="inline-flex gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-800">
            {tabs.map(({ value, Icon, label }) => (
                <button
                    key={value}
                    onClick={() => updateAppearance(value)}
                    className={cn(
                        'flex items-center rounded-md px-3.5 py-1.5 transition-colors',
                        appearance === value
                            ? 'bg-white shadow-xs dark:bg-neutral-700 dark:text-neutral-100'
                            : 'text-neutral-500 hover:bg-neutral-200/60 hover:text-black dark:text-neutral-400 dark:hover:bg-neutral-700/60',
                    )}
                >
                    <Icon className="-ml-1 h-4 w-4" />
                    <span className="ml-1.5 text-sm">{label}</span>
                </button>
            ))}
        </div>
    );
}
