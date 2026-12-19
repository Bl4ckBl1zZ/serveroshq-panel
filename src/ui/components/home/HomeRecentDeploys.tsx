import { deployBadge, triggerLabel, type DeployRow } from '@/ui/components/apps/appTypes';
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machineServices from '@/ui/routes/workspace/machines/services';

export type HomeDeploy = Pick<DeployRow, 'id' | 'kind' | 'state' | 'phase' | 'progress' | 'trigger' | 'by' | 'createdAt'> & {
    name: string;
    machine: string;
    machineId: number;
    serviceKey: string | null;
};

export default function HomeRecentDeploys({ slug, deploys }: { slug: string; deploys: HomeDeploy[] }) {
    return (
        <DashTray icon="history" title={trans('Recent deploys')}>
            {deploys.length ? (
                <ol className="divide-y divide-edge">
                    {deploys.map((deploy) => {
                        const url = deploy.serviceKey ? onWorkspace(machineServices.show({ workspace: slug, machine: deploy.machineId, service: deploy.serviceKey })).url : null;
                        const row = (
                            <div className="flex items-center gap-3 px-4 py-3 text-[13px]/5">
                                <div className="min-w-0 grow">
                                    <div className="truncate font-medium">{deploy.name}</div>
                                    <div className="truncate text-fg-muted">{[deploy.machine, triggerLabel(deploy.trigger, deploy.kind), deploy.by].filter(Boolean).join(' · ')}</div>
                                </div>
                                <div className="flex shrink-0 flex-col items-end gap-1 @xl:flex-row @xl:items-center @xl:gap-4">
                                    <StatusBadge {...deployBadge(deploy)} />
                                    <span className="text-[12px] text-fg-muted @xl:w-28 @xl:text-right" suppressHydrationWarning>{timeAgo(deploy.createdAt)}</span>
                                </div>
                            </div>
                        );
                        return <li key={deploy.id}>{url ? <Link className="block hover:bg-surface-hover" href={url + '/deploys'}>{row}</Link> : row}</li>;
                    })}
                </ol>
            ) : <p className="px-4 py-10 text-center text-[13px]/5 text-fg-muted">{trans('No deploys yet.')}</p>}
        </DashTray>
    );
}
