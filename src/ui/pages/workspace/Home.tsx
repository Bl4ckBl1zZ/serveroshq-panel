/** resources/js/pages/workspace/Home.vue */
import { Plug, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import HomeAttention from '@/ui/components/home/HomeAttention';
import HomeBackups from '@/ui/components/home/HomeBackups';
import HomeBusiest from '@/ui/components/home/HomeBusiest';
import HomeEmpty from '@/ui/components/home/HomeEmpty';
import HomeInfra from '@/ui/components/home/HomeInfra';
import type { InfraMachine } from '@/ui/components/home/HomeInfra';
import HomeIssues from '@/ui/components/home/HomeIssues';
import HomeNotice from '@/ui/components/home/HomeNotice';
import HomeOverview from '@/ui/components/home/HomeOverview';
import HomeRailway from '@/ui/components/home/HomeRailway';
import HomeRecentDeploys, { type HomeDeploy } from '@/ui/components/home/HomeRecentDeploys';
import HomeSecurity from '@/ui/components/home/HomeSecurity';
import HomeStartCard from '@/ui/components/home/HomeStartCard';
import type { HomeBackups as Backups, HomeBusy, HomeIssue, HomeOverview as Overview, HomeRailway as Railway, HomeSecurity as Security } from '@/ui/components/home/home';
import MachineConnector from '@/ui/components/home/MachineConnector';
import type { MachineConnectorHandle } from '@/ui/components/home/MachineConnector';
import NewProjectDialog from '@/ui/components/home/NewProjectDialog';
import SupportAsk from '@/ui/components/workspace/SupportAsk';
import { useWhenVisible } from '@/ui/composables/useWhenVisible';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router, usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import settingsRoutes from '@/ui/routes/workspace/settings';
import type { SharedProps, Workspace } from '@/ui/types';

type Props = {
    workspace: Workspace;
    overview: Overview;
    issues: HomeIssue[];
    busiest: HomeBusy[];
    recentDeploys: HomeDeploy[];
    security: Security;
    backups: Backups;
    /** Null when nothing was imported from Railway. */
    railway?: Railway | null;
    panelUpdate: { version: string; current: string } | null;
    supportAsk: { donateUrl: string; licenseUrl: string } | null;
    /** Every machine and what runs on it, on the new dashboard; null on the classic one. */
    infra?: { machines: InfraMachine[]; more: number } | null;
    licenseMachines?: { allowed: number; connected: number; over: number } | null;
};

const POLL_MS = 30_000;

/** The viewer's hour; only the browser knows its time zone. */
function currentHour(): number {
    return new Date().getHours();
}

export default function Home({ workspace, overview, issues, busiest, recentDeploys, security, backups, railway = null, panelUpdate, supportAsk, licenseMachines, infra = null }: Props) {
    const page = usePage<SharedProps>();
    const mounted = useMounted();

    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;
    const hasMachines = overview.machines > 0;
    // Railway services show on the home page with or without machines, so it polls for them too.
    const hasLive = hasMachines || railway !== null;

    const firstName = page.props.auth.user.name.trim().split(/\s+/)[0] ?? '';

    // Bumped by the poll so the greeting follows the clock.
    const [, setClockTick] = useState(0);
    const hour = mounted ? currentHour() : null;

    const greeting = (() => {
        const name = String(firstName);
        if (hour === null) return '';
        if (hour >= 5 && hour < 12) {
            return trans('Good morning, :name', { name });
        }
        if (hour >= 12 && hour < 18) {
            return trans('Good afternoon, :name', { name });
        }

        return trans('Good evening, :name', { name });
    })();

    const standing = (() => {
        const count = issues.length;
        const name = workspace.name;
        if (count === 0) {
            return trans('Here’s how :name is doing. Nothing needs a look.', { name });
        }

        return count === 1
            ? trans('Here’s how :name is doing. 1 thing needs a look.', { name })
            : trans('Here’s how :name is doing. :count things need a look.', { name, count: String(count) });
    })();

    const connector = useRef<MachineConnectorHandle>(null);
    const [creating, setCreating] = useState(false);

    function connect(): void {
        connector.current?.open();
    }

    const updateHref = `${onWorkspace(settingsRoutes.general(workspace.slug)).url}#updates`;

    const hasNotices = panelUpdate !== null || supportAsk !== null || issues.length > 0;

    const whenVisible = useWhenVisible();
    const hasLiveRef = useRef(hasLive);
    useEffect(() => {
        hasLiveRef.current = hasLive;
    });

    useEffect(() => {
        let pollTimer: ReturnType<typeof setTimeout> | undefined;
        let polling = true;

        function poll(): void {
            clearTimeout(pollTimer);
            if (!polling) return;
            pollTimer = setTimeout(
                () =>
                    whenVisible(() => {
                        setClockTick((tick) => tick + 1);
                        if (!hasLiveRef.current) {
                            poll();

                            return;
                        }
                        router.reload({
                            only: ['overview', 'issues', 'busiest', 'recentDeploys', 'security', 'backups', 'railway', 'infra'],
                            onFinish: poll,
                        });
                    }),
                POLL_MS,
            );
        }

        poll();

        return () => {
            polling = false;
            clearTimeout(pollTimer);
        };
    }, [whenVisible]);

    const notice = panelUpdate ? (
        <HomeNotice
            href={updateHref}
            title={trans('Update available')}
            detail={trans('ServerOS :version is available. You’re on :current.', { version: panelUpdate.version, current: panelUpdate.current })}
            action={trans('Update')}
        />
    ) : null;

    return (
        <>
            <Head title={trans('Home')} />

            <DashHeader
                crumbs={[{ label: trans('Home') }]}
                actions={
                    canManage ? (
                        <>
                            <DashButton icon={Plug} label={trans('Connect machine')} aria-haspopup="dialog" className="max-sm:hidden!" onClick={connect} />
                            <DashButton variant="primary" icon={Plus} label={trans('New project')} aria-haspopup="dialog" onClick={() => setCreating(true)} />
                        </>
                    ) : undefined
                }
            />

            {!hasMachines ? (
                <div className="flex min-h-full flex-col">
                    {hasNotices || railway ? (
                        <div className="flex flex-col gap-3 px-6 pt-6">
                            {notice}
                            {supportAsk ? <SupportAsk ask={supportAsk} workspaceId={workspace.id} /> : null}
                            {issues.length ? <HomeIssues issues={issues} canDismiss={canManage} /> : null}
                            {railway ? <HomeRailway railway={railway} /> : null}
                        </div>
                    ) : null}
                    <div className="flex grow flex-col items-center justify-center px-4 pb-[120px]">
                        <HomeEmpty canManage={canManage} onConnect={connect} onCreate={() => setCreating(true)} />
                    </div>
                </div>
            ) : (
                <div className="@container flex min-w-0 flex-col gap-6 px-4 pt-7 pb-8 sm:px-8">
                    <div className="flex min-w-0 flex-col gap-1">
                        <h1 className="truncate text-[20px]/7 font-medium tracking-[-0.015em] text-fg-primary">{greeting}</h1>
                        <p className="text-[13px]/5 tracking-[-0.005em] text-fg-tertiary">{standing}</p>
                    </div>

                    <div className="flex min-w-0 flex-col gap-3">
                        {notice}
                        {supportAsk ? <SupportAsk ask={supportAsk} workspaceId={workspace.id} /> : null}
                        <HomeOverview overview={overview} workspace={workspace} licenseMachines={licenseMachines} />
                        {infra ? (
                            <>
                                {issues.length ? <HomeIssues issues={issues} canDismiss={canManage} /> : null}
                                <HomeInfra infra={infra} slug={workspace.slug} />
                            </>
                        ) : (
                            <>
                                <div className="flex min-w-0 flex-col gap-3 @4xl:flex-row">
                                    <HomeAttention issues={issues} canDismiss={canManage} className="@4xl:flex-1" />
                                    <HomeBusiest machines={busiest} className="@4xl:w-[430px] @4xl:shrink-0" />
                                </div>
                                <div className="grid min-w-0 gap-3 @3xl:grid-cols-2">
                                    <HomeSecurity security={security} />
                                    <HomeBackups backups={backups} />
                                </div>
                            </>
                        )}
                        <HomeRecentDeploys slug={workspace.slug} deploys={recentDeploys} />
                        {railway ? <HomeRailway railway={railway} /> : null}
                    </div>
                </div>
            )}

            {!hasMachines && canManage ? <HomeStartCard onConnect={connect} /> : null}
            {canManage ? <MachineConnector ref={connector} /> : null}
            {canManage ? <NewProjectDialog open={creating} onOpenChange={setCreating} /> : null}
        </>
    );
}
