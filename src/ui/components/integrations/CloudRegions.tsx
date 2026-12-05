/** resources/js/components/integrations/CloudRegions.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import DashTray from '@/ui/components/dash/DashTray';
import type { CloudRegion } from '@/ui/components/integrations/integrations';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import serverRoutes from '@/ui/routes/workspace/integrations/servers';
import type { Workspace } from '@/ui/types';

type Props = {
    regions?: { list: CloudRegion[]; error: string | null };
    integrationId: number;
    disabled?: boolean;
};

function pickedFrom(regions: Props['regions']): Record<string, boolean> {
    return Object.fromEntries((regions?.list ?? []).map((region) => [region.name, region.chosen]));
}

export default function CloudRegions({ regions, integrationId, disabled = false }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const [picked, setPicked] = useState<Record<string, boolean>>(() => pickedFrom(regions));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    function reset(): void {
        setPicked(pickedFrom(regions));
        setError('');
    }

    useWatch(regions, (value) => {
        setPicked(pickedFrom(value));
        // A failed save can send fresh regions too; its error stays.
        if (!saving) setError('');
    });

    const chosen = (regions?.list ?? []).filter((region) => picked[region.name]);
    const changed = (regions?.list ?? []).some((region) => !!picked[region.name] !== region.chosen);
    const meta = regions ? trans(':count of :total', { count: String(chosen.length), total: String(regions.list.length) }) : null;

    function locked(region: CloudRegion): string | null {
        if (region.default) return trans('The default region is always on.');
        if (region.chosen && region.linked.length) return trans(':machines linked here', { machines: region.linked.join(', ') });

        return null;
    }

    function save(): void {
        setSaving(true);
        setError('');
        router.put(
            onWorkspace(serverRoutes.regions({ workspace: page.props.workspace.slug, integration: integrationId })).url,
            { regions: chosen.map((region) => region.name) },
            {
                preserveScroll: true,
                only: ['regions', 'servers', 'integration', 'usage'],
                onError: (errors) => {
                    setError(errors.regions ?? trans('That didn’t work. Try again.'));
                },
                onFinish: () => setSaving(false),
            },
        );
    }

    return (
        <DashTray
            icon="globe-fill"
            title={trans('Regions')}
            meta={meta}
            panelClass="py-0.5"
            actions={
                changed ? (
                    <>
                        <DashButton size="sm" label={trans('Undo')} onClick={reset} />
                        <DashButton size="sm" variant="primary" label={trans('Save')} loading={saving} disabled={disabled} onClick={save} />
                    </>
                ) : undefined
            }
        >
            {!regions ? (
                <div className="flex flex-col" role="status" aria-label={trans('Loading regions')}>
                    {[1, 2, 3].map((n) => (
                        <div key={n} className="flex items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                            <span className="h-3 w-32 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                        </div>
                    ))}
                </div>
            ) : (
                <>
                    {regions.error || error ? (
                        <p className="border-b-[0.5px] border-edge-tray-panel px-3.5 py-2.5 text-[12.5px]/[18px] text-status-down" role="alert">
                            {error || regions.error}
                        </p>
                    ) : null}
                    <p className="border-b-[0.5px] border-edge-tray-panel px-3.5 py-2.5 text-[12.5px]/[18px] text-fg-muted">
                        {trans('ServerOS lists the servers in these regions and links them to your machines. New servers can go in any of them.')}
                    </p>
                    <ul className="grid grid-cols-1 sm:grid-cols-2">
                        {regions.list.map((region) => {
                            const lock = locked(region);
                            return (
                                <li
                                    key={region.name}
                                    className="border-t-[0.5px] border-edge-tray-panel first:border-t-0 sm:[&:nth-child(2)]:border-t-0 sm:[&:nth-child(even)]:border-l-[0.5px]"
                                >
                                    <label
                                        className={cn('flex min-w-0 items-center gap-3 px-3.5 py-2.5', lock || disabled ? 'cursor-default' : 'cursor-pointer hover:bg-surface-hover')}
                                        title={lock ?? undefined}
                                    >
                                        <DashCheckbox
                                            value={picked[region.name]}
                                            onValueChange={(value) => setPicked((current) => ({ ...current, [region.name]: value }))}
                                            label={region.city}
                                            disabled={!!lock || disabled}
                                        />
                                        <span className="flex min-w-0 flex-1 flex-col">
                                            <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{region.city}</span>
                                            <span className="truncate font-ui-mono text-[11.5px]/4 text-fg-muted">
                                                {region.name}
                                                {region.default ? ` · ${trans('default')}` : null}
                                            </span>
                                        </span>
                                        {region.chosen ? (
                                            <span className="shrink-0 text-[12px]/4 text-fg-tertiary tabular-nums">
                                                {region.servers === 1 ? trans('1 server') : trans(':count servers', { count: String(region.servers) })}
                                            </span>
                                        ) : null}
                                    </label>
                                </li>
                            );
                        })}
                    </ul>
                </>
            )}
        </DashTray>
    );
}
