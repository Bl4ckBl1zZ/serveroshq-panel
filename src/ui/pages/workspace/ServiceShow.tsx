/** resources/js/pages/workspace/ServiceShow.vue */
import { Ellipsis, Plus, X } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import AppAutoDeploy from '@/ui/components/apps/AppAutoDeploy';
import AppBuildSettings from '@/ui/components/apps/AppBuildSettings';
import AppDeployHistory from '@/ui/components/apps/AppDeployHistory';
import AppDeployMenu from '@/ui/components/apps/AppDeployMenu';
import type { AppDeployMenuHandle } from '@/ui/components/apps/AppDeployMenu';
import AppDeployStatus from '@/ui/components/apps/AppDeployStatus';
import AppEnvironment from '@/ui/components/apps/AppEnvironment';
import AppJobLog from '@/ui/components/apps/AppJobLog';
import AppScaling from '@/ui/components/apps/AppScaling';
import AppSchedules from '@/ui/components/apps/AppSchedules';
import type { AppDeploy, DeployJob, DeployRow, SettingsKey } from '@/ui/components/apps/appTypes';
import { isFailed, shortSha } from '@/ui/components/apps/appTypes';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTab from '@/ui/components/dash/DashTab';
import DashTabs from '@/ui/components/dash/DashTabs';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import InputError from '@/ui/components/InputError';
import type { CloudflareApp, CloudflareCheck } from '@/ui/components/integrations/cloudflare';
import CloudflareDnsNote from '@/ui/components/integrations/CloudflareDnsNote';
import type { DockerHubApp } from '@/ui/components/integrations/dockerHub';
import type { ServiceSentry } from '@/ui/components/integrations/incidents';
import AppLimitsDialog from '@/ui/components/machines/AppLimitsDialog';
import AppSiteDialog from '@/ui/components/machines/AppSiteDialog';
import AppVariablesDialog from '@/ui/components/machines/AppVariablesDialog';
import CloneServiceDialog from '@/ui/components/machines/CloneServiceDialog';
import DatabaseBrowser from '@/ui/components/machines/DatabaseBrowser';
import ExistingSitesTraffic from '@/ui/components/machines/ExistingSitesTraffic';
import type { ExistingSitesTrafficProps } from '@/ui/components/machines/ExistingSitesTraffic';
import FileBrowser from '@/ui/components/machines/FileBrowser';
import type { FilePlace } from '@/ui/components/machines/FileBrowser';
import type { Machine } from '@/ui/components/machines/machines';
import type { Service, ServiceStat } from '@/ui/components/machines/serviceFormat';
import SiteTraffic from '@/ui/components/machines/SiteTraffic';
import DeploySettingsDialog from '@/ui/components/service/DeploySettingsDialog';
import ServiceCharts from '@/ui/components/service/ServiceCharts';
import ServiceConsole from '@/ui/components/service/ServiceConsole';
import ServiceDeploys from '@/ui/components/service/ServiceDeploys';
import ServiceDetails from '@/ui/components/service/ServiceDetails';
import ServiceDomain from '@/ui/components/service/ServiceDomain';
import ServiceImage from '@/ui/components/service/ServiceImage';
import ServiceLogs from '@/ui/components/service/ServiceLogs';
import ServiceRail from '@/ui/components/service/ServiceRail';
import ServiceSecrets from '@/ui/components/service/ServiceSecrets';
import ServiceUsage from '@/ui/components/service/ServiceUsage';
import ServiceVariables from '@/ui/components/service/ServiceVariables';
import type { AppVersion, LinkedDatabase, LogSummary, ServiceApp, ServiceDomainInfo, ServiceStack, ServiceUsage as Usage, UsagePoint } from '@/ui/components/service/serviceTypes';
import { statusOf } from '@/ui/components/service/serviceTypes';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import ContainerConfig from '@/ui/components/workspace/ContainerConfig';
import DangerButton from '@/ui/components/workspace/DangerButton';
import ImageUploadField from '@/ui/components/workspace/ImageUploadField';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import TickBox from '@/ui/components/workspace/TickBox';
import { usePathTab } from '@/ui/composables/usePathTab';
import { useZipUpload } from '@/ui/composables/useZipUpload';
import { describe, errorMessage, jobReason, reasonIn } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';
import { store as storeVersion } from '@/ui/routes/workspace/apps/versions';
import fixesRoutes from '@/ui/routes/workspace/fixes';
import logsRoutes from '@/ui/routes/workspace/logs';
import machinesRoutes from '@/ui/routes/workspace/machines';
import { retry as retryJob } from '@/ui/routes/workspace/machines/jobs';
import machineServices from '@/ui/routes/workspace/machines/services';
import { update as updateIcon } from '@/ui/routes/workspace/machines/services/icon';
import servicesRoutes from '@/ui/routes/workspace/services';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

type ServiceJob = {
    id: string;
    kind: string;
    action: string | null;
    command: string | null;
    state: string;
    log: string[];
    result: Record<string, unknown> | null;
    error: { message?: string; next_step?: string } | null;
    createdAt: string | null;
};

type Props = {
    workspace: Workspace;
    machine: Machine;
    service: Service & {
        managed: boolean;
        container: boolean;
        missing?: boolean;
    };
    brand: { slug: string; name: string } | null;
    stack: ServiceStack;
    linked: LinkedDatabase;
    usage: Usage;
    logs: LogSummary;
    messages?: Record<string, string>;
    stats: ServiceStat | null;
    removable: boolean;
    inspect: { available: boolean } | null;
    database: { engine: 'postgres' | 'mysql' } | null;
    clone: { unavailable: string | null; name: string; port: number } | null;
    links: string[];
    range: string;
    history: UsagePoint[];
    jobs: ServiceJob[];
    commandsEnabled: boolean;
    files: { places: FilePlace[]; maxWrite: number; maxRead: number };
    consoleLock: {
        twoFactorEnabled: boolean;
        authenticator: boolean;
        passkey: boolean;
        unlockedUntil: string | null;
        minutes: number;
    };
    app: ServiceApp | null;
    composeDomain: ServiceDomainInfo | null;
    deploy?: AppDeploy | null;
    deployHistory?: DeployRow[];
    siteTraffic: ExistingSitesTrafficProps | null;
    cloudflare?: CloudflareApp | null;
    sentry?: ServiceSentry | null;
    dockerHub?: DockerHubApp | null;
};

const TAB_KEYS = ['overview', 'deploys', 'settings', 'scaling', 'traffic', 'logs', 'console', 'files', 'database', 'details'] as const;
type TabKey = (typeof TAB_KEYS)[number];

type TabItem = { key: TabKey; label: string; icon: FilledIconName };

type DomainCheck = {
    status: 'ready' | 'missing' | 'proxied' | 'elsewhere';
    record: { type: string; name: string; value: string } | null;
    cloudflare?: CloudflareCheck | null;
    wildcard?: Omit<DomainCheck, 'wildcard'>;
};

type Pending = {
    id: string;
    action: string;
    toast: string | number;
};

const DOMAIN = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

function bareDomain(value: string): string {
    return value
        .trim()
        .toLowerCase()
        .replace(/^[a-z]+:\/\//, '')
        .replace(/[/?#].*$/, '')
        .replace(/:\d+$/, '');
}

const chipClass =
    'flex h-[26px] max-w-64 min-w-0 items-center gap-1.5 rounded-full border-[0.5px] border-[#dcdcdc] bg-[#f4f4f4] px-2.5 text-[12px]/4 font-medium tracking-[-0.005em] whitespace-nowrap text-fg-secondary dark:border-[#303030] dark:bg-[#202020]';

export default function ServiceShow(props: Props) {
    const {
        workspace,
        machine,
        service,
        brand,
        stack,
        linked,
        usage,
        logs,
        messages,
        stats,
        removable,
        inspect,
        database,
        clone,
        links,
        range,
        history,
        jobs,
        commandsEnabled,
        files,
        consoleLock,
        app,
        composeDomain,
        deploy,
        deployHistory,
        siteTraffic,
        cloudflare,
        sentry,
        dockerHub,
    } = props;

    // The app's deploy setup, replaced straight away by what a save answers.
    const [deployState, setDeployState] = useState<AppDeploy | null>(deploy ?? null);
    const composeHosts = composeDomain?.domains.join(',');
    useWatch(composeHosts, () => router.reload({ only: ['cloudflare'] }));
    const domainCloudflare = app || cloudflare?.domains.map((entry) => entry.hostname).join(',') === composeHosts ? cloudflare : null;
    useWatch(deploy, (next) => setDeployState(next ?? null));
    const missing = service.missing === true;

    const page = usePage<{ workspaceAccess: WorkspaceAccess | null }>();
    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;
    const [adoptedNow, setAdoptedNow] = useState(false);
    const managed = service.managed || adoptedNow;
    const online = machine.connection === 'online' || machine.connection === 'degraded';
    const hasPlan = workspace.billing.plan !== null || workspace.billing.selfHosted === true;
    const canControl = canManage && commandsEnabled && online && managed;
    const machineId = machine.id!;
    const machineArgs = { workspace: workspace.slug, machine: machineId };
    const routeKey = service.app ? `app:${service.app}` : service.key;
    const serviceArgs = { ...machineArgs, service: routeKey };
    const appArgs = { ...machineArgs, service: app?.service ?? '' };
    const machineUrl = onWorkspace(machinesRoutes.show(machineArgs)).url;
    const servicesUrl = onWorkspace(servicesRoutes.index(workspace.slug)).url;
    const serviceUrl = onWorkspace(machineServices.show(serviceArgs)).url;
    const serviceIconUrl = onWorkspace(updateIcon(serviceArgs)).url;
    const actionUrl = onWorkspace(machineServices.action(serviceArgs)).url;

    /** The Scaling tab of the app a copy belongs to, on its own machine. */
    function copyOfUrl(copyOf: { app: string; machineId: number }): string {
        return `${onWorkspace(machineServices.show({ workspace: workspace.slug, machine: copyOf.machineId, service: `app:${copyOf.app}` })).url}/scaling`;
    }

    function jobUrl(job: string): string {
        return onWorkspace(machinesRoutes.show(machineArgs, { query: { job } })).url;
    }

    const displayName = service.label ?? service.app ?? service.found ?? service.name;

    const logo = brand?.slug ? brand.slug : `${service.name} ${service.details?.image ?? ''}`;

    const chips = (() => {
        const list: {
            key: string;
            label: string;
            logo?: string;
            icon?: FilledIconName;
            href?: string;
        }[] = [];
        if (stack) {
            list.push(
                stack.kind === 'compose'
                    ? {
                          key: 'stack',
                          label: trans(':name stack', { name: stack.name }),
                          logo: 'docker',
                      }
                    : {
                          key: 'stack',
                          label: trans(':name project', {
                              name: stack.name,
                          }),
                          icon: 'projects-fill',
                          href: stack.url ?? undefined,
                      },
            );
        }
        list.push({
            key: 'machine',
            label: [machine.name, machine.provider === 'Other' ? null : machine.provider].filter(Boolean).join(' · '),
            logo: machine.provider,
            href: machineUrl,
        });
        if (service.details?.image) {
            list.push({ key: 'image', label: service.details.image });
        }

        return list;
    })();

    const [renaming, setRenaming] = useState(false);
    const [newLabel, setNewLabel] = useState('');
    const [renameBusy, setRenameBusy] = useState(false);
    const [renameError, setRenameError] = useState<string | null>(null);

    function openRename(): void {
        setNewLabel(service.label ?? '');
        setRenameError(null);
        setRenaming(true);
    }

    function saveLabel(label: string | null): void {
        setRenameBusy(true);
        router.put(
            onWorkspace(machineServices.rename(serviceArgs)).url,
            { label },
            {
                preserveScroll: true,
                onSuccess: () => {
                    setRenaming(false);
                    toast.success(label ? trans('Renamed to :label.', { label: String(label) }) : trans('Back to its original name.'));
                },
                onError: (errors) => setRenameError(errors.label ?? trans('Couldn’t rename it.')),
                onFinish: () => setRenameBusy(false),
            },
        );
    }

    const [tab, setTab] = usePathTab<TabKey>(serviceUrl, TAB_KEYS, service.missing ? 'deploys' : 'overview');

    const appTabs: TabItem[] = deployState
        ? [
              { key: 'deploys', label: trans('Deploys'), icon: 'history' },
              {
                  key: 'settings',
                  label: trans('Settings'),
                  icon: 'settings-fill',
              },
              ...(deployState.canScale && !deployState.copyOf
                  ? [
                        {
                            key: 'scaling' as const,
                            label: trans('Scaling'),
                            icon: 'layers-fill' as const,
                        },
                    ]
                  : []),
          ]
        : [];

    const tabs = (
        missing
            ? appTabs
            : [
                  {
                      key: 'overview',
                      label: trans('Overview'),
                      icon: 'monitors-fill',
                  } as TabItem,
                  ...appTabs,
                  ...(app || siteTraffic
                      ? [
                            {
                                key: 'traffic' as const,
                                label: trans('Traffic'),
                                icon: 'globe-fill' as const,
                            },
                        ]
                      : []),
                  { key: 'logs', label: trans('Logs'), icon: 'file-fill' } as TabItem,
                  { key: 'files', label: trans('Files'), icon: 'folder-fill' } as TabItem,
                  ...(database
                      ? [
                            {
                                key: 'database' as const,
                                label: trans('Database'),
                                icon: 'database-fill' as const,
                            },
                        ]
                      : []),
                  { key: 'details', label: trans('Details'), icon: 'info-fill' } as TabItem,
              ]
    ).map((item) => ({ ...item, current: tab === item.key }));

    const tabKeys = tabs.map((item) => item.key).join(' ');

    const activeJob = jobs.some((job) => ['queued', 'running'].includes(job.state));
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    // What a start, stop or restart should lead to, until the next scan
    // shows it or a minute passes.
    const [expected, setExpected] = useState<{ status: string } | null>(null);
    const awaitingScan = !!expected && service.status !== expected.status;
    useEffect(() => {
        if (!expected) return;
        const until = setTimeout(() => setExpected(null), 60_000);

        return () => clearTimeout(until);
    }, [expected]);

    const running = awaitingScan && expected ? expected.status === 'running' : service.status === 'running';

    useWatch(service.status, (now) => {
        if (expected && now === expected.status) {
            setExpected(null);
        }
    });

    // What the timers and late answers read.
    const latest = useRef({ activeJob, awaitingScan, hasDeploy: !!deployState });
    useEffect(() => {
        latest.current = { activeJob, awaitingScan, hasDeploy: !!deployState };
    });

    // Reloads still in flight at unmount call poll from onFinish; this stops them re-arming.
    const alive = useRef(true);

    function poll(): void {
        clearTimeout(timer.current);
        if (!alive.current) return;
        const now = latest.current;
        timer.current = setTimeout(
            () =>
                router.reload({
                    only: ['service', 'stats', 'history', 'jobs', 'machine', 'app', 'composeDomain', 'usage', ...(latest.current.hasDeploy ? ['deploy'] : [])],
                    onFinish: poll,
                }),
            now.activeJob || now.awaitingScan ? 1500 : 5000,
        );
    }

    // A job or a scan to wait for polls faster from now on, not from the next round.
    useWatch(activeJob || awaitingScan, (fast) => {
        if (fast) poll();
    });

    const [busy, setBusy] = useState<string | null>(null);

    async function act(action: string, extra: Record<string, unknown> = {}): Promise<{ ok: boolean; body: Record<string, unknown> }> {
        setBusy(action);

        try {
            const response = await fetch(actionUrl, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify({ action, ...extra }),
            });
            const body = await response.json().catch(() => ({}));

            if (!response.ok && response.status !== 422) {
                toast.error(describe(response.status, body));
            }

            if (response.ok) {
                router.reload({ only: ['jobs'], onFinish: poll });
            }

            return { ok: response.ok, body };
        } catch (cause) {
            toast.error(errorMessage(cause));

            return { ok: false, body: {} };
        } finally {
            setBusy(null);
        }
    }

    const lifecycleLabels: Record<string, string> = {
        start: trans('Starting'),
        stop: trans('Stopping'),
        restart: trans('Restarting'),
        reload: trans('Reloading'),
        rollback: trans('Rolling back'),
    };

    const doneLabels: Record<string, string> = {
        start: trans('Started'),
        stop: trans('Stopped'),
        restart: trans('Restarted'),
        reload: trans('Reloaded'),
        adopt: trans('Adopted'),
        repair: trans('Repaired'),
        rollback: trans('Rolled back'),
        clone: trans('Cloned'),
    };

    const [pending, setPendingState] = useState<Pending | null>(null);
    const pendingNow = useRef<Pending | null>(null);
    function setPending(next: Pending | null): void {
        pendingNow.current = next;
        setPendingState(next);
    }
    const pendingJob = pending ? (jobs.find((job) => job.id === pending.id) ?? null) : null;
    const working = busy ?? pending?.action ?? null;

    const status = (() => {
        if (pending && pending.action !== 'adopt') {
            return {
                status: 'deploying' as const,
                label: `${lifecycleLabels[pending.action] ?? trans('Working')}…`,
            };
        }
        if (missing) {
            if (deployState?.deploying) {
                return { status: 'deploying' as const, label: trans('Deploying') };
            }

            return deployState?.lastFailure ? { status: 'down' as const, label: trans('Deploy failed') } : { status: 'stopped' as const, label: trans('Not deployed yet') };
        }

        return statusOf(awaitingScan && expected ? expected.status : service.status);
    })();

    async function track(action: string, verb: string): Promise<void> {
        const { ok, body } = await act(action);
        if (!ok) return;

        const toastId = toast.loading(trans(':verb :name…', { verb, name: displayName }));
        if (typeof body.jobId === 'string') {
            setPending({ id: body.jobId, action, toast: toastId });
        } else {
            toast.success(
                trans(':verb :name.', {
                    verb: doneLabels[action],
                    name: displayName,
                }),
                { id: toastId },
            );
        }
    }

    const [cloning, setCloning] = useState(false);
    function cloneStarted(jobId: string, name: string): void {
        const toastId = toast.loading(trans('Cloning :name as :as…', { name: displayName, as: name }));
        setPending({ id: jobId, action: 'clone', toast: toastId });
        router.reload({ only: ['jobs'], onFinish: poll });
    }

    useWatch(pendingJob?.state, (state) => {
        const current = pendingNow.current;
        if (!current || !state || ['queued', 'running'].includes(state)) {
            return;
        }
        if (state === 'succeeded') {
            toast.success(
                trans(':verb :name.', {
                    verb: doneLabels[current.action],
                    name: displayName,
                }),
                { id: current.toast },
            );
            if (current.action === 'adopt') {
                setAdoptedNow(true);
            }
            const repairedKey = pendingJob?.result?.service;
            if (current.action === 'repair' && typeof repairedKey === 'string') {
                setPending(null);
                router.visit(
                    onWorkspace(
                        machineServices.show({
                            ...machineArgs,
                            service: repairedKey,
                        }),
                    ).url,
                );
                return;
            }
            if (['start', 'restart', 'stop'].includes(current.action)) {
                setExpected({
                    status: current.action === 'stop' ? 'stopped' : 'running',
                });
            }
        } else {
            toast.error(
                jobReason(
                    pendingJob?.error,
                    trans('Couldn’t :action :displayName.', {
                        action: String(current.action),
                        displayName: String(displayName),
                    }),
                ),
                { id: current.toast },
            );
        }
        setPending(null);
        poll();
    });

    useEffect(() => {
        const id = pending?.id;
        if (!id) return;
        const wait = setTimeout(() => {
            const current = pendingNow.current;
            if (current?.id === id) {
                toast.error(trans('No answer from the machine yet. It may still finish; check back in a minute.'), { id: current.toast });
                setPending(null);
            }
        }, 90_000);

        return () => clearTimeout(wait);
    }, [pending?.id]);

    function lifecycle(action: 'start' | 'stop' | 'restart' | 'reload'): void {
        void track(action, lifecycleLabels[action]);
    }

    function adopt(): void {
        void track('adopt', trans('Adopting'));
    }

    const liveVersion = app?.versions.find((version) => version.live) ?? null;
    const olderVersion = app?.versions.find((version) => !version.live) ?? null;

    const [rollingBack, setRollingBack] = useState<AppVersion | null>(null);
    const [rollbackOpen, setRollbackOpen] = useState(false);
    const [rollbackData, setRollbackData] = useState(false);
    const [rollbackConfirm, setRollbackConfirm] = useState('');
    const [rollbackBusy, setRollbackBusy] = useState(false);
    const [rollbackError, setRollbackError] = useState<string | null>(null);

    function askRollback(version: AppVersion): void {
        setRollingBack(version);
        setRollbackData(false);
        setRollbackConfirm('');
        setRollbackError(null);
        setRollbackOpen(true);
    }

    async function rollback(): Promise<void> {
        const version = rollingBack;
        if (!app || !version) return;
        setRollbackBusy(true);
        setRollbackError(null);

        try {
            const response = await fetch(onWorkspace(appsRoutes.rollback(appArgs)).url, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify({
                    commit: version.commit,
                    with_data: rollbackData,
                    confirm: rollbackConfirm,
                }),
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok) {
                setRollbackError(body.errors?.confirm?.[0] ?? body.error ?? trans('The rollback could not start.'));

                return;
            }

            setRollbackOpen(false);
            setPending({
                id: body.jobId,
                action: 'rollback',
                toast: toast.loading(
                    trans('Rolling :displayName back to :slice…', {
                        displayName: String(displayName),
                        slice: String(version.commit.slice(0, 7)),
                    }),
                ),
            });
            router.reload({ only: ['jobs'], onFinish: poll });
        } catch (cause) {
            setRollbackError(errorMessage(cause));
        } finally {
            setRollbackBusy(false);
        }
    }

    const [redeploying, setRedeploying] = useState(false);

    async function redeploy(): Promise<void> {
        const version = liveVersion;
        if (!version || redeploying) return;
        setRedeploying(true);
        try {
            const response = await fetch(
                onWorkspace(
                    retryJob({
                        ...machineArgs,
                        job: version.id,
                    }),
                ).url,
                {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        Accept: 'application/json',
                        'X-CSRF-TOKEN': csrf(),
                    },
                },
            );
            const body = await response.json().catch(() => ({}));
            if (!response.ok) {
                toast.error(describe(response.status, body));

                return;
            }
            toast.success(
                trans('Deploying :commit again…', {
                    commit: version.commit.slice(0, 7),
                }),
            );
            router.visit(jobUrl(body.jobId));
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setRedeploying(false);
        }
    }

    function toggleHidden(): void {
        const hidden = !service.hidden;
        router.put(
            onWorkspace(machineServices.hide(machineArgs)).url,
            { services: [service.key], hidden },
            {
                preserveScroll: true,
                onSuccess: () =>
                    toast.success(
                        hidden
                            ? trans(':displayName is hidden from the lists. It still runs as before.', { displayName: String(displayName) })
                            : trans(':displayName shows in the lists again.', {
                                  displayName: String(displayName),
                              }),
                    ),
            },
        );
    }

    function toggleLogs(): void {
        const muted = !service.logsMuted;
        router.put(
            onWorkspace(
                machineServices.logs({
                    ...machineArgs,
                    service: service.key,
                }),
            ).url,
            { muted },
            {
                preserveScroll: true,
                onSuccess: () =>
                    toast.success(
                        muted
                            ? trans('Logs from :displayName are no longer kept. It still runs as before.', { displayName: String(displayName) })
                            : trans('Logs from :displayName are kept again.', {
                                  displayName: String(displayName),
                              }),
                    ),
            },
        );
    }

    const needsRepair = service.details?.needs_repair === 'wings';
    const [repairing, setRepairing] = useState(false);

    function repair(): void {
        setRepairing(false);
        void track('repair', trans('Repairing'));
    }

    const [variablesOpen, setVariablesOpen] = useState(false);
    const [siteOpen, setSiteOpen] = useState(false);
    const [limitsOpen, setLimitsOpen] = useState(false);
    const [deploySettingsOpen, setDeploySettingsOpen] = useState(false);

    const siteApplying = (() => {
        const state = app?.site.job?.state;

        return state === 'queued' || state === 'running';
    })();
    useWatch(siteApplying, (now, before) => {
        if (before && !now) router.reload({ only: ['app'] });
    });
    useEffect(() => {
        if (!siteApplying) return;
        const sitePoll = setInterval(() => router.reload({ only: ['app'] }), 3000);

        return () => clearInterval(sitePoll);
    }, [siteApplying]);

    function variablesSaved(jobId: string | null): void {
        if (jobId && machine.id) {
            router.visit(jobUrl(jobId));
        }
    }

    const zip = useZipUpload();
    const zipInput = useRef<HTMLInputElement>(null);
    const [shipping, setShipping] = useState(false);

    async function shipVersion(file: File | undefined): Promise<void> {
        if (!app || !machine.id || shipping) return;
        const source = await zip.upload(machine.id, file);
        if (!source) return;

        setShipping(true);
        try {
            const json = await zip.post(
                onWorkspace(storeVersion(appArgs)).url,
                JSON.stringify({
                    source: source.repo
                        .split('/')
                        .pop()
                        ?.replace(/\.git$/, ''),
                }),
                'application/json',
            );
            toast.success(trans('Building the new version…'));
            router.visit(jobUrl(json.jobId));
        } catch (cause) {
            zip.setError(errorMessage(cause, trans('Couldn’t start the deploy.')));
        } finally {
            setShipping(false);
            if (zipInput.current) zipInput.current.value = '';
        }
    }

    useWatch(zip.error, (message) => {
        if (message) toast.error(message);
    });

    const deployLabel = zip.uploading
        ? zip.progress >= 1
            ? trans('Unpacking…')
            : trans('Uploading :round%', {
                  round: String(Math.round(zip.progress * 100)),
              })
        : shipping
          ? trans('Starting…')
          : trans('Deploy');

    const [moving, setMoving] = useState(false);
    const [newDomain, setNewDomain] = useState('');
    const [moveSettings, setMoveSettings] = useState(true);
    const [moveWildcard, setMoveWildcard] = useState(false);
    const [moveBusy, setMoveBusy] = useState(false);
    const [moveError, setMoveError] = useState<string | null>(null);
    const [moveDns, setMoveDns] = useState<DomainCheck | null>(null);
    const [moveOthers, setMoveOthers] = useState<string[]>([]);
    const [newOther, setNewOther] = useState('');
    const [otherError, setOtherError] = useState<string | null>(null);

    const servesWildcard = (() => {
        const domains = app?.domains ?? [];

        return domains.length > 0 && domains.includes(`*.${domains[0]}`);
    })();

    const movingAway = !!app?.domains.length && bareDomain(newDomain) !== app.domains[0];

    // Every domain the app answers on, beside the main one and its wildcard.
    const otherDomains = (app?.domains ?? []).slice(1).filter((d) => !d.startsWith('*.'));

    const domainsChanged = bareDomain(newDomain) !== (app?.domains[0] ?? '') || moveWildcard !== servesWildcard || moveOthers.join(' ') !== otherDomains.join(' ');

    /** Adds the typed domain; false when it isn't one. */
    function addOther(): boolean {
        const domain = bareDomain(newOther);
        setOtherError(null);
        if (!domain) return true;
        if (!DOMAIN.test(domain)) {
            setOtherError(trans('Enter a domain like www.example.com.'));
            return false;
        }
        if (domain !== bareDomain(newDomain) && !moveOthers.includes(domain)) {
            setMoveOthers([...moveOthers, domain]);
        }
        setNewOther('');

        return true;
    }

    function removeOther(domain: string): void {
        setMoveOthers(moveOthers.filter((d) => d !== domain));
    }

    function openMove(): void {
        setNewDomain(app?.domains[0] ?? '');
        setMoveOthers([...otherDomains]);
        setNewOther('');
        setOtherError(null);
        setMoveError(null);
        setMoveDns(null);
        setMoveSettings(true);
        setMoveWildcard(servesWildcard);
        setMoving(true);
    }

    const newDomainNow = useRef(newDomain);
    useEffect(() => {
        newDomainNow.current = newDomain;
    });

    useWatch(`${newDomain}|${moveWildcard}`, () => {
        setMoveDns(null);
        const domain = bareDomain(newDomain);
        if (!DOMAIN.test(domain)) return;
        const wildcard = moveWildcard;

        const moveDnsTimer = setTimeout(async () => {
            try {
                const check = (await zip.post(onWorkspace(machinesRoutes.domainCheck(machineArgs)).url, JSON.stringify({ domain, wildcard }), 'application/json')) as DomainCheck;
                if (bareDomain(newDomainNow.current) === domain) setMoveDns(check);
            } catch {
                setMoveDns(null);
            }
        }, 500);

        return () => clearTimeout(moveDnsTimer);
    });

    async function moveDomain(): Promise<void> {
        if (!app || moveBusy) return;
        // A domain typed but not added yet is meant to be in the list.
        let others = moveOthers;
        if (newOther.trim()) {
            const domain = bareDomain(newOther);
            if (!addOther()) return;
            if (domain && domain !== bareDomain(newDomain) && !others.includes(domain)) {
                others = [...others, domain];
            }
        }
        setMoveBusy(true);
        setMoveError(null);

        try {
            const json = await zip.post(
                onWorkspace(appsRoutes.domain(appArgs)).url,
                JSON.stringify({
                    domain: newDomain,
                    wildcard: moveWildcard,
                    others,
                    move_settings: moveSettings && movingAway,
                }),
                'application/json',
            );
            setMoving(false);
            toast.success(
                movingAway
                    ? trans('Moving to :bareDomain…', {
                          bareDomain: String(bareDomain(newDomain)),
                      })
                    : trans('Updating domains…'),
            );
            router.visit(jobUrl(json.jobId));
        } catch (cause) {
            setMoveError(errorMessage(cause, trans('Couldn’t change the domain.')));
        } finally {
            setMoveBusy(false);
        }
    }

    const historyUrl = onWorkspace(
        logsRoutes.index(workspace.slug, {
            query: {
                machine: String(machine.id),
                service: service.name,
            },
        }),
    ).url;
    const fixesUrl = onWorkspace(
        fixesRoutes.index(workspace.slug, {
            query: {
                machine: machine.id,
                service: service.key,
            },
        }),
    ).url;

    const logsJob = jobs.find((job) => job.kind === 'service_logs') ?? null;

    function fetchLogs(lines: number): void {
        if (canControl) {
            void act('logs', { lines });
        }
    }

    const inspectJob = jobs.find((job) => job.kind === 'service_inspect') ?? null;
    const canInspect = inspect?.available === true && canManage && commandsEnabled && online;

    function loadInspect(): void {
        if (canInspect) {
            void act('inspect');
        }
    }

    const [consoleSheet, setConsoleSheet] = useState(false);

    // A tab this service doesn't have (an app with no container yet, say)
    // falls back to the first one it does. The console opens as a sheet over
    // the overview, and the details tab reads the container's config.
    const settledTab = useRef<TabKey | null>(null);
    const settle = useEffectEvent(() => {
        if (tab === 'console') {
            setTab('overview');
            setConsoleSheet(true);

            return;
        }
        if (tabs.length && !tabs.some((item) => item.key === tab)) {
            setTab(tabs[0].key);

            return;
        }
        if (tab === 'details' && settledTab.current !== 'details' && !inspectJob) loadInspect();
        settledTab.current = tab;
    });
    useEffect(() => {
        const timeout = setTimeout(settle, 0);

        return () => clearTimeout(timeout);
    }, [tab, tabKeys]);

    function setRange(next: string): void {
        router.get(
            window.location.pathname,
            { range: next },
            {
                only: ['history', 'range'],
                preserveState: true,
                preserveScroll: true,
                replace: true,
            },
        );
    }

    const memLimit = (() => {
        const applied = app?.limits?.applied?.memoryMb;
        if (applied) return applied * 1024 * 1024;
        const reported = stats?.memLimit ?? null;
        const total = machine.facts?.memory_bytes ?? null;

        return reported && reported < 2 ** 50 && (!total || reported < total) ? reported : null;
    })();

    const [removing, setRemoving] = useState(false);
    const [removeConfirm, setRemoveConfirm] = useState('');
    const [removeData, setRemoveDataValue] = useState(false);
    const [removeDataSure, setRemoveDataSure] = useState(false);
    const removeAdopted = service.origin !== 'created';
    // An app that never ran is only removed from the panel, so its machine needn't be online.
    const canRemove = canManage && (missing || (commandsEnabled && online));
    const [removeError, setRemoveError] = useState<string | null>(null);
    const [removeBusy, setRemoveBusy] = useState(false);

    function openRemove(): void {
        setRemoveConfirm('');
        setRemoveDataValue(false);
        setRemoveDataSure(false);
        setRemoveError(null);
        setRemoving(true);
    }

    function setRemoveData(on: boolean): void {
        setRemoveDataValue(on);
        if (!on) setRemoveDataSure(false);
    }

    async function remove(): Promise<void> {
        setRemoveBusy(true);
        setRemoveError(null);

        const { ok, body } = await act('remove', {
            confirm: removeConfirm,
            delete_data: removeData,
            delete_adopted_volumes: removeAdopted && removeDataSure,
        });

        setRemoveBusy(false);

        if (ok) {
            setRemoving(false);
            toast.success(
                trans('Removing :displayName…', {
                    displayName: String(displayName),
                }),
            );
            router.visit(machineUrl);
        } else {
            setRemoveError(reasonIn(body) ?? trans('Couldn’t remove it.'));
        }
    }

    /* Deploying the app again, following it, and fixing what failed. */
    const deployMenu = useRef<AppDeployMenuHandle>(null);
    const [startedJob, setStartedJob] = useState<string | null>(null);
    const [logJob, setLogJob] = useState<{ id: string; title?: string } | null>(null);
    const [logOpen, setLogOpen] = useState(false);
    const [settingsFocus, setSettingsFocus] = useState<{ key: SettingsKey | null; at: number } | null>(null);
    const focusCount = useRef(0);

    function openLog(id: string, title?: string): void {
        setLogJob({ id, title });
        setLogOpen(true);
    }

    function openSettings(key: SettingsKey | null): void {
        setTab('settings');
        setSettingsFocus({ key, at: ++focusCount.current });
    }

    function deployed(jobId: string, next: AppDeploy | null): void {
        setStartedJob(jobId);
        if (next) setDeployState(next);
        router.reload({
            only: next ? ['deployHistory', 'jobs'] : ['deploy', 'deployHistory', 'jobs'],
        });
        toast(trans('Deploying :app…', { app: String(displayName) }));
    }

    function deployFinished(job: DeployJob): void {
        const sha = shortSha(job.commit);
        if (job.state === 'succeeded') {
            toast.success(
                job.kind === 'rollback'
                    ? trans(':app is rolled back.', {
                          app: String(displayName),
                      })
                    : sha
                      ? trans(':app is live with :sha.', {
                            app: String(displayName),
                            sha,
                        })
                      : trans(':app is live.', { app: String(displayName) }),
            );
        } else if (isFailed(job.state) || job.state === 'stale') {
            toast.error(
                trans('The deploy of :app didn’t work. Why is at the top of the page.', {
                    app: String(displayName),
                }),
            );
        }
        router.reload();
    }

    useWatch(deployState?.deploying?.id, (id, before) => {
        if (id && id !== before) router.reload({ only: ['deployHistory'] });
    });

    function dropVersion(file: File | undefined): void {
        if (deployMenu.current) void deployMenu.current.upload(file);
        else void shipVersion(file);
    }

    function editVariables(): void {
        if (deployState) setTab('settings');
        else setVariablesOpen(true);
    }

    const startPolling = useEffectEvent(() => poll());
    useEffect(() => {
        alive.current = true;
        startPolling();

        return () => {
            alive.current = false;
            clearTimeout(timer.current);
        };
    }, []);

    const actions = (
        <>
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <DashButton icon={Ellipsis} aria-label={trans('More actions')} title={trans('More actions')} />
                </DropdownMenuTrigger>
                <DropdownMenuContent className="ds-modal min-w-52 font-ui" align="end">
                    {needsRepair && managed && canManage ? (
                        <DropdownMenuItem disabled={!canControl || working !== null} onSelect={() => setRepairing(true)}>
                            <FilledIcon name="settings-fill" />
                            {trans('Repair')}
                        </DropdownMenuItem>
                    ) : null}
                    {canManage && clone ? (
                        <DropdownMenuItem disabled={clone.unavailable !== null || working !== null} title={clone.unavailable ?? undefined} onSelect={() => setCloning(true)}>
                            <FilledIcon name="copy" />
                            {trans('Clone')}
                        </DropdownMenuItem>
                    ) : null}
                    {canManage && app && olderVersion ? (
                        <DropdownMenuItem disabled={!online || working !== null || !hasPlan} onSelect={() => askRollback(olderVersion)}>
                            <FilledIcon name="history" />
                            {trans('Roll back')}
                        </DropdownMenuItem>
                    ) : null}
                    {canManage ? (
                        <DropdownMenuItem onSelect={openRename}>
                            <FilledIcon name="sliders" />
                            {trans('Edit name and icon')}
                        </DropdownMenuItem>
                    ) : null}
                    {canManage ? (
                        <DropdownMenuItem onSelect={toggleHidden}>
                            <FilledIcon name="layers-fill" />
                            {service.hidden ? trans('Show in lists again') : trans('Hide from lists')}
                        </DropdownMenuItem>
                    ) : null}
                    {managed && canManage && !missing ? (
                        <>
                            <DropdownMenuSeparator />
                            {running ? (
                                <DropdownMenuItem disabled={!canControl || working !== null} onSelect={() => lifecycle('stop')}>
                                    <FilledIcon name="activity" />
                                    {trans('Stop')}
                                </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem disabled={!canControl || working !== null} onSelect={() => lifecycle('reload')}>
                                <FilledIcon name="update-fill" />
                                {trans('Reload config')}
                            </DropdownMenuItem>
                            {service.container ? (
                                <DropdownMenuItem onSelect={() => setConsoleSheet(true)}>
                                    <FilledIcon name="terminal-fill" />
                                    {trans('Console')}
                                </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem asChild>
                                <Link href={fixesUrl}>
                                    <FilledIcon name="sparkle-fill" />
                                    {trans('Look into it')}
                                </Link>
                            </DropdownMenuItem>
                        </>
                    ) : null}
                    {canManage && app ? (
                        <>
                            <DropdownMenuSeparator />
                            {app.domains.length ? (
                                <DropdownMenuItem disabled={!online || !app.site.supported || siteApplying} onSelect={() => setSiteOpen(true)}>
                                    <FilledIcon name="globe-fill" />
                                    {trans('Site settings')}
                                </DropdownMenuItem>
                            ) : null}
                            <DropdownMenuItem onSelect={() => setDeploySettingsOpen(true)}>
                                <FilledIcon name="branch-fill" />
                                {trans('Deploy settings')}
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={!online || app.limits.unavailable !== null} onSelect={() => setLimitsOpen(true)}>
                                <FilledIcon name="sliders" />
                                {trans('CPU and memory limits')}
                            </DropdownMenuItem>
                        </>
                    ) : null}
                    {canManage ? (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={toggleLogs}>
                                <FilledIcon name="file-fill" />
                                {service.logsMuted ? trans('Keep its logs again') : trans('Stop keeping its logs')}
                            </DropdownMenuItem>
                        </>
                    ) : null}
                    {removable && canManage ? (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem className="text-status-down focus:bg-status-down/10 focus:text-status-down" disabled={!canRemove} onSelect={openRemove}>
                                <FilledIcon name="archive" />
                                {trans('Remove service')}
                            </DropdownMenuItem>
                        </>
                    ) : null}
                </DropdownMenuContent>
            </DropdownMenu>

            {canManage ? (
                <>
                    {!missing ? (
                        !managed ? (
                            <DashButton
                                variant="primary"
                                label={working === 'adopt' ? trans('Adopting…') : trans('Adopt service')}
                                disabled={!commandsEnabled || !online || working !== null}
                                onClick={adopt}
                            />
                        ) : running ? (
                            <DashButton label={trans('Restart')} loading={working === 'restart'} disabled={!canControl || working !== null} onClick={() => lifecycle('restart')} />
                        ) : (
                            <DashButton
                                variant={app || deployState ? 'secondary' : 'primary'}
                                label={trans('Start')}
                                loading={working === 'start'}
                                disabled={!canControl || working !== null}
                                onClick={() => lifecycle('start')}
                            />
                        )
                    ) : null}
                    {deployState && managed ? (
                        <AppDeployMenu
                            ref={deployMenu}
                            deploy={deployState}
                            workspaceSlug={workspace.slug}
                            machineId={machineId}
                            online={online}
                            hasPlan={hasPlan}
                            hasSettings={!!app}
                            onDeployed={deployed}
                            onSettings={() => setDeploySettingsOpen(true)}
                        />
                    ) : app && managed ? (
                        <>
                            <input ref={zipInput} type="file" accept=".zip,application/zip" className="hidden" onChange={(event) => void shipVersion(event.target.files?.[0])} />
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <DashButton variant="primary" icon={Plus} label={deployLabel} loading={zip.uploading || shipping || redeploying} disabled={!online || !hasPlan} />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-56 font-ui" align="end">
                                    {liveVersion ? (
                                        <DropdownMenuItem onSelect={() => void redeploy()}>
                                            <FilledIcon name="update-fill" />
                                            {trans('Deploy :commit again', {
                                                commit: liveVersion.commit.slice(0, 7),
                                            })}
                                        </DropdownMenuItem>
                                    ) : null}
                                    <DropdownMenuItem onSelect={() => zipInput.current?.click()}>
                                        <FilledIcon name="upload-fill" />
                                        {trans('Upload a new version (.zip)')}
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem onSelect={() => setDeploySettingsOpen(true)}>
                                        <FilledIcon name="branch-fill" />
                                        {trans('Deploy settings')}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </>
                    ) : null}
                </>
            ) : null}
        </>
    );

    function body() {
        if (tab === 'overview') {
            return (
                <div className="flex grow flex-col xl:flex-row">
                    <div className="flex min-w-0 flex-1 flex-col gap-3 px-6 py-4">
                        <ServiceUsage
                            stats={stats}
                            usage={usage}
                            traffic={!!app || !!siteTraffic}
                            memLimit={memLimit}
                            cpuLimit={app?.limits?.applied?.cpus ?? null}
                            machineMemory={machine.facts?.memory_bytes ?? null}
                        />
                        <ServiceDomain
                            app={app ?? composeDomain}
                            sites={siteTraffic?.sites}
                            serves={siteTraffic?.role === 'server'}
                            ports={service.ports}
                            workspaceSlug={workspace.slug}
                            machineId={machineId}
                            canManage={canManage}
                            online={online}
                            cloudflare={domainCloudflare}
                            onChange={openMove}
                            onSite={() => setSiteOpen(true)}
                            onCloudflare={() => router.reload({ only: ['cloudflare'] })}
                        />
                        <ServiceDeploys
                            app={app}
                            workspaceSlug={workspace.slug}
                            machineId={machineId}
                            canManage={canManage}
                            canRollBack={online && working === null && hasPlan}
                            messages={messages}
                            sentry={sentry}
                            onRollback={askRollback}
                            onSettings={() => setDeploySettingsOpen(true)}
                            onDrop={dropVersion}
                        />
                        {app && dockerHub !== null ? <ServiceImage image={dockerHub} workspaceSlug={workspace.slug} machineId={machineId} app={app.service} canManage={canManage} online={online} /> : null}
                        {app?.secrets && (app.secrets.newer.length > 0 || app.secrets.gone.length > 0) ? (
                            <ServiceSecrets
                                secrets={app.secrets}
                                canManage={canManage}
                                canRedeploy={online && working === null && hasPlan && !!liveVersion}
                                redeploying={redeploying}
                                onRedeploy={() => void redeploy()}
                            />
                        ) : null}
                        <ServiceVariables
                            variables={app?.variables ?? null}
                            linked={linked}
                            canManage={canManage}
                            online={online}
                            container={!!inspect}
                            onEdit={editVariables}
                            onConfig={() => setTab('details')}
                        />
                    </div>
                    <ServiceRail
                        service={{ ...service, managed }}
                        stats={stats}
                        stack={stack}
                        linked={linked}
                        limits={app?.limits ?? null}
                        memLimit={memLimit}
                        machineName={machine.name}
                        links={links}
                        canManage={canManage}
                        onLimits={() => setLimitsOpen(true)}
                    />
                </div>
            );
        }
        if (tab === 'deploys' && deployState) {
            return (
                <div className="flex flex-col gap-3 px-6 py-4">
                    <AppDeployHistory
                        rows={deployHistory}
                        messages={messages}
                        workspaceSlug={workspace.slug}
                        machineId={machineId}
                        service={deployState.service}
                        liveCommit={deployState.liveCommit}
                        source={deployState.source}
                        onLog={openLog}
                    />
                    <div className="grid items-start gap-3 lg:grid-cols-2">
                        <AppAutoDeploy deploy={deployState} workspaceSlug={workspace.slug} machineId={machineId} canManage={canManage} onChanged={() => router.reload({ only: ['deploy', 'app'] })} />
                    </div>
                </div>
            );
        }
        if (tab === 'settings' && deployState) {
            return (
                <div className="flex flex-col gap-3 px-6 py-4">
                    <AppBuildSettings
                        deploy={deployState}
                        workspaceSlug={workspace.slug}
                        machineId={machineId}
                        machineName={machine.name}
                        canManage={canManage}
                        online={online}
                        focus={settingsFocus}
                        onDeployed={deployed}
                    />
                    <AppEnvironment deploy={deployState} linked={linked} workspaceSlug={workspace.slug} machineId={machineId} canManage={canManage} online={online} onDeployed={deployed} />
                    <AppSchedules
                        deploy={deployState}
                        workspaceSlug={workspace.slug}
                        machineId={machineId}
                        canManage={canManage}
                        online={online}
                        running={!missing && running}
                        consoleLock={consoleLock}
                        onLog={openLog}
                        onSaved={() => router.reload({ only: ['deploy'] })}
                        onUnlocked={() => router.reload({ only: ['consoleLock'] })}
                    />
                </div>
            );
        }
        if (tab === 'scaling' && deployState?.canScale && !deployState.copyOf) {
            return (
                <div className="flex flex-col gap-3 px-6 py-4">
                    <AppScaling
                        key={deployState.service}
                        service={deployState.service}
                        workspaceSlug={workspace.slug}
                        machineId={machineId}
                        machineName={machine.name}
                        canManage={canManage}
                        online={online}
                        onLog={openLog}
                    />
                </div>
            );
        }
        if (tab === 'traffic') {
            return (
                <div className="px-6 py-4">
                    {app ? (
                        <SiteTraffic machineId={machine.id ?? 0} machineName={machine.name} app={app.service} state={app.traffic} canManage={canManage} />
                    ) : siteTraffic ? (
                        <ExistingSitesTraffic
                            machineId={machine.id ?? 0}
                            machineName={machine.name}
                            serviceUrl={serviceUrl}
                            serviceName={service.name}
                            traffic={siteTraffic}
                            canManage={canManage}
                        />
                    ) : null}
                </div>
            );
        }
        if (tab === 'logs') {
            return (
                <ServiceLogs
                    workspaceSlug={workspace.slug}
                    machineId={machineId}
                    serviceKey={routeKey}
                    summary={logs}
                    managed={managed}
                    canFetch={canControl}
                    machineJob={logsJob}
                    historyUrl={historyUrl}
                    planLabel={workspace.billing.planLabel}
                    onFetch={fetchLogs}
                />
            );
        }
        if (tab === 'files') {
            return (
                <div className="px-6 py-4">
                    <FileBrowser
                        machineId={machine.id ?? 0}
                        places={files.places}
                        maxWrite={files.maxWrite}
                        maxRead={files.maxRead}
                        consoleLock={consoleLock}
                        available={canManage && commandsEnabled && online}
                        emptyHint={
                            managed
                                ? trans('ServerOS didn’t find a folder for this service when it adopted it, so there’s nowhere it may look.')
                                : trans('ServerOS can open the files of services it deployed or adopted. Adopt this service to browse its files here.')
                        }
                    />
                </div>
            );
        }
        if (tab === 'database' && database) {
            return (
                <div className="px-6 py-4">
                    <DatabaseBrowser machineId={machine.id ?? 0} serviceKey={routeKey} engine={database.engine} consoleLock={consoleLock} available={canManage && commandsEnabled && online} />
                </div>
            );
        }

        return (
            <div className="flex flex-col gap-3 px-6 py-4">
                <ServiceDetails service={{ ...service, managed }} stats={stats} />
                {inspect ? (
                    <ContainerConfig
                        job={inspectJob}
                        canLoad={canInspect}
                        unavailable={inspect.available ? null : trans('This machine’s daemon is too old to show container config. Update it with “sudo serverosd update” on the server.')}
                        loading={busy === 'inspect'}
                        onLoad={loadInspect}
                    />
                ) : null}
                <ServiceCharts history={history} range={range} network={service.container} onRange={setRange} />
            </div>
        );
    }

    return (
        <>
            <Head title={displayName} />

            <DashHeader crumbs={[{ label: trans('Services'), href: servicesUrl }, { label: displayName }]} actions={actions} />

            <div className="flex min-h-full flex-col">
                <div className="flex flex-wrap items-center gap-3 px-6 pt-5 pb-4">
                    <BrandLogo name={logo} src={service.icon} size={22} />
                    <h1 className="min-w-0 truncate text-[20px]/7 font-medium tracking-[-0.02em] text-fg-primary">{displayName}</h1>
                    <StatusBadge status={status.status} label={status.label} />
                    <span className="grow" />
                    {chips.map((chip) => {
                        const inner = (
                            <>
                                {chip.logo ? <BrandLogo name={chip.logo} size={12} /> : chip.icon ? <FilledIcon name={chip.icon} size={12} className="text-fg-muted" /> : null}
                                <span className="truncate">{chip.label}</span>
                            </>
                        );

                        return chip.href ? (
                            <Link key={chip.key} href={chip.href} className={cn(chipClass, 'hover:text-fg-primary')}>
                                {inner}
                            </Link>
                        ) : (
                            <span key={chip.key} className={chipClass}>
                                {inner}
                            </span>
                        );
                    })}
                </div>

                <DashTabs>
                    {tabs.map((item) => (
                        <DashTab key={item.key} label={item.label} icon={item.icon} active={item.current} onClick={() => setTab(item.key)} />
                    ))}
                </DashTabs>

                {deployState && (deployState.deploying || deployState.lastFailure || startedJob) ? (
                    <div className="flex flex-col gap-3 px-6 pt-4 empty:hidden">
                        <AppDeployStatus
                            deploy={deployState}
                            started={startedJob}
                            workspaceSlug={workspace.slug}
                            machineId={machineId}
                            machineName={machine.name}
                            missing={missing}
                            canManage={canManage}
                            online={online}
                            onSettings={openSettings}
                            onLog={openLog}
                            onDeployed={deployed}
                            onFinished={deployFinished}
                        />
                    </div>
                ) : null}

                {deployState?.copyOf ? (
                    <div className="flex flex-col gap-3 px-6 pt-4">
                        <div className="dash-card flex flex-wrap items-center gap-4 px-[18px] py-3.5">
                            <p className="min-w-0 grow text-[13px]/5 text-fg-primary">
                                {trans('This is a copy of :app on :machine. That app scales it and keeps it in step.', {
                                    app: deployState.copyOf.app,
                                    machine: deployState.copyOf.machine,
                                })}
                            </p>
                            <DashButton
                                size="sm"
                                variant="secondary"
                                href={copyOfUrl(deployState.copyOf)}
                                label={trans('Open :app on :machine', { app: deployState.copyOf.app, machine: deployState.copyOf.machine })}
                            />
                        </div>
                    </div>
                ) : null}

                {!managed || needsRepair ? (
                    <div className="flex flex-col gap-3 px-6 pt-4">
                        {!managed ? (
                            <div className="dash-card flex flex-wrap items-center gap-4 border-edge-strong! px-[18px] py-3.5">
                                <div className="flex min-w-0 grow flex-col gap-0.5">
                                    <p className="text-[13px]/5 font-medium text-fg-primary">{trans('ServerOS found this service but doesn’t control it yet')}</p>
                                    <p className="text-[12px]/4 text-fg-muted">
                                        {trans('Adopt it to start, stop and restart it, read its logs and run commands. Adopting changes nothing about the service itself.')}
                                    </p>
                                </div>
                            </div>
                        ) : null}
                        {needsRepair ? (
                            <div className="dash-card flex flex-wrap items-center gap-4 border-edge-strong! px-[18px] py-3.5">
                                <div className="flex min-w-0 grow flex-col gap-0.5">
                                    <p className="text-[13px]/5 font-medium text-fg-primary">{trans('This container needs repairing before it can start')}</p>
                                    <p className="text-[12px]/4 text-fg-muted">
                                        {trans(
                                            'Pterodactyl set it up with files Wings creates each time it starts a server. Wings isn’t running any more, so Docker won’t start it. :value',
                                            {
                                                value: managed ? trans('ServerOS can recreate it without those files and keep its data.') : trans('Adopt it first, then ServerOS can repair it.'),
                                            },
                                        )}
                                    </p>
                                </div>
                                {canManage && managed ? (
                                    <DashButton
                                        size="sm"
                                        variant="primary"
                                        label={working === 'repair' ? trans('Repairing…') : trans('Repair')}
                                        disabled={!commandsEnabled || !online || working !== null}
                                        onClick={() => setRepairing(true)}
                                    />
                                ) : null}
                            </div>
                        ) : null}
                    </div>
                ) : null}

                {body()}
            </div>

            {deployState ? (
                <AppJobLog
                    open={logOpen}
                    onOpenChange={setLogOpen}
                    workspaceSlug={workspace.slug}
                    machineId={machineId}
                    service={deployState.service}
                    jobId={logJob?.id ?? null}
                    title={logJob?.title}
                    canManage={canManage}
                    onFinished={() => router.reload({ only: ['deploy', 'deployHistory'] })}
                />
            ) : null}
            {canManage && app ? <AppVariablesDialog open={variablesOpen} onOpenChange={setVariablesOpen} machineId={machineId} app={app.service} onSaved={variablesSaved} /> : null}
            {canManage && app && app.domains.length ? (
                <AppSiteDialog open={siteOpen} onOpenChange={setSiteOpen} machineId={machineId} app={app.service} site={app.site} onSaved={() => router.reload({ only: ['app'] })} />
            ) : null}
            {canManage && app ? <AppLimitsDialog open={limitsOpen} onOpenChange={setLimitsOpen} machineId={machineId} app={app.service} limits={app.limits} onSaved={variablesSaved} /> : null}
            {canManage && app ? <DeploySettingsDialog open={deploySettingsOpen} onOpenChange={setDeploySettingsOpen} app={app} workspaceSlug={workspace.slug} machineId={machineId} sentry={sentry} /> : null}
            {clone ? (
                <CloneServiceDialog
                    open={cloning}
                    onOpenChange={setCloning}
                    machineId={machineId}
                    serviceKey={service.key}
                    displayName={String(displayName)}
                    defaults={{ name: clone.name, port: clone.port }}
                    onStarted={cloneStarted}
                />
            ) : null}
            {service.container && canManage ? (
                <ServiceConsole
                    open={consoleSheet}
                    onOpenChange={setConsoleSheet}
                    workspaceSlug={workspace.slug}
                    actionUrl={actionUrl}
                    displayName={String(displayName)}
                    machineName={machine.name}
                    container={service.container}
                    hasPlan={hasPlan}
                    canRun={canControl}
                    jobs={jobs}
                    consoleLock={consoleLock}
                    onRan={() => router.reload({ only: ['jobs'], onFinish: poll })}
                />
            ) : null}

            {app ? (
                <Dialog open={moving} onOpenChange={setMoving}>
                    <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                        <DialogHeader>
                            <DialogTitle>{app.domains.length ? trans('Domains') : trans('Add a domain')}</DialogTitle>
                            <DialogDescription>
                                {trans('The new version starts beside the current one, and traffic moves once it’s healthy.')} {trans('Its image or code, settings, files and data stay as they are.')}
                                {movingAway
                                    ? ' ' +
                                      trans(':domains stops working after that.', {
                                          domains: app.domains[0],
                                      })
                                    : null}
                            </DialogDescription>
                        </DialogHeader>
                        <form
                            className="flex flex-col gap-4"
                            onSubmit={(event) => {
                                event.preventDefault();
                                void moveDomain();
                            }}
                        >
                            <div className="grid gap-2">
                                <label htmlFor="new-domain" className="text-[13px]/5">
                                    {trans('Domain')}
                                </label>
                                <Input
                                    id="new-domain"
                                    value={newDomain}
                                    onChange={(event) => setNewDomain(event.target.value)}
                                    placeholder={trans('app.example.com')}
                                    autoComplete="off"
                                    spellCheck={false}
                                    className="font-ui-mono"
                                />
                                {moveDns?.cloudflare ? (
                                    <CloudflareDnsNote
                                        cloudflare={moveDns.cloudflare}
                                        wildcardCloudflare={moveDns.wildcard?.cloudflare}
                                        workspaceSlug={workspace.slug}
                                        machineId={machineId}
                                        service={app.service}
                                        domain={bareDomain(newDomain)}
                                        wildcard={moveWildcard}
                                        onPointed={(check) => setMoveDns(check as DomainCheck)}
                                    />
                                ) : moveDns?.status === 'ready' ? (
                                    <p className="text-xs text-status-live">{trans('Points at this machine.')}</p>
                                ) : moveDns?.record ? (
                                    <p className="text-xs text-fg-muted">
                                        {moveDns.status === 'proxied' ? trans('It’s behind Cloudflare’s proxy. Set it to DNS only until HTTPS is issued, with') : trans('Add a DNS record:')}{' '}
                                        <span className="font-ui-mono text-fg-primary">
                                            {moveDns.record.type} {moveDns.record.name} → {moveDns.record.value}
                                        </span>
                                        {trans('. HTTPS starts once it points here.')}
                                    </p>
                                ) : null}
                            </div>
                            <label className="flex cursor-pointer items-start gap-2.5 text-[13px]/5 text-fg-secondary select-none">
                                <TickBox value={moveWildcard} onValueChange={setMoveWildcard} className="mt-0.5" />
                                <span className="flex flex-col gap-0.5">
                                    <span className="text-fg-primary">{trans('Allow wildcard subdomains')}</span>
                                    <span className="text-xs/4 text-fg-faint">
                                        {trans(
                                            'Every subdomain, like tenant.:domain, is served by this app and gets its own certificate the first time it’s visited. No DNS provider needed.',
                                            {
                                                domain: bareDomain(newDomain) || 'example.com',
                                            },
                                        )}
                                    </span>
                                    {moveWildcard && moveDns?.wildcard && !moveDns.wildcard.cloudflare && moveDns.wildcard.status !== 'ready' && moveDns.wildcard.record ? (
                                        <span className="text-xs/4 text-fg-muted">
                                            {trans('Subdomains need a record too:')}{' '}
                                            <span className="font-ui-mono text-fg-primary">
                                                {moveDns.wildcard.record.type} {moveDns.wildcard.record.name} → {moveDns.wildcard.record.value}
                                            </span>
                                        </span>
                                    ) : null}
                                </span>
                            </label>
                            <div className="grid gap-2">
                                <label htmlFor="new-other-domain" className="text-[13px]/5">
                                    {trans('Other domains')}
                                </label>
                                {moveOthers.length ? (
                                    <ul className="flex flex-col gap-1" aria-label={trans('Other domains')}>
                                        {moveOthers.map((other) => (
                                            <li key={other} className="flex items-center gap-2 rounded-md bg-surface-field py-1 pr-1 pl-2.5">
                                                <span className="min-w-0 flex-1 truncate font-ui-mono text-[13px]/5 text-fg-primary">{other}</span>
                                                <button
                                                    type="button"
                                                    className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-fg-primary"
                                                    aria-label={trans('Remove :domain', { domain: other })}
                                                    onClick={() => removeOther(other)}
                                                >
                                                    <X className="size-3.5" strokeWidth={2} />
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                ) : null}
                                <div className="flex gap-2">
                                    <Input
                                        id="new-other-domain"
                                        value={newOther}
                                        onChange={(event) => setNewOther(event.target.value)}
                                        placeholder={trans('www.example.com')}
                                        autoComplete="off"
                                        spellCheck={false}
                                        className="font-ui-mono"
                                        onKeyDown={(event) => {
                                            if (event.key === 'Enter') {
                                                event.preventDefault();
                                                addOther();
                                            }
                                        }}
                                    />
                                    <AppButton size="sm" className="shrink-0" disabled={!newOther.trim()} onClick={() => addOther()}>
                                        {trans('Add')}
                                    </AppButton>
                                </div>
                                <InputError message={otherError ?? undefined} />
                                <p className="text-xs text-fg-faint">{trans('The app answers on these too, each with its own certificate. Point each one’s DNS at this machine.')}</p>
                            </div>
                            {app.mentions.length && movingAway ? (
                                <label className="flex cursor-pointer items-start gap-2.5 text-[13px]/5 text-fg-secondary select-none">
                                    <TickBox value={moveSettings} onValueChange={setMoveSettings} className="mt-0.5" />
                                    <span>
                                        {trans('Also update')} <span className="font-ui-mono text-fg-primary">{app.mentions.join(', ')}</span> {trans('to the new domain.')}
                                    </span>
                                </label>
                            ) : null}
                            <InputError message={moveError ?? undefined} />
                            <div className="flex justify-end gap-2">
                                <AppButton size="sm" onClick={() => setMoving(false)}>
                                    {trans('Cancel')}
                                </AppButton>
                                <SubmitButton
                                    label={!app.domains.length ? trans('Add domain') : movingAway ? trans('Change domain') : trans('Save')}
                                    busyLabel={trans('Starting…')}
                                    processing={moveBusy}
                                    disabled={!newDomain.trim() || (!domainsChanged && !newOther.trim())}
                                />
                            </div>
                        </form>
                    </DialogContent>
                </Dialog>
            ) : null}

            <Dialog open={renaming} onOpenChange={setRenaming}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{trans('Edit service')}</DialogTitle>
                        <DialogDescription>
                            {trans('A name and icon to show in ServerOS, so it’s clear what this is. Nothing changes on the machine. It was found as')}{' '}
                            <span className="font-ui-mono text-fg-primary">{service.app ?? service.name}</span>.
                        </DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex min-w-0 flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            saveLabel(newLabel.trim() || null);
                        }}
                    >
                        <div className="grid gap-2">
                            <label htmlFor="service-label" className="text-[13px]/5">
                                {trans('Name')}
                            </label>
                            <Input id="service-label" value={newLabel} onChange={(event) => setNewLabel(event.target.value)} maxLength={60} autoComplete="off" placeholder={service.app ?? service.name} />
                            <InputError message={renameError ?? undefined} />
                        </div>
                        <ImageUploadField
                            field="icon"
                            maxSize="2 MB"
                            label={trans('Icon')}
                            imageUrl={service.icon ?? null}
                            fallback={displayName.charAt(0).toUpperCase()}
                            uploadUrl={serviceIconUrl}
                            removeUrl={serviceIconUrl}
                        />
                        <div className="flex items-center justify-between gap-2">
                            {service.label ? (
                                <AppButton size="sm" variant="quiet" disabled={renameBusy} onClick={() => saveLabel(null)}>
                                    {trans('Use original name')}
                                </AppButton>
                            ) : (
                                <span />
                            )}
                            <div className="flex gap-2">
                                <AppButton size="sm" onClick={() => setRenaming(false)}>
                                    {trans('Cancel')}
                                </AppButton>
                                <SubmitButton label={trans('Save')} busyLabel={trans('Saving…')} processing={renameBusy} />
                            </div>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={rollbackOpen} onOpenChange={setRollbackOpen}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>
                            {trans('Roll :service back to :value?', {
                                service: String(app?.service ?? ''),
                                value: String(rollingBack?.commit.slice(0, 7) ?? ''),
                            })}
                        </DialogTitle>
                        <DialogDescription suppressHydrationWarning>
                            {trans('The version from :value starts again and takes over its address. The newer one stops, and you can roll forward to it later.', {
                                value: rollingBack?.deployedAt ? new Date(rollingBack.deployedAt).toLocaleString() : 'before',
                            })}
                        </DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void rollback();
                        }}
                    >
                        <div className="ds-segments self-start" role="group" aria-label={trans('What to roll back')}>
                            <button type="button" className="cursor-pointer" aria-pressed={!rollbackData} onClick={() => setRollbackData(false)}>
                                {trans('Code only')}
                            </button>
                            <button
                                type="button"
                                className="cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                                aria-pressed={rollbackData}
                                disabled={!rollingBack?.data}
                                onClick={() => setRollbackData(true)}
                            >
                                {trans('Code and data')}
                            </button>
                        </div>
                        <p className="text-[13px]/5 text-fg-secondary">
                            {rollbackData && rollingBack?.dataAt
                                ? trans(
                                      'Its data goes back to the snapshot from :value, just before the next deploy. Anything written since is replaced. A snapshot is taken first, so you can undo it from Backups.',
                                      {
                                          value: new Date(rollingBack.dataAt).toLocaleString(),
                                      },
                                  )
                                : rollingBack?.data
                                  ? trans('Its data stays as it is now. Choose Code and data if the newer version changed it, with a migration say.')
                                  : trans('There’s no snapshot of its data from then, so only the code goes back. Restore a backup for the data.')}
                        </p>
                        <div className="grid gap-2">
                            <label htmlFor="rollback-confirm" className="text-[13px]/5">
                                {trans('Type')} <span className="font-ui-mono text-fg-primary">{app?.service}</span> {trans('to confirm.')}
                            </label>
                            <Input
                                id="rollback-confirm"
                                value={rollbackConfirm}
                                onChange={(event) => setRollbackConfirm(event.target.value)}
                                autoComplete="off"
                                spellCheck={false}
                                className="font-ui-mono"
                            />
                        </div>
                        <InputError message={rollbackError ?? undefined} />
                        <div className="flex justify-end gap-2">
                            <AppButton size="sm" onClick={() => setRollbackOpen(false)}>
                                {trans('Cancel')}
                            </AppButton>
                            <DangerButton label={trans('Roll back')} busyLabel={trans('Starting…')} processing={rollbackBusy} disabled={!rollbackBusy && rollbackConfirm !== app?.service} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={repairing} onOpenChange={setRepairing}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{trans('Repair :name?', { name: service.name })}</DialogTitle>
                        <DialogDescription>
                            {trans(
                                'ServerOS recreates the container with the same name, image, settings, ports and data, without the Wings files, and starts it. It will also come back after a reboot. If it won’t start, the old one is put back.',
                            )}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex justify-end gap-2">
                        <AppButton size="sm" onClick={() => setRepairing(false)}>
                            {trans('Cancel')}
                        </AppButton>
                        <AppButton variant="primary" size="sm" onClick={repair}>
                            {trans('Repair')}
                        </AppButton>
                    </div>
                </DialogContent>
            </Dialog>

            <Dialog open={removing} onOpenChange={setRemoving}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{trans('Remove :name?', { name: service.name })}</DialogTitle>
                        {missing ? (
                            <DialogDescription>
                                {trans('It never ran on the machine, so this removes it from ServerOS: its settings and this page go.')}
                            </DialogDescription>
                        ) : !service.container ? (
                            <DialogDescription>
                                {trans(
                                    'It stops, won’t start again at boot, and its unit file is deleted if it was made on this machine. A service installed by a package keeps its files: uninstall the package to remove it completely. Files and data it uses are never touched.',
                                )}
                            </DialogDescription>
                        ) : removeAdopted ? (
                            <DialogDescription>
                                {trans(
                                    'You adopted this one, so only its container stops and is deleted. :value Its volumes are kept unless you choose otherwise, and folders it uses on the machine are never touched.',
                                    {
                                        value: service.details?.compose_project
                                            ? trans('Nothing else in the :compose_project project is touched.', {
                                                  compose_project: String(service.details.compose_project),
                                              })
                                            : '',
                                    },
                                )}
                            </DialogDescription>
                        ) : (
                            <DialogDescription>
                                {trans('Its containers stop and are deleted. :value Data in volumes is kept unless you choose otherwise.', {
                                    value: service.details?.compose_project
                                        ? trans('Everything in the :compose_project project goes with it.', {
                                              compose_project: String(service.details.compose_project),
                                          })
                                        : '',
                                })}
                            </DialogDescription>
                        )}
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            void remove();
                        }}
                    >
                        <div className="grid gap-2">
                            <label htmlFor="remove-confirm" className="text-[13px]/5">
                                {trans('Type')} <span className="font-ui-mono text-fg-primary">{service.name}</span> {trans('to confirm.')}
                            </label>
                            <Input
                                id="remove-confirm"
                                value={removeConfirm}
                                onChange={(event) => setRemoveConfirm(event.target.value)}
                                autoComplete="off"
                                spellCheck={false}
                                className="font-ui-mono"
                            />
                        </div>
                        {!managed ? <p className="text-[13px]/5 text-fg-muted">{trans('ServerOS doesn’t control it yet, so it adopts it first, then removes it.')}</p> : null}
                        {service.container ? (
                            <label className="flex cursor-pointer items-start gap-2.5 text-[13px]/5 text-fg-secondary select-none">
                                <TickBox value={removeData} onValueChange={setRemoveData} className="mt-0.5" />
                                <span>{trans('Also delete its data (volumes). This can’t be undone.')}</span>
                            </label>
                        ) : null}
                        {removeAdopted && removeData ? (
                            <label className="flex cursor-pointer items-start gap-2.5 text-[13px]/5 text-fg-secondary select-none">
                                <TickBox value={removeDataSure} onValueChange={setRemoveDataSure} className="mt-0.5" />
                                <span>{trans('ServerOS didn’t create this service. Delete its Docker volumes anyway.')}</span>
                            </label>
                        ) : null}
                        <InputError message={removeError ?? undefined} />
                        <div className="flex justify-end gap-2">
                            <AppButton size="sm" onClick={() => setRemoving(false)}>
                                {trans('Cancel')}
                            </AppButton>
                            <DangerButton
                                label={trans('Remove service')}
                                busyLabel={trans('Removing…')}
                                processing={removeBusy}
                                disabled={!removeBusy && (removeConfirm !== service.name || (removeAdopted && removeData && !removeDataSure))}
                                error={removeError}
                            />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
