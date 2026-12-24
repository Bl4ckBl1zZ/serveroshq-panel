/** resources/js/pages/workspace/MachineSettings.vue */
import { Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import type { MachineCloudServer } from '@/ui/components/integrations/integrations';
import type { MachineTailnet } from '@/ui/components/integrations/tailscale';
import type { Machine } from '@/ui/components/machines/machines';
import MovePanel from '@/ui/components/machines/MovePanel';
import type { Move } from '@/ui/components/machines/MovePanel';
import CloudServerTray from '@/ui/components/machines/server/CloudServerTray';
import MachineServerActions from '@/ui/components/machines/server/MachineServerActions';
import type { MachineServerActionsHandle, ServerAction } from '@/ui/components/machines/server/MachineServerActions';
import LogRulesCard from '@/ui/components/machines/settings/LogRulesCard';
import type { LogSkipProps, SkippedLogs } from '@/ui/components/machines/settings/LogRulesCard';
import MachineDetails from '@/ui/components/machines/settings/MachineDetails';
import MachineHead from '@/ui/components/machines/settings/MachineHead';
import SettingsRail from '@/ui/components/machines/settings/SettingsRail';
import type { CollectedData, PolicyProps } from '@/ui/components/machines/settings/SettingsRail';
import StatusPageSettings from '@/ui/components/machines/settings/StatusPageSettings';
import type { StatusPageProps } from '@/ui/components/machines/settings/StatusPageSettings';
import TailnetTray from '@/ui/components/machines/TailnetTray';
import TrafficSettings from '@/ui/components/machines/TrafficSettings';
import type { TrafficSettingsProps } from '@/ui/components/machines/TrafficSettings';
import TunnelSettings from '@/ui/components/machines/TunnelSettings';
import type { TunnelSettingsProps } from '@/ui/components/machines/TunnelSettings';
import type { Tag } from '@/ui/components/tags/tags';
import { usePathTab } from '@/ui/composables/usePathTab';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import type { Workspace } from '@/ui/types';

type Props = {
    workspace: Workspace;
    machine: Machine;
    canManage: boolean;
    moveTargets: { id: number; name: string }[];
    move: Move | null;
    movesEnabled: boolean;
    deployEnabled: boolean;
    detected: {
        provider: string | null;
        region: string | null;
        tier: string | null;
    };
    providers: string[];
    tags: Tag[];
    updatesWaiting: number;
    statusPage: StatusPageProps;
    policy: PolicyProps;
    logSkip: LogSkipProps;
    tunnel: TunnelSettingsProps | null;
    traffic: TrafficSettingsProps;
    planAllows: boolean;
    environments: string[];
    collectedData?: CollectedData;
    skippedLogs?: SkippedLogs;
    cloudServer?: MachineCloudServer | null;
    tailnet?: MachineTailnet | null;
};

function isClearing(data: CollectedData | undefined): boolean {
    return ['queued', 'running'].includes(data?.status?.state ?? '');
}

export default function MachineSettings({
    workspace,
    machine,
    canManage,
    moveTargets,
    move,
    movesEnabled,
    deployEnabled,
    detected,
    providers,
    tags,
    updatesWaiting,
    statusPage,
    policy,
    logSkip,
    tunnel,
    traffic,
    planAllows,
    environments,
    collectedData,
    skippedLogs,
    cloudServer,
    tailnet,
}: Props) {
    const serverActions = useRef<MachineServerActionsHandle | null>(null);

    function serverAction(action: ServerAction): void {
        serverActions.current?.open(action);
    }

    const args = {
        workspace: workspace.slug,
        machine: machine.id!,
    };
    const settingsBase = onWorkspace(machinesRoutes.settings(args)).url;
    const machineUrl = onWorkspace(machinesRoutes.show(args)).url;
    const machinesUrl = onWorkspace(machinesRoutes.index(workspace.slug)).url;

    const [tab, setTab] = usePathTab(settingsBase, ['general', 'status'] as const);

    function show(view: 'general' | 'status'): void {
        setTab(view);
        // DashTabs doesn't pass attributes through, so the tab bar is found by its class (Vue: [data-machine-tabs]).
        document.querySelector('main .machine-tabs')?.scrollIntoView({
            block: 'nearest',
        });
    }

    const online = machine.connection === 'online' || machine.connection === 'degraded';
    const hasPlan = workspace.billing.plan !== null || workspace.billing.selfHosted === true;
    const deployBlocked = ((): string | null => {
        if (!hasPlan) return trans('Your plan has ended, so deploys are paused. Everything already running keeps running.');
        if (!canManage) return trans('You need permission to manage machines to deploy here.');
        if (!deployEnabled) return trans('Deploys aren’t set up on this panel yet.');
        if (!online) return trans('The machine is offline.');

        return null;
    })();

    const statusSummary = {
        live: statusPage.exists && statusPage.enabled,
        public: statusPage.public,
    };

    const serviceNames = [...new Set((machine.inventory?.services ?? []).filter((service) => !service.hidden).map((service) => service.name.replace(/^\//, '')))].sort();

    const [saved, setSaved] = useState(false);
    const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    function markSaved(): void {
        setSaved(true);
        clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSaved(false), 2500);
    }

    const collectedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const unmounted = useRef(false);
    const live = useRef({ canManage, machineId: machine.id });
    useEffect(() => {
        live.current = { canManage, machineId: machine.id };
    });

    function loadCollected(): void {
        if (!live.current.canManage || !live.current.machineId) return;
        clearTimeout(collectedTimer.current);
        let again = false;
        router.reload({
            only: ['collectedData', 'skippedLogs'],
            onSuccess: (page) => {
                again = isClearing((page.props as { collectedData?: CollectedData }).collectedData);
            },
            onFinish: () => {
                if (again && !unmounted.current) {
                    collectedTimer.current = setTimeout(loadCollected, 3000);
                }
            },
        });
    }

    function onLogRulesChanged(): void {
        markSaved();
        loadCollected();
    }

    // Vue: watch(missing, m => m && loadCollected()), onMounted(loadCollected), onBeforeUnmount.
    const missing = collectedData === undefined || skippedLogs === undefined;
    useWatch(missing, (now) => {
        if (now) loadCollected();
    });

    useEffect(() => {
        unmounted.current = false;
        const start = setTimeout(loadCollected, 0);

        return () => {
            unmounted.current = true;
            clearTimeout(start);
            clearTimeout(collectedTimer.current);
            clearTimeout(savedTimer.current);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return (
        <>
            <Head title={trans(':name settings', { name: machine.name })} />

            <DashHeader
                crumbs={[
                    { label: trans('Machines'), href: machinesUrl },
                    {
                        label: machine.name,
                        logo: machine.iconUrl ? undefined : machine.provider,
                        image: machine.iconUrl,
                        href: machineUrl,
                    },
                    tab === 'status' ? { label: trans('Settings'), href: settingsBase } : { label: trans('Settings') },
                    ...(tab === 'status' ? [{ label: trans('Status page') }] : []),
                ]}
                meta={
                    saved ? (
                        <span className="text-[12.5px] text-fg-faint" role="status">
                            {trans('Saved')}
                        </span>
                    ) : null
                }
                actions={
                    <>
                        {canManage ? <DashButton icon="terminal-fill" label={trans('Terminal')} href={`${machineUrl}/terminal`} /> : null}
                        <span className="inline-flex" title={deployBlocked ?? undefined}>
                            <DashButton variant="primary" icon={Plus} label={trans('Deploy service')} href={deployBlocked ? undefined : `${machineUrl}?deploy`} disabled={deployBlocked !== null} />
                        </span>
                    </>
                }
            />

            <div className="flex min-h-full flex-col">
                <MachineHead machine={machine} workspaceSlug={workspace.slug} settingsUrl={settingsBase} updatesWaiting={updatesWaiting} />

                <div className="flex grow flex-col xl:flex-row">
                    {tab === 'general' ? (
                        <>
                            <div className="flex min-w-0 flex-1 flex-col gap-3 px-6 py-4">
                                {machine.id ? (
                                    <MachineDetails
                                        machine={machine}
                                        workspaceSlug={workspace.slug}
                                        environments={environments}
                                        detected={detected}
                                        providers={providers}
                                        tags={tags}
                                        canManage={canManage}
                                        onSaved={markSaved}
                                    />
                                ) : null}
                                {cloudServer && canManage ? <CloudServerTray cloud={cloudServer} onAction={serverAction} /> : null}
                                {machine.id ? (
                                    <LogRulesCard
                                        machineId={machine.id}
                                        machineName={machine.name}
                                        workspaceSlug={workspace.slug}
                                        logSkip={logSkip}
                                        skipped={skippedLogs}
                                        serviceNames={serviceNames}
                                        canManage={canManage}
                                        onChanged={onLogRulesChanged}
                                    />
                                ) : null}
                                {machine.id ? <TrafficSettings machineId={machine.id} machineName={machine.name} traffic={traffic} canManage={canManage} /> : null}
                                {tailnet && canManage && machine.id ? <TailnetTray machineId={machine.id} machineName={machine.name} tailnet={tailnet} /> : null}
                                {tunnel && machine.id ? <TunnelSettings machineId={machine.id} machineName={machine.name} tunnel={tunnel} canManage={canManage} /> : null}
                                {canManage && machine.id && (movesEnabled || move) ? (
                                    <MovePanel machineId={machine.id} machineName={machine.name} targets={moveTargets} move={move} enabled={movesEnabled} />
                                ) : null}
                            </div>
                            <SettingsRail
                                machine={machine}
                                workspaceSlug={workspace.slug}
                                workspaceName={workspace.name}
                                policy={policy}
                                statusPage={statusSummary}
                                planAllows={planAllows}
                                collectedData={collectedData}
                                canManage={canManage}
                                onStatus={() => show('status')}
                                onCleared={loadCollected}
                            />
                        </>
                    ) : machine.id ? (
                        <StatusPageSettings
                            machine={machine}
                            workspaceSlug={workspace.slug}
                            statusPage={statusPage}
                            planAllows={planAllows}
                            canManage={canManage}
                            onBack={() => show('general')}
                            onSaved={markSaved}
                        />
                    ) : null}
                </div>
            </div>
            {machine.id && canManage && cloudServer ? <MachineServerActions ref={serverActions} machine={{ id: machine.id, name: machine.name }} cloud={cloudServer} /> : null}
        </>
    );
}
