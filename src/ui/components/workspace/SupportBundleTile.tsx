/** resources/js/components/workspace/SupportBundleTile.vue */
import Tile from '@/ui/components/workspace/Tile';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { SolarBug as Bug, SolarDownload as Download } from '@/ui/lib/solarIcons';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { supportBundle } from '@/ui/routes/workspace';

export default function SupportBundleTile() {
    const page = usePage<{ workspace: { slug: string } }>();

    const href = onWorkspace(supportBundle(page.props.workspace.slug)).url;

    return (
        <Tile id="support-bundle" title={trans('Support bundle')} description={trans('Versions, health checks and recent logs, to share when you ask for help.')} icon={Bug}>
            <div className="flex flex-wrap items-center justify-between gap-4">
                <p className="max-w-xl text-[13px]/5 text-(--ds-text-muted)">{trans('Passwords, keys, tokens and cookies are removed. Look it over before you share it.')}</p>
                <a href={href} download className={appButtonClasses('secondary', 'sm')} data-test="support-bundle-download">
                    <Download className="size-3.5" />
                    {trans('Download')}
                </a>
            </div>
        </Tile>
    );
}
