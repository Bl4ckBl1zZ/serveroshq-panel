/** resources/js/components/integrations/DockerHubAccount.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import { shortAgo } from '@/ui/components/deploy/catalog';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { DockerHubAccount as DockerHubAccountData } from '@/ui/components/integrations/dockerHub';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import { registry } from '@/ui/routes/workspace/integrations/docker-hub';

type Props = {
    account: DockerHubAccountData | undefined;
    workspaceSlug: string;
    integrationId: number;
    disabled?: boolean;
};

function pushNote(app: DockerHubAccountData['apps'][number]): string {
    if (!app.redeploy) return trans('Redeploys by hand');
    if (app.lastPushAt) return trans('Last push :when', { when: timeAgo(app.lastPushAt) });

    return app.firstDeliveryAt ? trans('Docker Hub reached it') : trans('Waiting for the first delivery');
}

export default function DockerHubAccount({ account, workspaceSlug, integrationId, disabled = false }: Props) {
    const [taking, setTaking] = useState(false);

    const meta = !account ? null : account.total === 1 ? trans('1 repository') : trans(':count repositories', { count: String(account.total) });

    const appCount = account?.apps.length ?? 0;
    const appsMeta = appCount === 0 ? null : appCount === 1 ? trans('1 app') : trans(':count apps', { count: String(appCount) });

    function useForPulls(): void {
        setTaking(true);
        router.post(onWorkspace(registry({ workspace: workspaceSlug, integration: integrationId })).url, {}, { preserveScroll: true, onFinish: () => setTaking(false) });
    }

    return (
        <>
            <DashTray icon="package-fill" title={trans('Repositories')} meta={meta} panelClass="py-0.5">
                {account === undefined ? (
                    <div className="flex flex-col" role="status" aria-label={trans('Loading repositories')}>
                        {[1, 2, 3].map((n) => (
                            <div key={n} className="flex items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                                <span className="h-3 w-36 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                                <span className="h-3 w-20 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                            </div>
                        ))}
                    </div>
                ) : (
                    <>
                        {account.login.state !== 'linked' ? (
                            <div className="flex flex-wrap items-center gap-3 border-b-[0.5px] border-edge-tray-panel px-3.5 py-3">
                                <p className="min-w-0 flex-1 text-[13px]/5 text-fg-secondary">
                                    {account.login.state === 'other'
                                        ? trans('Deploys pull from Docker Hub as :name, the login saved in Settings. Use this account instead to pull its private images.', {
                                              name: account.login.username ?? '',
                                          })
                                        : trans('Deploys don’t sign in to Docker Hub, so private images won’t pull.')}
                                </p>
                                <DashButton size="sm" label={trans('Use this account for pulls')} loading={taking} disabled={disabled || taking} onClick={useForPulls} />
                            </div>
                        ) : null}
                        {account.error ? (
                            <p className="border-b-[0.5px] border-edge-tray-panel px-3.5 py-2.5 text-[12.5px]/4 text-status-down" role="alert">
                                {account.error}
                            </p>
                        ) : null}
                        {account.repositories.length ? (
                            <ul className="flex flex-col">
                                {account.repositories.map((repo) => (
                                    <li key={repo.repository} className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                                        <a href={repo.url} target="_blank" rel="noopener" className="flex min-w-0 items-center gap-1 text-[13px]/5 hover:underline">
                                            <span className="truncate tracking-[-0.005em] text-fg-muted">{repo.namespace}/</span>
                                            <span className="truncate font-medium tracking-[-0.01em] text-fg-primary">{repo.name}</span>
                                            {repo.private ? <FilledIcon name="lock-fill" size={12} className="shrink-0 text-fg-muted" aria-label={trans('Private')} /> : null}
                                        </a>
                                        <span className="flex-1" />
                                        <span className="shrink-0 text-[12px]/4 tracking-[-0.005em] text-fg-muted" suppressHydrationWarning>
                                            {[
                                                repo.pulls !== null ? trans(':count pulls', { count: String(repo.pulls) }) : null,
                                                repo.pushedAt ? trans('pushed :when', { when: shortAgo(repo.pushedAt) ?? '' }) : null,
                                            ]
                                                .filter(Boolean)
                                                .join(' · ')}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        ) : !account.error ? (
                            <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted">{trans('No repositories yet. Push an image to Docker Hub and it shows here.')}</p>
                        ) : null}
                    </>
                )}
            </DashTray>

            {account?.apps.length ? (
                <DashTray icon="layers-fill" title={trans('Apps from these images')} meta={appsMeta} panelClass="py-0.5">
                    <ul className="flex flex-col">
                        {account.apps.map((app) => (
                            <li key={`${app.machine}/${app.app}`} className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                                <Link href={workspacePath(app.href)} className="flex min-w-0 items-center gap-1.5 text-[13px]/5 font-medium text-fg-primary hover:underline">
                                    <span className="truncate">{app.app}</span>
                                    <span className="truncate font-normal text-fg-muted">{trans('on :machine', { machine: app.machine })}</span>
                                </Link>
                                <span className="min-w-0 truncate font-ui-mono text-[12px]/4 text-fg-muted max-sm:hidden">{app.image}</span>
                                <span className="flex-1" />
                                <span className="shrink-0 text-[12px]/4 text-fg-muted max-sm:hidden" suppressHydrationWarning>
                                    {pushNote(app)}
                                </span>
                                <StatusBadge status={app.redeploy ? 'live' : 'stopped'} label={app.redeploy ? trans('On push') : trans('By hand')} />
                            </li>
                        ))}
                    </ul>
                </DashTray>
            ) : null}
        </>
    );
}
