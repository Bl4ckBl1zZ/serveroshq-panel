/** resources/js/pages/workspace/settings/Appearance.vue */
import Tile from '@/ui/components/workspace/Tile';
import { useAppearance } from '@/ui/composables/useAppearance';
import { trans } from '@/ui/lib/i18n';
import { Head, usePage } from '@/ui/lib/inertia';
import { SolarLayoutDashboard as LayoutDashboard } from '@/ui/lib/solarIcons';
import { forcedAppearance } from '@/ui/lib/workspaceTheme';
import type { WorkspaceTheme } from '@/ui/lib/workspaceTheme';

const choices = [
    ['light', 'Light'],
    ['dark', 'Dark'],
    ['system', 'System'],
] as const;

export default function Appearance() {
    const { appearance, updateAppearance } = useAppearance();
    const page = usePage<{ workspaceTheme?: WorkspaceTheme | null }>();
    const forced = forcedAppearance(page.props.workspaceTheme?.css ?? null);

    return (
        <>
            <Head title={trans('Appearance')} />

            <Tile id="appearance" title={trans('Theme')} description={trans('How the dashboard looks for you, on every device.')} icon={LayoutDashboard}>
                <div className="flex flex-col gap-6">
                    <div className="flex flex-col gap-2">
                        <div className="ds-segments self-start" role="group" aria-label={trans('Theme')}>
                            {choices.map(([value, label]) => (
                                <button key={value} type="button" className="cursor-pointer" aria-pressed={appearance === value} onClick={() => updateAppearance(value)}>
                                    {trans(label)}
                                </button>
                            ))}
                        </div>
                        {forced ? (
                            <span className="text-xs/4 text-(--ds-text-muted)">
                                {forced === 'dark'
                                    ? trans('This workspace’s theme is made for dark mode, so the dashboard stays dark here.')
                                    : trans('This workspace’s theme is made for light mode, so the dashboard stays light here.')}
                            </span>
                        ) : null}
                    </div>
                </div>
            </Tile>
        </>
    );
}
