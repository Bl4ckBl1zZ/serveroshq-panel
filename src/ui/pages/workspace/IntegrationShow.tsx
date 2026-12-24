/** resources/js/pages/workspace/IntegrationShow.vue */
import SideRail from '@/ui/components/workspace/SideRail';
import { Plus } from 'lucide-react';
import { useEffect, useEffectEvent, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import AiAccount from '@/ui/components/integrations/AiAccount';
import { isAiAccount } from '@/ui/components/integrations/ai';
import BackupBuckets from '@/ui/components/integrations/BackupBuckets';
import ChatAccount from '@/ui/components/integrations/ChatAccount';
import type { ChatAccountProps } from '@/ui/components/integrations/chat';
import type { CloudflareAccount } from '@/ui/components/integrations/cloudflare';
import CloudflareZones from '@/ui/components/integrations/CloudflareZones';
import CloudRegions from '@/ui/components/integrations/CloudRegions';
import CreateServerDialog from '@/ui/components/integrations/CreateServerDialog';
import DockerHubAccountTrays from '@/ui/components/integrations/DockerHubAccount';
import type { DockerHubAccount } from '@/ui/components/integrations/dockerHub';
import GitLabProjects from '@/ui/components/integrations/GitLabProjects';
import type { GitLabProject } from '@/ui/components/integrations/GitLabProjects';
import type { GrafanaAccount as GrafanaAccountProps } from '@/ui/components/integrations/grafana';
import GrafanaAccount from '@/ui/components/integrations/GrafanaAccount';
import ImportServerDialog from '@/ui/components/integrations/ImportServerDialog';
import IncidentRouting from '@/ui/components/integrations/IncidentRouting';
import type { IntegrationEventRow, LinearRouting, LinkedApp, OpenIncident, PagerDutyRouting } from '@/ui/components/integrations/incidents';
import IntegrationEventList from '@/ui/components/integrations/IntegrationEventList';
import IntegrationLogo from '@/ui/components/integrations/IntegrationLogo';
import type { CloudRegion, CloudServer, Operation, ProviderInfo } from '@/ui/components/integrations/integrations';
import { sizeLine } from '@/ui/components/integrations/integrations';
import type { N8nAccount as N8nAccountProps } from '@/ui/components/integrations/n8n';
import N8nAccount from '@/ui/components/integrations/N8nAccount';
import OpenBaoAddress from '@/ui/components/integrations/OpenBaoAddress';
import OpenBaoPaths from '@/ui/components/integrations/OpenBaoPaths';
import OpenIncidents from '@/ui/components/integrations/OpenIncidents';
import OperationSteps from '@/ui/components/integrations/OperationSteps';
import type { RailwayAccount } from '@/ui/components/integrations/railway';
import RailwayServices from '@/ui/components/integrations/RailwayServices';
import SentryApps from '@/ui/components/integrations/SentryApps';
import type { BackupStorageAccount } from '@/ui/components/integrations/storage';
import { STORAGE_PROVIDERS } from '@/ui/components/integrations/storage';
import type { TailscaleAccount } from '@/ui/components/integrations/tailscale';
import TailscaleDevices from '@/ui/components/integrations/TailscaleDevices';
import type { NetbirdAccount } from '@/ui/components/integrations/netbird';
import NetbirdPeers from '@/ui/components/integrations/NetbirdPeers';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, useForm } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import workspaceRoutes from '@/ui/routes/workspace';
import integrationRoutes from '@/ui/routes/workspace/integrations';
import type { Workspace } from '@/ui/types';

type ServerRow = CloudServer & {
    machine: { id: number; name: string; href: string } | null;
    joining: boolean;
    can?: string[];
};

const readOnly = (server: ServerRow): boolean => server.can !== undefined && !server.can.some((c) => c !== 'servers');

type Props = {
    workspace: Workspace;
    integration: {
        id: number;
        provider: string;
        providerName: string;
        logo: string;
        label: string;
        status: string;
        attention: boolean;
        summary: string;
        facts: { label: string; value: string }[];
        lastCheckedAt: string | null;
        lastError: string | null;
        createdAt: string | null;
        createdBy: string | null;
    };
    provider: ProviderInfo;
    usage: string[];
    dependents: string[];
    disconnectChoices?: { key: string; label: string; detail: string }[];
    managesServers: boolean;
    canMakeServers: boolean;
    canImport: boolean;
    servers?: { list: ServerRow[]; error: string | null } | null;
    cloudflare?: CloudflareAccount | null;
    projects?: GitLabProject[] | null;
    regions?: { list: CloudRegion[]; error: string | null } | null;
    tailscale?: TailscaleAccount | null;
    netbird?: NetbirdAccount | null;
    dockerHub?: DockerHubAccount | null;
    operations: Operation[];
    routing?: PagerDutyRouting | LinearRouting | null;
    events?: IntegrationEventRow[] | null;
    incidents?: OpenIncident[] | null;
    linkedApps?: LinkedApp[] | null;
    account?: Record<string, unknown> | null;
    openBaoPaths?: { paths: string[]; stale: string[]; mount: string; kv: number } | null;
};

const statusTone: Record<CloudServer['status'], string> = {
    running: 'bg-status-live',
    starting: 'bg-status-deploying',
    stopping: 'bg-status-pending',
    off: 'bg-status-stopped',
    deleting: 'bg-status-down',
    other: 'bg-status-stopped',
};

const isActive = (op: Operation): boolean => ['queued', 'running'].includes(op.state);

const sectionTitle = 'text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary';
const rowLabel = 'min-w-0 flex-1 text-[13px]/5 tracking-[-0.005em] text-fg-muted';
const fieldClass =
    'h-8 w-full rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]';

function opTitle(op: Operation): string {
    if (op.kind === 'power_cycle') {
        return trans('Power cycling :name', { name: op.machineName ?? (op.name || trans('a machine')) });
    }

    return op.kind === 'create'
        ? trans('Making :name', { name: op.name || trans('a server') })
        : trans('Resizing :name to :type', { name: op.machineName ?? trans('a machine'), type: op.type ?? '' });
}

export default function IntegrationShow({
    workspace,
    integration,
    provider,
    usage,
    dependents,
    disconnectChoices,
    managesServers,
    canMakeServers,
    canImport,
    servers,
    cloudflare,
    projects,
    regions,
    tailscale,
    netbird,
    dockerHub,
    operations,
    routing,
    events,
    incidents,
    linkedApps,
    account,
    openBaoPaths,
}: Props) {
    const args = { workspace: workspace.slug, integration: integration.id };
    const integrationsUrl = onWorkspace(workspaceRoutes.integrations(workspace.slug)).url;
    const plainHttp = !!openBaoPaths && integration.attention;
    const failing = integration.status === 'failing' || plainHttp;
    const hasHooks = projects?.some((project) => project.hook.state !== 'none') ?? false;

    const linked = servers?.list.filter((server) => server.machine).length ?? 0;
    const serversMeta = !servers
        ? null
        : servers.list.length === 1
          ? trans('1 server, :linked linked', { linked: String(linked) })
          : trans(':count servers, :linked linked', { count: String(servers.list.length), linked: String(linked) });

    const statusLabel: Record<CloudServer['status'], string> = {
        running: trans('Running'),
        starting: trans('Starting'),
        stopping: trans('Stopping'),
        off: trans('Off'),
        deleting: trans('Being deleted'),
        other: trans('Busy'),
    };

    const [checking, setChecking] = useState(false);

    function check(): void {
        router.post(
            onWorkspace(integrationRoutes.check(args)).url,
            {},
            {
                preserveScroll: true,
                onStart: () => setChecking(true),
                onFinish: () => setChecking(false),
            },
        );
    }

    const [renaming, setRenaming] = useState(false);
    const renameForm = useForm({ label: '' });

    useWatch(renaming, (open) => {
        if (!open) return;
        renameForm.clearErrors();
        renameForm.setData('label', integration.label);
    });

    function rename(): void {
        renameForm.patch(onWorkspace(integrationRoutes.update(args)).url, {
            preserveScroll: true,
            onSuccess: () => setRenaming(false),
        });
    }

    const [disconnecting, setDisconnecting] = useState(false);
    const disconnectForm = useForm<{ confirm: string; choices: string[] }>({ confirm: '', choices: [] });

    useWatch(disconnecting, (open) => {
        if (open) {
            disconnectForm.reset();
            disconnectForm.clearErrors();
        }
    });

    const canDisconnect = (dependents.length === 0 && disconnectForm.data.choices.length === 0) || disconnectForm.data.confirm.trim() === integration.label;
    const needsConfirm = dependents.length > 0 || disconnectForm.data.choices.length > 0;

    function disconnect(): void {
        if (!canDisconnect) return;
        disconnectForm.delete(onWorkspace(integrationRoutes.destroy(args)).url);
    }

    function toggleChoice(key: string, on: boolean): void {
        const current = disconnectForm.data.choices;
        disconnectForm.setData('choices', on ? [...current.filter((c) => c !== key), key] : current.filter((c) => c !== key));
    }

    const [creating, setCreating] = useState(false);
    const [importing, setImporting] = useState<CloudServer | null>(null);
    const [importOpen, setImportOpen] = useState(false);

    function startImport(server: CloudServer): void {
        setImporting(server);
        setImportOpen(true);
    }

    const activeCount = operations.filter(isActive).length;

    useEffect(() => {
        if (activeCount === 0) return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout>;
        const tick = (): void => {
            const before = activeCount;
            router.reload({
                only: ['operations'],
                onSuccess: (page) => {
                    const now = ((page.props.operations as Operation[] | undefined) ?? []).filter(isActive).length;
                    if (now < before) {
                        router.reload({ only: ['servers', 'usage', 'dependents'] });
                    }
                },
                onFinish: () => {
                    if (!stopped) timer = setTimeout(tick, 4000);
                },
            });
        };
        timer = setTimeout(tick, 4000);

        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    }, [activeCount]);

    function made(): void {
        router.reload({ only: ['operations', 'servers'] });
    }

    const onMount = useEffectEvent(() => {
        if (canMakeServers && new URLSearchParams(window.location.search).has('new')) {
            setCreating(true);
        }
    });

    useEffect(() => {
        const timer = setTimeout(onMount);

        return () => clearTimeout(timer);
    }, []);

    return (
        <>
            <Head title={integration.label} />

            <DashHeader
                crumbs={[
                    { label: trans('Integrations'), href: integrationsUrl },
                    { label: integration.label, logo: integration.logo },
                ]}
                actions={
                    <>
                        <DashButton icon="history" label={trans('Check again')} loading={checking} onClick={check} />
                        {canMakeServers ? <DashButton variant="primary" icon={Plus} label={trans('New server')} disabled={failing} onClick={() => setCreating(true)} /> : null}
                    </>
                }
            />

            <div className="flex min-h-full flex-col">
                <div className="flex flex-wrap items-center gap-3 px-6 pt-5 pb-4">
                    <IntegrationLogo logo={integration.logo} small />
                    <h1 className="min-w-0 truncate text-[20px]/7 font-medium tracking-[-0.02em] text-fg-primary">{integration.label}</h1>
                    <StatusBadge status={failing ? 'down' : 'live'} label={integration.attention ? trans('Needs attention') : failing ? trans('Needs a new token') : trans('Connected')} />
                    <span className="grow" />
                    {[integration.providerName, integration.summary].map((chip) => (
                        <span
                            key={chip}
                            className="flex h-[26px] items-center gap-1.5 rounded-full border-[0.5px] border-[#dcdcdc] bg-[#f4f4f4] px-2.5 text-[12px]/4 font-medium tracking-[-0.005em] whitespace-nowrap text-fg-secondary dark:border-[#303030] dark:bg-[#202020]"
                        >
                            {chip}
                        </span>
                    ))}
                </div>

                <div className="flex grow flex-col border-t-[0.5px] border-edge-tabs xl:flex-row">
                    <div className="flex min-w-0 flex-1 flex-col gap-2.5 px-6 py-4">
                        {failing || integration.lastError ? (
                            <div
                                className={cn(
                                    'flex items-start gap-2.5 rounded-[10px] border-[0.5px] px-3.5 py-3 text-[13px]/5',
                                    failing ? 'border-[rgba(240,105,90,0.25)] bg-[rgba(240,105,90,0.07)]' : 'border-[rgba(240,148,60,0.25)] bg-[rgba(240,148,60,0.07)]',
                                )}
                                role="alert"
                            >
                                <FilledIcon name="info-fill" size={15} className={cn('mt-0.5', failing ? 'text-status-down' : 'text-status-pending')} />
                                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                    <span className="font-medium text-fg-primary">
                                        {plainHttp ? trans('This OpenBao address uses http') : failing ? trans(':provider stopped taking this token', { provider: integration.providerName }) : trans('The last check didn’t work')}
                                    </span>
                                    <span className="text-fg-tertiary">{plainHttp
                                        ? trans('ServerOS connects to OpenBao only over https, so it no longer signs in here or fetches secrets for deploys. Give OpenBao’s https:// address and paste the secret ID or token again: it’s only sent once the new address answers over https, and the account keeps its allowed paths.')
                                        : integration.lastError}</span>
                                    {plainHttp ? <OpenBaoAddress integrationId={integration.id} /> : failing ? (
                                        <span className="text-fg-tertiary">{trans('Make a new token, then disconnect this account and connect it again with the new one.')}</span>
                                    ) : null}
                                </div>
                            </div>
                        ) : null}

                        {managesServers ? (
                            <DashTray icon="machines-fill" title={trans('Servers')} meta={serversMeta} panelClass="py-0.5">
                                {servers === undefined ? (
                                    <div className="flex flex-col" role="status" aria-label={trans('Loading servers')}>
                                        {[1, 2, 3].map((n) => (
                                            <div key={n} className="flex items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                                                <span className="h-3 w-28 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                                                <span className="h-3 w-44 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                                            </div>
                                        ))}
                                    </div>
                                ) : servers ? (
                                    <>
                                        {servers.error ? (
                                            <p className="border-b-[0.5px] border-edge-tray-panel px-3.5 py-2.5 text-[12.5px]/[18px] text-status-down" role="alert">
                                                {servers.error} {trans('This is the list from the last time it worked.')}
                                            </p>
                                        ) : null}
                                        {servers.list.length ? (
                                            <ul className="flex flex-col">
                                                {servers.list.map((server) => (
                                                    <li key={server.id} className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                                                        <span className={cn('size-1.5 shrink-0 rounded-full', statusTone[server.status])} title={statusLabel[server.status]} />
                                                        <span className="sr-only">{statusLabel[server.status]}</span>
                                                        <span className="flex min-w-0 flex-1 flex-col">
                                                            <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{server.name}</span>
                                                            <span className="truncate text-[12px]/4 text-fg-muted">
                                                                {server.typeLabel} · {sizeLine(server)} · {server.city ?? server.location}
                                                                {readOnly(server) ? (
                                                                    <>
                                                                        {' '}
                                                                        ·{' '}
                                                                        <span
                                                                            title={trans('ServerOS lists it and links it to its machine, but doesn’t change it at :provider.', {
                                                                                provider: integration.providerName,
                                                                            })}
                                                                        >
                                                                            {trans('Read only')}
                                                                        </span>
                                                                    </>
                                                                ) : null}
                                                            </span>
                                                        </span>
                                                        <span className="w-[132px] shrink-0 truncate font-ui-mono text-[11.5px]/4 text-fg-tertiary max-md:hidden">
                                                            {server.ipv4 ?? server.ipv6 ?? '–'}
                                                        </span>
                                                        <span className="flex w-[150px] shrink-0 justify-end max-sm:w-auto">
                                                            {server.machine ? (
                                                                <Link
                                                                    href={workspacePath(server.machine.href)}
                                                                    className="flex max-w-full items-center gap-1.5 rounded-[6px] px-1.5 py-0.5 text-[13px]/5 text-fg-secondary hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                                                    title={trans('Linked to :machine', { machine: server.machine.name })}
                                                                >
                                                                    <FilledIcon name="machines-fill" size={14} className="text-fg-muted" />
                                                                    <span className="truncate">{server.machine.name}</span>
                                                                    <FilledIcon name="chevron-right" size={13} className="text-fg-muted" />
                                                                </Link>
                                                            ) : server.joining ? (
                                                                <StatusBadge status="deploying" label={trans('Joining')} />
                                                            ) : canImport ? (
                                                                <DashButton
                                                                    size="sm"
                                                                    label={trans('Import')}
                                                                    aria-label={trans('Import :name', { name: server.name })}
                                                                    onClick={() => startImport(server)}
                                                                />
                                                            ) : (
                                                                <span className="text-[12px]/4 text-fg-muted">{trans('Not in ServerOS')}</span>
                                                            )}
                                                        </span>
                                                    </li>
                                                ))}
                                            </ul>
                                        ) : (
                                            <div className="flex flex-col items-start gap-2 px-3.5 py-3">
                                                <p className="text-[13px]/5 text-fg-muted">{trans('No servers here yet.')}</p>
                                                {canMakeServers ? <DashButton size="sm" icon={Plus} label={trans('New server')} onClick={() => setCreating(true)} /> : null}
                                            </div>
                                        )}
                                    </>
                                ) : null}
                            </DashTray>
                        ) : null}

                        {regions !== null ? <CloudRegions regions={regions} integrationId={integration.id} disabled={failing} /> : null}

                        {cloudflare !== null ? <CloudflareZones account={cloudflare} /> : null}

                        {projects !== null ? <GitLabProjects projects={projects} /> : null}

                        {tailscale !== null ? <TailscaleDevices account={tailscale} integrationId={integration.id} disabled={failing} /> : null}

                        {netbird !== null ? <NetbirdPeers account={netbird} /> : null}

                        {dockerHub !== null ? <DockerHubAccountTrays account={dockerHub} workspaceSlug={workspace.slug} integrationId={integration.id} disabled={failing} /> : null}

                        {STORAGE_PROVIDERS.includes(integration.provider) && account !== null ? (
                            <BackupBuckets
                                account={account as BackupStorageAccount | undefined}
                                integrationId={integration.id}
                                providerName={integration.providerName}
                                disabled={failing}
                            />
                        ) : null}

                        {isAiAccount(account) ? <AiAccount account={account} workspaceSlug={workspace.slug} disabled={failing} /> : null}

                        {integration.provider === 'n8n' && account !== null ? (
                            <N8nAccount account={account as N8nAccountProps | undefined} integrationId={integration.id} disabled={failing} />
                        ) : null}

                        {(integration.provider === 'slack' || integration.provider === 'teams' || integration.provider === 'discord') && account !== null ? (
                            <ChatAccount account={account as ChatAccountProps | undefined} integrationId={integration.id} disabled={failing} />
                        ) : null}

                        {integration.provider === 'grafana' && account !== null ? (
                            <GrafanaAccount account={account as GrafanaAccountProps | undefined} integrationId={integration.id} disabled={failing} />
                        ) : null}

                        {integration.provider === 'railway' && account !== null ? (
                            <RailwayServices account={account as RailwayAccount | undefined} integrationId={integration.id} disabled={failing} />
                        ) : null}

                        {routing && (integration.provider === 'pagerduty' || integration.provider === 'linear') ? (
                            <IncidentRouting provider={integration.provider} routing={routing} workspaceSlug={workspace.slug} integrationId={integration.id} disabled={failing} />
                        ) : null}
                        {incidents?.length ? (
                            <OpenIncidents incidents={incidents} title={integration.provider === 'linear' ? trans('Open issues') : trans('Open alerts')} />
                        ) : null}
                        {linkedApps ? <SentryApps apps={linkedApps} /> : null}
                        {events ? (
                            <IntegrationEventList
                                events={events}
                                workspaceSlug={workspace.slug}
                                integrationId={integration.id}
                                empty={
                                    integration.provider === 'sentry'
                                        ? trans('Nothing sent yet. Each deploy of a linked app makes a release here.')
                                        : trans('Nothing sent yet. It shows here as soon as something goes wrong, or when you send a test.')
                                }
                            />
                        ) : null}

                        {operations.length ? (
                            <DashTray icon="activity-fill" title={trans('Recent changes')} panelClass="py-0.5">
                                <ul className="flex flex-col">
                                    {operations.map((op) => (
                                        <li key={op.id} className="flex flex-col gap-2.5 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                                            <div className="flex items-center gap-2.5">
                                                <span className="min-w-0 flex-1 truncate text-[13px]/5 font-medium text-fg-primary">{opTitle(op)}</span>
                                                <span className="text-[12px]/4 text-fg-muted" suppressHydrationWarning>
                                                    {timeAgo(op.createdAt)}
                                                </span>
                                                <StatusBadge
                                                    status={op.state === 'done' ? 'live' : op.state === 'failed' ? 'down' : 'deploying'}
                                                    label={op.state === 'done' ? trans('Done') : op.state === 'failed' ? trans('Failed') : trans('In progress')}
                                                />
                                            </div>
                                            {op.state !== 'done' ? <OperationSteps operation={op} /> : null}
                                        </li>
                                    ))}
                                </ul>
                            </DashTray>
                        ) : null}
                    </div>

                    <SideRail>
                        <section className="flex flex-col gap-2.5" aria-label={trans('Account')}>
                            <div className="flex items-center gap-2">
                                <h2 className={cn(sectionTitle, 'flex-1')}>{trans('Account')}</h2>
                                <DashButton size="sm" label={trans('Rename')} onClick={() => setRenaming(true)} />
                            </div>
                            <div className="flex items-center gap-2">
                                <span className={rowLabel}>{trans('Provider')}</span>
                                <span className="text-[13px]/5 text-fg-secondary">{integration.providerName}</span>
                            </div>
                            {integration.facts.map((fact) => (
                                <div key={fact.label} className="flex items-center gap-2">
                                    <span className={rowLabel}>{fact.label}</span>
                                    <span className="text-[13px]/5 text-fg-secondary tabular-nums">{fact.value}</span>
                                </div>
                            ))}
                            <div className="flex items-center gap-2">
                                <span className={rowLabel}>{trans('Last checked')}</span>
                                <span className="text-[13px]/5 text-fg-secondary" suppressHydrationWarning>
                                    {integration.lastCheckedAt ? timeAgo(integration.lastCheckedAt) : '–'}
                                </span>
                            </div>
                            <div className="flex items-center gap-2">
                                <span className={rowLabel}>{trans('Connected')}</span>
                                <span className="truncate text-[13px]/5 text-fg-secondary" suppressHydrationWarning>
                                    {integration.createdBy
                                        ? trans(':when by :name', { when: timeAgo(integration.createdAt), name: integration.createdBy })
                                        : timeAgo(integration.createdAt)}
                                </span>
                            </div>
                            <div className="flex items-center gap-2">
                                <span className={rowLabel}>{trans('Token')}</span>
                                <span className="flex items-center gap-1.5 text-[13px]/5 text-fg-secondary">
                                    <FilledIcon name="lock-fill" size={13} className="text-fg-muted" />
                                    {trans('Encrypted')}
                                </span>
                            </div>
                        </section>

                        {openBaoPaths ? (
                            <OpenBaoPaths paths={openBaoPaths.paths} stale={openBaoPaths.stale} mount={openBaoPaths.mount} kv={openBaoPaths.kv} integrationId={integration.id} />
                        ) : null}

                        {usage.length ? (
                            <section className="flex flex-col gap-2 border-t-[0.5px] border-edge-tabs pt-[18px]" aria-label={trans('Used for')}>
                                <h2 className={sectionTitle}>{trans('Used for')}</h2>
                                {usage.map((line) => (
                                    <p key={line} className="text-[13px]/5 text-fg-tertiary">
                                        {line}
                                    </p>
                                ))}
                            </section>
                        ) : null}

                        <section className="flex flex-col gap-2.5 border-t-[0.5px] border-edge-tabs pt-[18px]" aria-label={trans('What it can do')}>
                            <h2 className={sectionTitle}>{trans('What it can do')}</h2>
                            {provider.capabilities.map((capability) => (
                                <div key={capability.key} className="flex items-start gap-2">
                                    <FilledIcon name="check" size={14} className="mt-[3px] text-status-live" />
                                    <span className="flex min-w-0 flex-col">
                                        <span className="text-[13px]/5 text-fg-secondary">{capability.label}</span>
                                        <span className="text-[12px]/4 text-fg-muted">{capability.description}</span>
                                    </span>
                                </div>
                            ))}
                        </section>

                        <section className="flex flex-col gap-2.5 border-t-[0.5px] border-edge-tabs pt-[18px]" aria-label={trans('Disconnect')}>
                            <h2 className={sectionTitle}>{trans('Disconnect')}</h2>
                            <div className="flex items-center gap-2.5">
                                <p className="min-w-0 flex-1 text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                    {hasHooks
                                        ? trans('ServerOS forgets the token and takes its webhooks off :provider. Nothing else changes there.', { provider: integration.providerName })
                                        : trans('ServerOS forgets the token. Nothing changes at :provider.', { provider: integration.providerName })}
                                </p>
                                <DashButton size="sm" className="text-status-down!" label={trans('Disconnect')} onClick={() => setDisconnecting(true)} />
                            </div>
                        </section>
                    </SideRail>
                </div>
            </div>

            {canMakeServers ? <CreateServerDialog open={creating} onOpenChange={setCreating} integration={integration} onMade={made} /> : null}
            <ImportServerDialog open={importOpen} onOpenChange={setImportOpen} server={importing} providerName={integration.providerName} />

            <Dialog open={renaming} onOpenChange={setRenaming}>
                <DialogContent className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[420px]">
                    <form
                        className="flex flex-col"
                        onSubmit={(e) => {
                            e.preventDefault();
                            rename();
                        }}
                    >
                        <div className="flex flex-col gap-0.5 px-5 pt-[18px] pb-4">
                            <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em]">{trans('Rename the account')}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                                {trans('Only ServerOS uses this name. It doesn’t change at :provider.', { provider: integration.providerName })}
                            </DialogDescription>
                        </div>
                        <div className="flex flex-col gap-1.5 px-5 pb-[18px]">
                            <input
                                value={renameForm.data.label}
                                onChange={(e) => renameForm.setData('label', e.target.value)}
                                type="text"
                                maxLength={80}
                                required
                                autoFocus
                                aria-label={trans('Name')}
                                className={fieldClass}
                            />
                            {renameForm.errors.label ? (
                                <span className="text-[12px]/4 text-status-down" role="alert">
                                    {renameForm.errors.label}
                                </span>
                            ) : null}
                        </div>
                        <div className="flex justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                            <DashButton label={trans('Cancel')} onClick={() => setRenaming(false)} />
                            <DashButton type="submit" variant="primary" label={trans('Save')} loading={renameForm.processing} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={disconnecting} onOpenChange={setDisconnecting}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(e) => {
                            e.preventDefault();
                            disconnect();
                        }}
                    >
                        <div className="flex flex-col gap-1.5">
                            <DialogTitle>{trans('Disconnect :name?', { name: integration.label })}</DialogTitle>
                            <DialogDescription>
                                {disconnectForm.data.choices.length
                                    ? trans('ServerOS forgets the token and takes back what you ticked below. Nothing else changes at :provider.', {
                                          provider: integration.providerName,
                                      })
                                    : trans('ServerOS forgets the token and stops showing this account. Your servers keep running, and nothing changes at :provider.', {
                                          provider: integration.providerName,
                                      })}
                            </DialogDescription>
                        </div>
                        {(disconnectChoices ?? []).map((choice) => (
                            <label
                                key={choice.key}
                                className="flex cursor-pointer items-start gap-2.5 rounded-[8px] border-[0.5px] border-edge-field bg-surface-field px-3 py-2.5 shadow-field"
                            >
                                <input
                                    type="checkbox"
                                    value={choice.key}
                                    checked={disconnectForm.data.choices.includes(choice.key)}
                                    onChange={(e) => toggleChoice(choice.key, e.target.checked)}
                                    className="mt-[3px] size-3.5 shrink-0 accent-status-down"
                                />
                                <span className="flex min-w-0 flex-col gap-0.5">
                                    <span className="text-[13px]/5 text-fg-primary">{choice.label}</span>
                                    <span className="text-[12px]/4 text-fg-muted">{choice.detail}</span>
                                </span>
                            </label>
                        ))}
                        {dependents.length ? (
                            <ul className="flex flex-col gap-1 rounded-[8px] border-[0.5px] border-[rgba(240,148,60,0.25)] bg-[rgba(240,148,60,0.07)] px-3 py-2.5 text-[12.5px]/[18px] text-fg-secondary">
                                {dependents.map((line) => (
                                    <li key={line}>{line}</li>
                                ))}
                            </ul>
                        ) : null}
                        {needsConfirm ? (
                            <div className="grid gap-2">
                                <label htmlFor="disconnect-integration" className="text-[13px]/5">
                                    {trans('Type')} <span className="font-ui-mono text-fg-primary">{integration.label}</span> {trans('to confirm.')}
                                </label>
                                <div className="dash-field font-ui-mono">
                                    <input
                                        id="disconnect-integration"
                                        value={disconnectForm.data.confirm}
                                        onChange={(e) => disconnectForm.setData('confirm', e.target.value)}
                                        autoComplete="off"
                                        spellCheck="false"
                                    />
                                </div>
                                {disconnectForm.errors.confirm ? (
                                    <span className="text-[12px]/4 text-status-down" role="alert">
                                        {disconnectForm.errors.confirm}
                                    </span>
                                ) : null}
                            </div>
                        ) : null}
                        <div className="flex justify-end gap-2">
                            <DashButton label={trans('Cancel')} onClick={() => setDisconnecting(false)} />
                            <DashButton type="submit" variant="danger" label={trans('Disconnect')} loading={disconnectForm.processing} disabled={!canDisconnect} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
