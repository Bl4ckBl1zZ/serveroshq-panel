/** resources/js/pages/workspace/settings/Appearance.vue */
import type { ComponentType } from 'react';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import Tile from '@/ui/components/workspace/Tile';
import { useAppearance } from '@/ui/composables/useAppearance';
import { useDashboardDesign } from '@/ui/composables/useDashboardDesign';
import { packageModules } from '@/ui/extensions';
import { trans } from '@/ui/lib/i18n';
import { Head, usePage } from '@/ui/lib/inertia';
import { SolarLayoutDashboard as LayoutDashboard, SolarPalette as Palette } from '@/ui/lib/solarIcons';
import { forcedAppearance } from '@/ui/lib/workspaceTheme';
import type { WorkspaceTheme } from '@/ui/lib/workspaceTheme';

const designs = [
    ['new', 'New'],
    ['classic', 'Classic'],
] as const;

const choices = [
    ['light', 'Light'],
    ['dark', 'Dark'],
    ['system', 'System'],
] as const;

// Sections a package adds at the end of the page, with props it adds through pagePropsFor.
const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots/workspace/settings/Appearance');

export default function Appearance() {
    const { appearance, updateAppearance } = useAppearance();
    const { design, setDesign } = useDashboardDesign();
    const page = usePage<{ workspaceTheme?: WorkspaceTheme | null }>();
    const forced = forcedAppearance(page.props.workspaceTheme?.css ?? null);

    return (
        <>
            <Head title={trans('Appearance')} />

            <div className="flex flex-col">
                <Tile
                    id="dashboard-design"
                    title={trans('Dashboard')}
                    description={trans('The new dashboard puts each page on its own panel, with search at the top. You can switch back at any time, and only you see the change.')}
                    icon={LayoutDashboard}
                >
                    <div className="ds-segments self-start" role="group" aria-label={trans('Dashboard')}>
                        {designs.map(([value, label]) => (
                            <button key={value} type="button" className="cursor-pointer" aria-pressed={design === value} onClick={() => setDesign(value)}>
                                {trans(label)}
                            </button>
                        ))}
                    </div>
                </Tile>

                <Tile id="appearance" title={trans('Theme')} description={trans('How the dashboard looks for you, on every device.')} icon={Palette}>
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

                <ExtensionSlot name="workspace/settings/Appearance/end" parts={slotParts} />
            </div>
        </>
    );
}
