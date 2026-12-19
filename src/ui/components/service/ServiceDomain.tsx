/** resources/js/components/service/ServiceDomain.vue */
import { CircleAlert } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { CloudflareApp, CloudflareDomain } from '@/ui/components/integrations/cloudflare';
import { answerError, managedHere, sendJson } from '@/ui/components/integrations/cloudflare';
import type { ExistingSiteRow } from '@/ui/components/machines/ExistingSitesTraffic';
import type { ServiceApp, ServiceDomainInfo } from '@/ui/components/service/serviceTypes';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';
import { setting as purgeSetting } from '@/ui/routes/workspace/apps/purge';
import machinesRoutes from '@/ui/routes/workspace/machines';

type Props = {
    app: ServiceApp | ServiceDomainInfo | null;
    sites?: ExistingSiteRow[];
    serves?: boolean;
    ports: number[];
    workspaceSlug: string;
    machineId: number;
    canManage: boolean;
    online: boolean;
    cloudflare?: CloudflareApp | null;
    onChange?: () => void;
    onSite?: () => void;
    onCloudflare?: () => void;
};

type Check = { status: 'ready' | 'missing' | 'proxied' | 'elsewhere' };

export default function ServiceDomain({ app, sites, serves, ports, workspaceSlug, machineId, canManage, online, cloudflare, onChange, onSite, onCloudflare }: Props) {
    const domain = app?.domains[0] ?? null;
    const wildcard = !!domain && !!app?.domains.includes(`*.${domain}`);
    const others = (app?.domains ?? []).slice(1).filter((d) => !d.startsWith('*.'));
    const cloudflareDomains = (cloudflare?.domains ?? []).filter((entry) => entry.zone !== null);
    const cloudflareMain = cloudflareDomains.find((entry) => entry.hostname === domain) ?? null;
    const port = (() => {
        const list = app?.port ? [app.port] : ports;
        if (list.length === 0) return null;

        return list.length === 1 ? trans('Port :port', { port: String(list[0]) }) : trans('Ports :ports', { ports: list.slice(0, 3).join(', ') });
    })();
    const [dns, setDns] = useState<Check['status'] | null>(null);
    // A proxied switch flips at once, before Cloudflare answers.
    const [proxiedNow, setProxiedNow] = useState<Record<string, boolean>>({});
    useWatch(cloudflare, () => setProxiedNow({}));

    async function check(asked: string | null): Promise<void> {
        setDns(null);
        if (!asked || !app || !('site' in app)) return;
        try {
            const response = await fetch(
                onWorkspace(
                    machinesRoutes.domainCheck({
                        workspace: workspaceSlug,
                        machine: machineId,
                    }),
                ).url,
                {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
                    },
                    body: JSON.stringify({ domain: asked, wildcard: false }),
                },
            );
            if (response.ok && asked === latestDomain.current) {
                setDns(((await response.json()) as Check).status);
            }
        } catch {
            setDns(null);
        }
    }

    const latestDomain = useRef(domain);
    useEffect(() => {
        latestDomain.current = domain;
    });
    const first = useEffectEvent(() => void check(domain));
    useEffect(() => {
        const timer = setTimeout(first, 0);

        return () => clearTimeout(timer);
    }, []);
    useWatch(domain, (now) => void check(now));

    const notes = (() => {
        const site = app && 'site' in app ? app.site : null;
        if (!site) return '';
        const parts: string[] = [];
        const viaCloudflare = managedHere(cloudflareMain?.record ?? null);
        if (!viaCloudflare) {
            if (dns === 'ready') parts.push(trans('Points at this machine.'));
            else if (dns === 'proxied') parts.push(trans('Behind Cloudflare’s proxy.'));
            else if (dns === 'missing' || dns === 'elsewhere') parts.push(trans('Doesn’t point at this machine yet.'));
        }
        if (site.wwwRedirect && site.wwwName) {
            parts.push(trans(':www redirects here.', { www: String(site.wwwName) }));
        }
        if (wildcard) {
            parts.push(
                trans('Every subdomain too, *.:domain.', {
                    domain: String(domain),
                }),
            );
        }
        if (site.maintenance) parts.push(trans('The maintenance page is up.'));
        if (site.password) parts.push(trans('Behind a password.'));
        if (site.redirects.length) {
            parts.push(
                site.redirects.length === 1
                    ? trans('1 redirect.')
                    : trans(':count redirects.', {
                          count: String(site.redirects.length),
                      }),
            );
        }
        const job = site.job?.state;
        if (job === 'queued' || job === 'running') {
            parts.push(trans('Applying the last site change…'));
        } else if (job === 'failed' || job === 'stale') {
            parts.push(
                trans('The last site change didn’t apply: :reason', {
                    reason: site.job?.error || trans('the machine didn’t answer'),
                }),
            );
        }

        return parts.join(' ');
    })();

    const found = app || serves ? [] : (sites ?? []);

    const appArgs = {
        workspace: workspaceSlug,
        machine: machineId,
        service: app?.service ?? '',
    };
    const [cloudflareBusy, setCloudflareBusy] = useState<string | null>(null);

    function cloudflareLine(entry: CloudflareDomain): string {
        const record = entry.record;
        if (record && record.here && record.status === 'active') {
            return trans('DNS managed by Cloudflare · :type to :content', {
                type: record.type ?? '',
                content: record.content ?? '',
            });
        }
        if (record?.status === 'failed') return record.error ?? '';
        if (record && !record.here) {
            return trans('Cloudflare points it at :app on :machine', {
                app: record.app,
                machine: record.machine ?? '',
            });
        }

        return trans('In your Cloudflare account :account, not pointed by ServerOS yet', {
            account: entry.account ?? '',
        });
    }

    async function pointHere(entry: CloudflareDomain): Promise<void> {
        if (!app || cloudflareBusy) return;
        setCloudflareBusy(entry.hostname);
        const wildcardOf = entry.hostname.startsWith('*.');
        try {
            const answer = await sendJson(
                'POST',
                onWorkspace(
                    machinesRoutes.domainDns({
                        workspace: workspaceSlug,
                        machine: machineId,
                    }),
                ).url,
                {
                    domain: wildcardOf ? entry.hostname.slice(2) : entry.hostname,
                    wildcard: wildcardOf,
                    service: app.service,
                },
            );
            if (answer.ok) {
                toast.success(trans('Pointed :domain here.', { domain: entry.hostname }));
            } else {
                toast.error(answerError(answer, trans('Cloudflare didn’t take the change.')));
            }
        } catch {
            toast.error(trans('Cloudflare didn’t take the change.'));
        } finally {
            setCloudflareBusy(null);
            onCloudflare?.();
        }
    }

    function proxiedOf(entry: CloudflareDomain): boolean {
        return proxiedNow[entry.hostname] ?? entry.record?.proxied ?? false;
    }

    async function setProxied(entry: CloudflareDomain, proxied: boolean): Promise<void> {
        if (!entry.record || cloudflareBusy) return;
        setCloudflareBusy(entry.hostname);
        const put = (on: boolean) => setProxiedNow((now) => ({ ...now, [entry.hostname]: on }));
        put(proxied);
        try {
            const answer = await sendJson('PATCH', onWorkspace(appsRoutes.dns(appArgs)).url, { hostname: entry.hostname, proxied });
            if (!answer.ok) {
                put(!proxied);
                toast.error(answerError(answer, trans('Cloudflare didn’t take the change.')));
            }
        } catch {
            put(!proxied);
            toast.error(trans('Cloudflare didn’t take the change.'));
        } finally {
            setCloudflareBusy(null);
        }
    }

    const [purging, setPurging] = useState(false);

    async function purge(): Promise<void> {
        if (purging) return;
        setPurging(true);
        try {
            const answer = await sendJson<{ hosts: string[] }>('POST', onWorkspace(appsRoutes.purge(appArgs)).url);
            if (answer.ok) {
                toast.success(
                    answer.data.hosts.length === 1
                        ? trans('Purged Cloudflare’s cache for :host.', {
                              host: answer.data.hosts[0],
                          })
                        : trans('Purged Cloudflare’s cache for :count hostnames.', {
                              count: String(answer.data.hosts.length),
                          }),
                );
            } else {
                toast.error(answerError(answer, trans('Cloudflare didn’t purge the cache.')));
            }
        } catch {
            toast.error(trans('Cloudflare didn’t purge the cache.'));
        } finally {
            setPurging(false);
            onCloudflare?.();
        }
    }

    const [purgeAfterDeploy, setPurgeAfterDeployValue] = useState(cloudflare?.purgeAfterDeploy ?? false);
    useWatch(cloudflare?.purgeAfterDeploy, (value) => setPurgeAfterDeployValue(value ?? false));

    async function setPurgeAfterDeploy(on: boolean): Promise<void> {
        setPurgeAfterDeployValue(on);
        try {
            const answer = await sendJson('PUT', onWorkspace(purgeSetting(appArgs)).url, { on });
            if (!answer.ok) {
                setPurgeAfterDeployValue(!on);
                toast.error(answerError(answer, trans('Couldn’t save that.')));
            }
        } catch {
            setPurgeAfterDeployValue(!on);
            toast.error(trans('Couldn’t save that.'));
        }
    }

    const lastPurgeLine = (() => {
        const last = cloudflare?.lastPurge;
        if (!last) return trans('Purges this app’s hostnames once a deploy works.');
        if (last.error) {
            return trans('The last purge didn’t work: :reason', {
                reason: last.error,
            });
        }

        return last.auto
            ? trans('Last purged after a deploy, :when.', {
                  when: timeAgo(last.at),
              })
            : trans('Last purged by hand, :when.', { when: timeAgo(last.at) });
    })();

    const actions =
        app && canManage ? (
            <>
                {cloudflare?.canPurge ? <DashButton size="sm" label={trans('Purge cache')} loading={purging} onClick={() => void purge()} /> : null}
                {'canMove' in app ? <DashButton
                    size="sm"
                    label={domain ? trans('Edit domains') : trans('Add domain')}
                    disabled={!app.canMove || !online}
                    title={app.canMove ? undefined : trans('Upload the code again as a new version to change this.')}
                    onClick={() => onChange?.()}
                /> : null}
            </>
        ) : undefined;

    return (
        <DashTray icon="globe-fill" title={trans('Domain')} className="shrink-0" actions={actions}>
            <div className="flex flex-col gap-3 px-[18px] pt-3 pb-3.5">
                {app && domain ? (
                    <div className="flex items-center gap-2.5">
                        <FilledIcon name="globe-fill" className="shrink-0 text-fg-muted" />
                        <div className="flex min-w-0 flex-1 flex-col">
                            <span className="flex min-w-0 items-center gap-2">
                                <a
                                    href={`${app.https ? 'https' : 'http'}://${domain}`}
                                    target="_blank"
                                    rel="noopener"
                                    className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary hover:underline hover:underline-offset-4"
                                >
                                    {domain}
                                </a>
                                {app.https ? (
                                    <span className="flex h-[18px] shrink-0 items-center gap-1 rounded-[9px] bg-status-live/14 pr-[7px] pl-1.5 text-[11px]/3.5 font-medium text-status-live">
                                        <FilledIcon name="lock-fill" size={10} />
                                        {trans('HTTPS')}
                                    </span>
                                ) : null}
                            </span>
                            {canManage && notes ? (
                                <button
                                    type="button"
                                    className="cursor-pointer truncate text-left text-[12px]/4 tracking-[-0.005em] text-fg-muted hover:text-fg-tertiary"
                                    title={trans('Site settings')}
                                    onClick={() => onSite?.()}
                                >
                                    {notes}
                                </button>
                            ) : notes ? (
                                <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">{notes}</span>
                            ) : null}
                        </div>
                        {port ? <span className="shrink-0 font-ui-mono text-[12px]/4 text-fg-muted">{port}</span> : null}
                    </div>
                ) : null}

                {(app ? others : []).map((other) => (
                    <a
                        key={'other-' + other}
                        href={`${app?.https ? 'https' : 'http'}://${other}`}
                        target="_blank"
                        rel="noopener"
                        className="-mt-1 truncate pl-[26px] text-[12px]/4 tracking-[-0.005em] text-fg-tertiary hover:underline hover:underline-offset-4"
                    >
                        {other}
                    </a>
                ))}

                {cloudflareDomains.map((entry) => (
                    <div key={'cf-' + entry.hostname} className="-mt-1 flex items-center gap-2.5 pl-[26px]">
                        {entry.record?.status === 'failed' ? (
                            <CircleAlert className="size-3.5 shrink-0 text-status-pending" strokeWidth={2} aria-hidden="true" />
                        ) : (
                            <BrandLogo name="cloudflare" size={14} />
                        )}
                        <div className="flex min-w-0 flex-1 flex-col">
                            <span
                                className={cn('truncate text-[12px]/4 tracking-[-0.005em]', entry.record?.status === 'failed' ? 'text-status-pending' : 'text-fg-tertiary')}
                                title={cloudflareLine(entry)}
                            >
                                {entry.hostname === domain ? cloudflareLine(entry) : `${entry.hostname} · ${cloudflareLine(entry)}`}
                            </span>
                            {entry.record?.warning && managedHere(entry.record) ? (
                                <span className="truncate text-[12px]/4 text-fg-muted" title={entry.record.warning}>
                                    {entry.record.warning}
                                </span>
                            ) : null}
                        </div>
                        {canManage && app ? (
                            managedHere(entry.record) ? (
                                <label
                                    className="flex shrink-0 items-center gap-2 text-[12px]/4 text-fg-muted"
                                    title={
                                        entry.record?.forced
                                            ? trans('Records for a Cloudflare Tunnel have to be proxied.')
                                            : trans(
                                                  'Proxied hides this machine’s address, but the machine can’t get its own HTTPS certificate through it. Leave it off unless Cloudflare does HTTPS for you.',
                                              )
                                    }
                                >
                                    {trans('Proxied')}
                                    <DashSwitch
                                        size="sm"
                                        value={proxiedOf(entry)}
                                        disabled={entry.record?.forced || cloudflareBusy === entry.hostname}
                                        label={trans('Proxy :domain through Cloudflare', {
                                            domain: entry.hostname,
                                        })}
                                        onValueChange={(on) => void setProxied(entry, on)}
                                    />
                                </label>
                            ) : cloudflare?.canPoint ? (
                                <DashButton size="sm" label={trans('Point it here')} loading={cloudflareBusy === entry.hostname} onClick={() => void pointHere(entry)} />
                            ) : null
                        ) : null}
                    </div>
                ))}

                {app && canManage && cloudflare?.canPurge ? (
                    <div className="flex items-center gap-2.5 border-t-[0.5px] border-edge-tray-panel pt-3">
                        <FilledIcon name="update-fill" className="shrink-0 text-fg-muted" />
                        <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{trans('Purge Cloudflare’s cache after each deploy')}</span>
                            <span className={cn('truncate text-[12px]/4 tracking-[-0.005em]', cloudflare?.lastPurge?.error ? 'text-status-pending' : 'text-fg-muted')} title={lastPurgeLine} suppressHydrationWarning>
                                {lastPurgeLine}
                            </span>
                        </div>
                        <DashSwitch size="sm" value={purgeAfterDeploy} label={trans('Purge Cloudflare’s cache after each deploy')} onValueChange={(on) => void setPurgeAfterDeploy(on)} />
                    </div>
                ) : null}

                {found.map((site, index) => (
                    <div key={site.label} className="flex items-center gap-2.5">
                        <FilledIcon name="globe-fill" className="shrink-0 text-fg-muted" />
                        <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{site.label}</span>
                            {site.where ? <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">{site.where}</span> : null}
                        </div>
                        {index === 0 && port ? <span className="shrink-0 font-ui-mono text-[12px]/4 text-fg-muted">{port}</span> : null}
                    </div>
                ))}

                {!domain && found.length === 0 ? (
                    <div className="flex items-center gap-2.5">
                        <FilledIcon name="globe-fill" className="shrink-0 text-fg-faint" />
                        <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-muted">
                                {app ? trans('No domain yet') : serves ? trans('It’s the web server here') : trans('No domain found')}
                            </span>
                            <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-faint">
                                {app
                                    ? trans('It answers on its port on the machine until you add one.')
                                    : serves
                                      ? trans('The sites it serves are on the Traffic tab.')
                                      : trans('No web server on this machine sends a domain to it.')}
                            </span>
                        </div>
                        {port ? <span className="shrink-0 font-ui-mono text-[12px]/4 text-fg-muted">{port}</span> : null}
                    </div>
                ) : null}
            </div>
        </DashTray>
    );
}
