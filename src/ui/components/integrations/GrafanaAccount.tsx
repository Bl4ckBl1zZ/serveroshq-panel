/** resources/js/components/integrations/GrafanaAccount.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import FilterPills from '@/ui/components/dash/FilterPills';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import CopyBlock from '@/ui/components/integrations/CopyBlock';
import type { GrafanaAccount as GrafanaAccountData } from '@/ui/components/integrations/grafana';
import { jsonRequest } from '@/ui/components/integrations/request';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { SelectMenu } from '@/ui/components/ui/select';
import { errorMessage } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, useForm, usePage } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import grafanaRoutes from '@/ui/routes/workspace/integrations/grafana';
import pushRoutes from '@/ui/routes/workspace/integrations/grafana/push';
import tokenRoutes from '@/ui/routes/workspace/integrations/grafana/tokens';
import type { Workspace } from '@/ui/types';

type Props = {
    account: GrafanaAccountData | undefined;
    integrationId: number;
    disabled?: boolean;
};

type Mode = 'push' | 'scrape';

const reload = ['account', 'usage', 'dependents', 'flash'];

const fieldClass =
    'h-8 w-full rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]';
const labelClass = 'text-[12.5px]/4 text-fg-tertiary';

function host(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
}

function currentSource(value: GrafanaAccountData | undefined): string {
    return value?.dashboard?.datasource?.uid ?? value?.dataSources[0]?.uid ?? value?.suggestedUid ?? '';
}

export default function GrafanaAccount({ account, integrationId, disabled = false }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const args = { workspace: page.props.workspace.slug, integration: integrationId };

    const [mode, setMode] = useState<Mode>(() => (account && !account.push && !account.cloud ? 'scrape' : 'push'));
    useWatch(account, (value) => {
        if (value && !value.push && !value.cloud) setMode('scrape');
    });
    const modes = [
        { value: 'push' as const, label: trans('Grafana Cloud') },
        { value: 'scrape' as const, label: trans('Your own Prometheus') },
    ];

    const pushForm = useForm({ endpoint: account?.push?.endpoint ?? '', instance: account?.push?.instance ?? '', token: '' });
    const [editingPush, setEditingPush] = useState(false);
    useWatch(account?.push, (push) => {
        pushForm.setData({ endpoint: push?.endpoint ?? '', instance: push?.instance ?? '', token: '' });
    });
    const showPushForm = !account?.push || editingPush;

    function savePush(): void {
        pushForm.put(onWorkspace(grafanaRoutes.push(args)).url, {
            preserveScroll: true,
            only: reload,
            onSuccess: () => {
                setEditingPush(false);
                pushForm.setData('token', '');
            },
        });
    }

    const [stopping, setStopping] = useState(false);
    function stopPush(): void {
        setStopping(true);
        router.delete(onWorkspace(pushRoutes.destroy(args)).url, {
            preserveScroll: true,
            only: reload,
            onFinish: () => setStopping(false),
        });
    }

    const push = account?.push;
    const pushLine = !push
        ? null
        : push.failing || push.error
          ? push.error
          : push.lastAt
            ? trans(':count metrics every minute, last sent :when', { count: String(push.lastCount ?? 0), when: timeAgo(push.lastAt) })
            : trans('Sending every minute');

    const [naming, setNaming] = useState(false);
    const [tokenName, setTokenName] = useState('Prometheus');
    const [tokenError, setTokenError] = useState<string | null>(null);
    const [making, setMaking] = useState(false);
    const [secret, setSecret] = useState<string | null>(null);

    useWatch(naming, (open) => {
        if (!open) return;
        setTokenError(null);
        setSecret(null);
        setTokenName('Prometheus');
    });

    async function makeToken(): Promise<void> {
        if (making) return;
        setMaking(true);
        setTokenError(null);
        try {
            const made = await jsonRequest<{ secret: string }>(onWorkspace(tokenRoutes.store(args)).url, 'POST', { name: tokenName });
            setSecret(made.secret);
            router.reload({ only: ['account', 'usage', 'dependents'] });
        } catch (cause) {
            setTokenError(errorMessage(cause));
        } finally {
            setMaking(false);
        }
    }

    const scrapeConfig = account ? (secret ? account.scrape.config.replace(/som_…/, secret) : account.scrape.config) : '';

    function revoke(id: number): void {
        router.delete(onWorkspace(tokenRoutes.destroy({ ...args, token: id })).url, { preserveScroll: true, only: reload });
    }

    const dashboardForm = useForm({ datasource: currentSource(account), name: '' });
    useWatch(account, (value) => {
        if (!value) return;
        dashboardForm.setData('datasource', currentSource(value));
    });
    const sourceOptions = (account?.dataSources ?? []).map((source) => ({
        value: source.uid,
        label: source.name,
        hint: source.isDefault ? trans('Default') : undefined,
    }));

    function saveDashboard(): void {
        const source = account?.dataSources.find((s) => s.uid === dashboardForm.data.datasource);
        dashboardForm.transform((data) => ({ ...data, name: source?.name ?? data.datasource }));
        dashboardForm.post(onWorkspace(grafanaRoutes.dashboard(args)).url, { preserveScroll: true, only: reload });
    }

    return (
        <>
            <DashTray
                icon="activity-fill"
                title={trans('Metrics')}
                meta={account ? trans(':count series for each machine, service and monitor', { count: String(account.series.length) }) : null}
                actions={account ? <FilterPills value={mode} onValueChange={setMode} options={modes} label={trans('How metrics get to Grafana')} /> : undefined}
            >
                {account === undefined ? (
                    <div className="flex flex-col gap-2 px-3.5 py-3" role="status" aria-label={trans('Loading metrics')}>
                        <span className="h-3 w-64 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                        <span className="h-3 w-44 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                    </div>
                ) : mode === 'push' ? (
                    <div className="flex flex-col gap-3.5 px-3.5 py-3">
                        <p className="text-[13px]/5 text-fg-tertiary">
                            {trans(
                                'ServerOS sends the metrics to your Grafana Cloud stack every minute, over OTLP. In Grafana Cloud, open your stack, then OpenTelemetry › Configure: copy the OTLP endpoint and instance ID, and make a token there (it gets metrics:write).',
                            )}
                        </p>

                        {account.push && !editingPush ? (
                            <div className="flex items-center gap-3 rounded-[8px] border-[0.5px] border-edge-tray-panel px-3 py-2.5">
                                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                    <span className="truncate text-[13px]/5 font-medium text-fg-primary">{host(account.push.endpoint)}</span>
                                    <span className={cn('text-[12px]/4', account.push.error ? 'text-status-down' : 'text-fg-muted')} suppressHydrationWarning>
                                        {pushLine}
                                    </span>
                                </div>
                                <StatusBadge
                                    status={account.push.failing ? 'down' : account.push.error ? 'pending' : 'live'}
                                    label={account.push.failing ? trans('Stopped') : account.push.error ? trans('Retrying') : trans('Sending')}
                                />
                                <DashButton size="sm" label={trans('Change')} disabled={disabled} onClick={() => setEditingPush(true)} />
                                <DashButton size="sm" label={trans('Stop')} loading={stopping} disabled={disabled} onClick={stopPush} />
                            </div>
                        ) : null}

                        {showPushForm ? (
                            <form
                                className="flex flex-col gap-3"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    savePush();
                                }}
                            >
                                <label className="flex flex-col gap-1.5">
                                    <span className={labelClass}>{trans('OTLP endpoint')}</span>
                                    <input
                                        value={pushForm.data.endpoint}
                                        onChange={(e) => pushForm.setData('endpoint', e.target.value)}
                                        className={cn(fieldClass, 'font-ui-mono text-[12px]!')}
                                        autoComplete="off"
                                        spellCheck="false"
                                        placeholder="https://otlp-gateway-prod-eu-west-2.grafana.net/otlp"
                                    />
                                    {pushForm.errors.endpoint ? <span className="text-[12px]/4 text-status-down">{pushForm.errors.endpoint}</span> : null}
                                </label>
                                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
                                    <label className="flex flex-col gap-1.5">
                                        <span className={labelClass}>{trans('Instance ID')}</span>
                                        <input
                                            value={pushForm.data.instance}
                                            onChange={(e) => pushForm.setData('instance', e.target.value)}
                                            className={cn(fieldClass, 'font-ui-mono text-[12px]!')}
                                            autoComplete="off"
                                            spellCheck="false"
                                            placeholder="1234567"
                                        />
                                        {pushForm.errors.instance ? <span className="text-[12px]/4 text-status-down">{pushForm.errors.instance}</span> : null}
                                    </label>
                                    <label className="flex flex-col gap-1.5">
                                        <span className={labelClass}>{trans('Token')}</span>
                                        <input
                                            value={pushForm.data.token}
                                            onChange={(e) => pushForm.setData('token', e.target.value)}
                                            type="password"
                                            className={fieldClass}
                                            autoComplete="off"
                                            spellCheck="false"
                                            placeholder={account.push ? trans('Leave empty to keep the token') : trans('Paste the token')}
                                        />
                                        {pushForm.errors.token ? <span className="text-[12px]/4 text-status-down">{pushForm.errors.token}</span> : null}
                                    </label>
                                </div>
                                <div className="flex justify-end gap-2">
                                    {account.push ? <DashButton size="sm" label={trans('Cancel')} onClick={() => setEditingPush(false)} /> : null}
                                    <DashButton type="submit" size="sm" label={trans('Send metrics')} loading={pushForm.processing} disabled={disabled} />
                                </div>
                            </form>
                        ) : null}
                    </div>
                ) : (
                    <div className="flex flex-col gap-3.5 px-3.5 py-3">
                        <p className="text-[13px]/5 text-fg-tertiary">
                            {trans(
                                'Your Prometheus scrapes ServerOS with a metrics token, which can read metrics and nothing else, up to :count times a minute. Add this to its scrape configs, then pick it as the dashboard’s data source.',
                                { count: String(account.scrape.perMinute) },
                            )}
                        </p>
                        <CopyBlock text={scrapeConfig} label={trans('Copy the scrape config')} />

                        <div className="flex flex-col">
                            <div className="flex items-center gap-2 pb-1.5">
                                <span className="flex-1 text-[12px]/4 font-medium text-fg-secondary">{trans('Metrics tokens')}</span>
                                <DashButton size="sm" icon="key-fill" label={trans('Make a metrics token')} disabled={disabled} onClick={() => setNaming(true)} />
                            </div>
                            {account.scrape.tokens.length ? (
                                <ul className="flex flex-col rounded-[8px] border-[0.5px] border-edge-tray-panel">
                                    {account.scrape.tokens.map((token) => (
                                        <li key={token.id} className="flex items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3 py-2 first:border-t-0">
                                            <span className="flex min-w-0 flex-1 flex-col">
                                                <span className="truncate text-[13px]/5 font-medium text-fg-primary">{token.name}</span>
                                                <span className="text-[12px]/4 text-fg-muted" suppressHydrationWarning>
                                                    <span className="font-ui-mono">{token.prefix}…</span> ·{' '}
                                                    {token.lastUsedAt ? trans('last scraped :when', { when: timeAgo(token.lastUsedAt) }) : trans('not used yet')}
                                                </span>
                                            </span>
                                            <DashButton size="sm" label={trans('Revoke')} disabled={disabled} onClick={() => revoke(token.id)} />
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="text-[12px]/4 text-fg-muted">{trans('No metrics token yet.')}</p>
                            )}
                        </div>
                    </div>
                )}
            </DashTray>

            <DashTray
                icon="layout-grid"
                title={trans('Dashboard')}
                meta={account?.dashboard ? trans('Updated :when', { when: timeAgo(account.dashboard.at) }) : null}
                actions={account?.dashboard ? <DashButton size="sm" icon="open-fill" label={trans('Open in Grafana')} href={account.dashboard.href} external /> : undefined}
            >
                {account ? (
                    <div className="flex flex-col gap-3 px-3.5 py-3">
                        <p className="text-[13px]/5 text-fg-tertiary">
                            {trans(
                                'One dashboard for this workspace: machines reporting, services and monitors down, then CPU, memory, disk, load, network, processes and uptime for each machine, and monitor response times. It reads the Prometheus data source you pick, and can switch to another in Grafana.',
                            )}
                        </p>
                        <form
                            className="flex flex-wrap items-end gap-2"
                            onSubmit={(e) => {
                                e.preventDefault();
                                saveDashboard();
                            }}
                        >
                            <label className="flex min-w-[220px] flex-1 flex-col gap-1.5">
                                <span className={labelClass}>{trans('Prometheus data source')}</span>
                                {account.dataSources.length ? (
                                    <SelectMenu
                                        value={dashboardForm.data.datasource}
                                        onValueChange={(value: string) => dashboardForm.setData('datasource', value)}
                                        options={sourceOptions}
                                        aria-label={trans('Prometheus data source')}
                                        className={fieldClass}
                                    />
                                ) : (
                                    <input
                                        value={dashboardForm.data.datasource}
                                        onChange={(e) => dashboardForm.setData('datasource', e.target.value)}
                                        className={cn(fieldClass, 'font-ui-mono text-[12px]!')}
                                        autoComplete="off"
                                        spellCheck="false"
                                        placeholder={trans('Its UID')}
                                    />
                                )}
                            </label>
                            <DashButton
                                type="submit"
                                variant={account.dashboard ? 'secondary' : 'primary'}
                                label={account.dashboard ? trans('Update the dashboard') : trans('Create the dashboard')}
                                loading={dashboardForm.processing}
                                disabled={disabled || !dashboardForm.data.datasource}
                            />
                        </form>
                        {dashboardForm.errors.datasource ? (
                            <p className="text-[12px]/4 text-status-down" role="alert">
                                {dashboardForm.errors.datasource}
                            </p>
                        ) : account.dataSourcesError ? (
                            <p className="flex items-start gap-1.5 text-[12px]/4 text-fg-muted">
                                <FilledIcon name="info-fill" size={13} className="mt-px shrink-0" />
                                {account.cloud
                                    ? trans('This token can’t list data sources, so type the UID. Grafana Cloud’s own Prometheus is usually grafanacloud-prom.')
                                    : trans('This token can’t list data sources, so type the UID: it’s at the end of the data source’s address in Connections › Data sources.')}
                            </p>
                        ) : !account.dataSources.length ? (
                            <p className="text-[12px]/4 text-fg-muted">{trans('Grafana has no Prometheus data source yet. Add the one your Prometheus is, then come back.')}</p>
                        ) : null}
                        {account.dashboard ? (
                            <p className="text-[12px]/4 text-fg-muted">
                                {trans('Version :version, reading :source. Updating replaces changes made to it in Grafana.', {
                                    version: String(account.dashboard.version),
                                    source: account.dashboard.datasource?.name ?? trans('its data source'),
                                })}
                            </p>
                        ) : null}
                    </div>
                ) : null}
            </DashTray>

            <Dialog open={naming} onOpenChange={setNaming}>
                <DialogContent className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[560px]">
                    <div className="flex flex-col gap-0.5 px-5 pt-[18px] pb-4">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em]">{trans('Make a metrics token')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {secret
                                ? trans('Copy it now: ServerOS shows it once. It can read this workspace’s metrics and nothing else.')
                                : trans('It can read this workspace’s metrics and nothing else. Disconnecting this account revokes it.')}
                        </DialogDescription>
                    </div>
                    <div className="flex flex-col gap-3 px-5 pb-[18px]">
                        {secret ? (
                            <>
                                <CopyBlock text={secret} label={trans('Copy the token')} wrap />
                                <span className={labelClass}>{trans('The scrape config, with the token in it')}</span>
                                <CopyBlock text={scrapeConfig} label={trans('Copy the scrape config')} />
                            </>
                        ) : (
                            <label className="flex flex-col gap-1.5">
                                <span className={labelClass}>{trans('Name')}</span>
                                <input
                                    value={tokenName}
                                    onChange={(e) => setTokenName(e.target.value)}
                                    className={fieldClass}
                                    autoComplete="off"
                                    maxLength={80}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            void makeToken();
                                        }
                                    }}
                                />
                                {tokenError ? (
                                    <span className="text-[12px]/4 text-status-down" role="alert">
                                        {tokenError}
                                    </span>
                                ) : null}
                            </label>
                        )}
                    </div>
                    <div className="flex justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                        <DashButton label={secret ? trans('Done') : trans('Cancel')} onClick={() => setNaming(false)} />
                        {!secret ? <DashButton variant="primary" label={trans('Make the token')} loading={making} disabled={!tokenName.trim()} onClick={() => void makeToken()} /> : null}
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
