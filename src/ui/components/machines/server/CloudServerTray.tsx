/** resources/js/components/machines/server/CloudServerTray.vue */
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import type { MachineCloudServer } from '@/ui/components/integrations/integrations';
import { sizeLine } from '@/ui/components/integrations/integrations';
import OperationSteps from '@/ui/components/integrations/OperationSteps';
import { operationActive } from '@/ui/components/integrations/useOperation';
import type { ServerAction } from '@/ui/components/machines/server/MachineServerActions';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import integrationRoutes from '@/ui/routes/workspace/integrations';
import type { Workspace } from '@/ui/types';

/** emit('action', x) → onAction(x). */
export default function CloudServerTray({ cloud, onAction }: { cloud: MachineCloudServer; onAction?: (action: ServerAction) => void }) {
    const page = usePage<{ workspace: Workspace }>();
    const accountUrl = onWorkspace(
        integrationRoutes.show({
            workspace: page.props.workspace.slug,
            integration: cloud.integration.id,
        }),
    ).url;

    const busy = operationActive(cloud.operation);
    const readOnly = !cloud.can.some((c) => c !== 'servers');
    const place = [cloud.server.city, cloud.server.location].filter(Boolean).join(' · ');
    const statusText = {
        running: trans('Running'),
        starting: trans('Starting'),
        stopping: trans('Stopping'),
        off: trans('Off'),
        deleting: trans('Being deleted'),
        other: trans('Busy'),
    }[cloud.server.status];

    return (
        <DashTray
            panelClass="gap-1 px-[18px] pt-3 pb-1"
            icon="machines-fill"
            title={trans(':provider server', { provider: cloud.integration.name })}
            meta={cloud.integration.label}
            actions={
                <Link href={accountUrl} className="flex items-center gap-1 text-[12.5px]/4 text-fg-muted hover:text-fg-primary">
                    {trans('Account')}
                </Link>
            }
        >
            {busy && cloud.operation ? (
                <div className="border-b-[0.5px] border-edge-tabs py-3">
                    <OperationSteps operation={cloud.operation} />
                </div>
            ) : null}
            <SettingsRow label={trans('Server')} hint={`${cloud.server.name} · ${statusText}`} />
            <SettingsRow label={cloud.rules.sizing === 'custom' ? trans('Size') : trans('Type')} hint={`${cloud.server.typeLabel} · ${sizeLine(cloud.server)}`}>
                {cloud.can.includes('resize') ? <DashButton size="sm" label={trans('Resize')} disabled={busy} onClick={() => onAction?.('resize')} /> : null}
            </SettingsRow>
            <SettingsRow label={trans('Location')} hint={place} />
            {readOnly ? (
                <SettingsRow
                    label={trans('Read only')}
                    hint={trans('ServerOS lists it, but doesn’t change it at :provider', {
                        provider: cloud.integration.name,
                    })}
                />
            ) : null}
            {cloud.can.includes('snapshots') ? (
                <SettingsRow
                    label={trans('Snapshots')}
                    hint={trans('Copies of its disk, kept at :provider', {
                        provider: cloud.integration.name,
                    })}
                >
                    <DashButton size="sm" label={trans('Snapshots')} onClick={() => onAction?.('snapshots')} />
                </SettingsRow>
            ) : null}
            {cloud.can.includes('power') ? (
                <SettingsRow label={trans('Power')} hint={trans('Works even when the daemon is offline')}>
                    <DashButton size="sm" label={trans('Restart')} disabled={busy} onClick={() => onAction?.('reboot')} />
                    <DashButton size="sm" label={trans('Power cycle')} disabled={busy} onClick={() => onAction?.('power_cycle')} />
                </SettingsRow>
            ) : null}
            {cloud.can.includes('delete_servers') ? (
                <SettingsRow
                    label={trans('Delete the server')}
                    hint={trans('Deletes it and its disk at :provider for good', {
                        provider: cloud.integration.name,
                    })}
                >
                    <DashButton size="sm" className="text-status-down!" label={trans('Delete server')} disabled={busy} onClick={() => onAction?.('delete')} />
                </SettingsRow>
            ) : null}
        </DashTray>
    );
}
