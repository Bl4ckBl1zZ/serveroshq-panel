/** resources/js/pages/workspace/Integrations.vue */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTab from '@/ui/components/dash/DashTab';
import DashTabs from '@/ui/components/dash/DashTabs';
import DashTray from '@/ui/components/dash/DashTray';
import SearchWell from '@/ui/components/dash/SearchWell';
import type { SearchWellHandle } from '@/ui/components/dash/SearchWell';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import ConnectDialog from '@/ui/components/integrations/ConnectDialog';
import IntegrationLogo from '@/ui/components/integrations/IntegrationLogo';
import IntegrationRow from '@/ui/components/integrations/IntegrationRow';
import type { Integration, IntegrationCategory, IntegrationConnection, ProviderInfo } from '@/ui/components/integrations/integrations';
import UnavailableDialog from '@/ui/components/integrations/UnavailableDialog';
import AlertsDialog from '@/ui/components/monitors/AlertsDialog';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import settingsRoutes from '@/ui/routes/workspace/settings';
import type { Workspace } from '@/ui/types';

type Props = {
    workspace: Workspace;
    categories: IntegrationCategory[];
    integrations: Integration[];
    connections: IntegrationConnection[];
    canConnect: boolean;
    providers: Record<string, ProviderInfo>;
    alerts: {
        email: boolean;
        webhook: string | null;
        muted: string[];
        telegram: { chat: string | null; set: boolean };
    } | null;
};

function matches(item: Integration, query: string): boolean {
    if (query === '') {
        return true;
    }

    return [item.name, item.description, ...item.tags].some((text) => text.toLowerCase().includes(query));
}

export default function Integrations({ workspace, categories, integrations, connections, providers, alerts }: Props) {
    const page = usePage<{ feedbackUrl: string | null }>();

    const requestUrl = page.props.feedbackUrl ? `${page.props.feedbackUrl.replace(/\/$/, '')}/` : null;

    const [tab, setTab] = useState('all');
    const [search, setSearch] = useState('');
    const searchWell = useRef<SearchWellHandle>(null);

    const connectedCount = integrations.filter((item) => item.connected).length;

    const tabs: { value: string; label: string; icon: FilledIconName; count: number }[] = [
        { value: 'all', label: trans('All'), icon: 'table-fill', count: integrations.length },
        { value: 'connected', label: trans('Connected'), icon: 'package-fill', count: connectedCount },
        ...categories.map((category) => ({
            value: category.key,
            label: category.tab,
            icon: category.icon,
            count: integrations.filter((item) => item.category === category.key).length,
        })),
    ];

    const query = search.trim().toLowerCase();
    const shown = integrations.filter((item) => (tab === 'all' || (tab === 'connected' ? item.connected : item.category === tab)) && matches(item, query));
    const groups = categories
        .map((category) => ({ ...category, items: shown.filter((item) => item.category === category.key) }))
        .filter((group) => group.items.length > 0);

    const [alertsOpen, setAlertsOpen] = useState(false);
    const [unavailable, setUnavailable] = useState<Integration | null>(null);
    const [unavailableOpen, setUnavailableOpen] = useState(false);
    const [connecting, setConnecting] = useState<Integration | null>(null);
    const [connectOpen, setConnectOpen] = useState(false);
    const connectProvider: ProviderInfo | null = connecting?.action?.connect ? (providers[connecting.action.connect] ?? null) : null;

    function act(integration: Integration): void {
        if (integration.action?.connectPath) {
            router.visit(workspacePath(integration.action.connectPath));

            return;
        }

        if (integration.action?.connect && providers[integration.action.connect]) {
            setConnecting(integration);
            setConnectOpen(true);

            return;
        }

        if (integration.action?.unavailable) {
            setUnavailable(integration);
            setUnavailableOpen(true);

            return;
        }

        if (integration.action?.alerts && alerts) {
            setAlertsOpen(true);
        }
    }

    const apiHref = onWorkspace(settingsRoutes.api(workspace.slug)).url;
    const mcpHref = `${onWorkspace(settingsRoutes.mcp(workspace.slug)).url}#connect`;

    const onMount = useEffectEvent(() => {
        const url = new URL(window.location.href);
        const asked = url.searchParams.get('connect');
        const row = integrations.find((item) => item.key === asked);
        if (row?.action?.connect) {
            url.searchParams.delete('connect');
            window.history.replaceState(window.history.state, '', url.toString());
            act(row);
        }
    });

    useEffect(() => {
        function onKeydown(event: KeyboardEvent): void {
            const target = event.target as HTMLElement | null;
            const typing = target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '');

            if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                searchWell.current?.focus();
            }
        }

        window.addEventListener('keydown', onKeydown);
        const timer = setTimeout(onMount);
        return () => {
            clearTimeout(timer);
            window.removeEventListener('keydown', onKeydown);
        };
    }, []);

    function connectionRow(connection: IntegrationConnection): ReactNode {
        const className = cn(
            'flex w-full min-w-0 items-center gap-2.5 px-3 py-[9px] text-left',
            connection.target ? 'cursor-pointer transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)' : '',
        );
        const content = (
            <>
                <IntegrationLogo logo={connection.logo} small />
                <span className="flex min-w-0 flex-1 flex-col gap-px">
                    <span className="truncate text-[13px]/[18px] font-medium text-fg-primary">{connection.name}</span>
                    <span className="truncate text-[12px]/4 text-fg-muted">{connection.detail}</span>
                </span>
                <span
                    className={cn('size-1.5 shrink-0 rounded-full', connection.failing ? 'bg-status-down' : 'bg-status-live')}
                    aria-label={connection.failing ? trans('Needs attention') : trans('Connected')}
                />
            </>
        );

        if (connection.target?.href) {
            return (
                <Link href={workspacePath(connection.target.href)} className={className}>
                    {content}
                </Link>
            );
        }
        if (connection.target?.alerts && alerts) {
            return (
                <button type="button" className={className} onClick={() => setAlertsOpen(true)}>
                    {content}
                </button>
            );
        }

        return <div className={className}>{content}</div>;
    }

    return (
        <>
            <Head title={trans('Integrations')} />

            <DashHeader crumbs={[{ label: trans('Integrations') }]} actions={requestUrl ? <DashButton href={requestUrl} external label={trans('Request an integration')} /> : undefined} />

            <div className="@container flex min-h-full min-w-0 flex-col">
                <DashTabs>
                    {tabs.map((item) => (
                        <DashTab
                            key={item.value}
                            label={item.label}
                            icon={item.icon}
                            active={tab === item.value}
                            onClick={() => setTab(item.value)}
                            suffix={<span className="-ml-[3.5px] text-fg-muted tabular-nums">{item.count}</span>}
                        />
                    ))}
                </DashTabs>

                <div className="flex min-h-14 flex-wrap items-center gap-2 px-5 py-3">
                    <SearchWell ref={searchWell} value={search} onValueChange={setSearch} placeholder={trans('Search integrations')} width={260} shortcut="/" className="max-sm:w-full!" />
                    <span className="grow" />
                    <span className="text-[12px]/4 text-fg-muted tabular-nums">
                        {trans(':count of :total connected', { count: String(connectedCount), total: String(integrations.length) })}
                    </span>
                </div>

                <div className="flex min-w-0 flex-col gap-5 px-5 pt-1 pb-12 @5xl:flex-row @5xl:items-start">
                    <div className="flex min-w-0 flex-1 flex-col gap-4">
                        {groups.map((group) => (
                            <DashTray key={group.key} icon={group.icon} title={group.title} meta={group.subtitle}>
                                <ul className="flex flex-col">
                                    {group.items.map((item) => (
                                        <IntegrationRow key={item.key} integration={item} onAct={act} />
                                    ))}
                                </ul>
                            </DashTray>
                        ))}

                        {groups.length === 0 ? (
                            <div className="flex flex-col items-center gap-1 rounded-[14px] border-[0.5px] border-dashed border-edge-row px-6 py-14 text-center">
                                <p className="text-[13px]/5 font-medium text-fg-primary">
                                    {tab === 'connected' && search.trim() === '' ? trans('Nothing connected yet') : trans('No integrations match')}
                                </p>
                                <p className="text-[13px]/5 text-fg-muted">
                                    {tab === 'connected' && search.trim() === '' ? trans('Connect one from the list and it shows up here.') : trans('Try another name, or look in All.')}
                                </p>
                            </div>
                        ) : null}
                    </div>

                    <aside className="flex min-w-0 flex-col gap-4 @5xl:w-[300px] @5xl:shrink-0">
                        <DashTray icon="package-fill" title={trans('Connected')} meta={String(connections.length)} panelClass="py-1">
                            {connections.length ? (
                                <ul className="flex flex-col">
                                    {connections.map((connection) => (
                                        <li key={connection.key} className="border-t-[0.5px] border-edge-tray-panel first:border-t-0">
                                            {connectionRow(connection)}
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="px-3.5 py-2 text-[13px]/5 text-fg-muted">{trans('Nothing connected yet.')}</p>
                            )}
                        </DashTray>

                        <DashTray icon="code-fill" title={trans('Build your own')}>
                            <div className="flex flex-col items-start gap-2.5 px-3.5 py-3">
                                <p className="text-[13px]/[19px] text-fg-secondary">{trans('Anything with an API can work with ServerOS through our API and MCP server.')}</p>
                                <Link href={apiHref} className="flex items-center gap-1.5 text-[13px]/[18px] text-fg-primary hover:underline">
                                    {trans('Using the API')}
                                    <FilledIcon name="chevron-right" size={13} className="text-fg-muted" />
                                </Link>
                                <Link href={mcpHref} className="flex items-center gap-1.5 text-[13px]/[18px] text-fg-primary hover:underline">
                                    {trans('Connect an AI app')}
                                    <FilledIcon name="chevron-right" size={13} className="text-fg-muted" />
                                </Link>
                            </div>
                        </DashTray>
                    </aside>
                </div>
            </div>

            {alerts ? <AlertsDialog open={alertsOpen} onOpenChange={setAlertsOpen} alerts={alerts} /> : null}
            <ConnectDialog open={connectOpen} onOpenChange={setConnectOpen} provider={connectProvider} logo={connecting?.logo} />
            <UnavailableDialog open={unavailableOpen} onOpenChange={setUnavailableOpen} integration={unavailable} requestUrl={requestUrl} />
        </>
    );
}
