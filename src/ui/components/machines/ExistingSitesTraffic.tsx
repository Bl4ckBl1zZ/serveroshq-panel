/** resources/js/components/machines/ExistingSitesTraffic.vue */
import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import type { SiteTrafficState } from '@/ui/components/machines/SiteTraffic';
import SiteTraffic from '@/ui/components/machines/SiteTraffic';
import TrafficFileDialog from '@/ui/components/machines/TrafficFileDialog';
import { appButtonClasses } from '@/ui/lib/appButton';
import { fixed } from '@/ui/lib/formatting';
import { trans } from '@/ui/lib/i18n';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';

export type ExistingSiteRow = SiteTrafficState & {
    label: string;
    where?: string;
    lastDay: {
        requests: number;
        errors: number;
        clientErrors: number;
        visitors: number;
    };
};

export type ExistingSitesTrafficProps = {
    /** The web server, on a web server's own page. */
    server: string | null;
    /** server: a web server's own sites; app: the sites in front of an app. */
    role?: 'server' | 'app';
    collecting: boolean;
    blocked: string | null;
    update?: string | null;
    canAddFile?: boolean;
    ports?: number[];
    sites: ExistingSiteRow[];
};

type Props = {
    machineId: number;
    machineName: string;
    serviceUrl: string;
    serviceName?: string;
    traffic: ExistingSitesTrafficProps;
    canManage: boolean;
};

function compact(value: number): string {
    if (value >= 1e9) return `${fixed(value / 1e9, 1)}B`;
    if (value >= 1e6) return `${fixed(value / 1e6, 1)}M`;
    if (value >= 1e4) return `${Math.round(value / 1e3)}k`;
    if (value >= 1e3) return `${fixed(value / 1e3, 1)}k`;

    return String(Math.round(value));
}

function rate(part: number, whole: number): string {
    if (whole === 0) return '—';
    const p = (part / whole) * 100;
    if (p === 0) return '0%';
    if (p < 0.1) return '<0.1%';

    return `${p < 10 ? fixed(p, 1) : Math.round(p)}%`;
}

/** The site's own log, not the copy ServerOS may have added. */
function ownLog(row: ExistingSiteRow): string {
    const site = row.existing;
    if (!site) return '—';
    if (site.unlogged) return '';
    const own = site.logs.find((log) => !log.startsWith('/var/log/serveros-traffic/')) ?? site.logs[0];

    return own ?? '—';
}

/** Its log is the container's output, not a file. */
function fromOutput(row: ExistingSiteRow): boolean {
    const logs = row.existing?.logs ?? [];

    return logs.length > 0 && logs.every((log) => log === '/dev/stdout' || log === '/dev/stderr');
}

function reload(): void {
    router.reload({ only: ['siteTraffic'] });
}

export default function ExistingSitesTraffic({ machineId, machineName, serviceUrl, serviceName, traffic, canManage }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();
    const role = traffic.role ?? 'server';
    const selectedKey = new URLSearchParams(page.url.split('?')[1] ?? '').get('site');
    // An app with one site in front of it shows that site, with no list.
    const only = role === 'app' && traffic.sites.length === 1 ? traffic.sites[0] : null;
    const selected = traffic.sites.find((s) => s.site === selectedKey) ?? only;
    const listUrl = `${serviceUrl}/traffic`;
    const server = traffic.server ?? trans('this service');
    const [adding, setAdding] = useState(false);

    function siteUrl(site: string): string {
        return `${listUrl}?site=${encodeURIComponent(site)}`;
    }

    function open(site: string): void {
        router.visit(siteUrl(site), { preserveScroll: true, preserveState: true });
    }

    /** What a site's second line says: its other names, or where it's set up. */
    function detail(row: ExistingSiteRow): string {
        const site = row.existing;
        if (!site) return '';
        const parts: string[] = [];
        if (role === 'app' && row.where) parts.push(row.where);
        if (site.shared) {
            parts.push(site.names.join(', '));
        } else if (site.catchAll) {
            parts.push(trans('Every host no other site answers'));
        } else if (site.names.length > 1) {
            parts.push(site.names.slice(1).join(', '));
        } else if (site.apps?.length) {
            parts.push(trans('Sends to :apps', { apps: site.apps.join(', ') }));
        } else if (parts.length === 0 && site.configs[0]?.startsWith('/')) {
            // Where it's set up, without the server's own folder.
            parts.push(site.configs[0].split('/').slice(-2).join('/'));
        }

        return parts.join(' · ');
    }

    const counted = traffic.sites.filter((s) => !s.existing?.unlogged);
    const unloggedCount = traffic.sites.length - counted.length;
    const title = role === 'app' ? trans('Sites that send requests to it') : trans('Sites in :server’s config', { server });

    const settingsUrl = onWorkspace(
        machinesRoutes.settings({
            workspace: page.props.workspace.slug,
            machine: machineId,
        }),
    ).url;

    if (selected) {
        return (
            <div className="flex flex-col gap-4">
                {!only ? (
                    <Link href={listUrl} preserveScroll className="flex w-fit items-center gap-1.5 text-[13px]/5 text-(--ds-text-muted) hover:text-(--ds-text)">
                        <ArrowLeft className="size-3.5" aria-hidden="true" />
                        {role === 'app' ? trans('All sites') : trans('All :server sites', { server })}
                    </Link>
                ) : null}
                <SiteTraffic key={selected.site} machineId={machineId} machineName={machineName} app={selected.site} state={selected} canManage={canManage} onChanged={reload} />
            </div>
        );
    }

    const box = 'ds-tile flex flex-col items-center gap-1 px-5 py-10 text-center text-[13px]/5';

    function body() {
        if (traffic.blocked) {
            return (
                <div className={box}>
                    <p className="font-medium">{trans('Traffic isn’t available here')}</p>
                    <p className="max-w-md text-(--ds-text-muted)">{traffic.blocked}</p>
                </div>
            );
        }
        if (traffic.update) {
            return (
                <div className={box}>
                    <p className="font-medium">{trans('Update the daemon to see this')}</p>
                    <p className="max-w-md text-(--ds-text-muted)">{traffic.update}</p>
                </div>
            );
        }
        if (!traffic.collecting) {
            return (
                <div className={box}>
                    <p className="font-medium">{trans(':name doesn’t count traffic', { name: machineName })}</p>
                    <p className="max-w-md text-(--ds-text-muted)">
                        {role === 'app'
                            ? trans(
                                  'Turn on Traffic in the machine’s settings to count visits from the access logs your web servers already write. ServerOS only reads them, and visitor IPs never leave the machine.',
                              )
                            : trans(
                                  'Turn on Traffic in the machine’s settings to count visits to :server’s sites from the access logs it already writes. ServerOS only reads them, and visitor IPs never leave the machine.',
                                  { server },
                              )}
                    </p>
                    {canManage ? (
                        <Link href={settingsUrl} className="mt-2 font-medium text-(--ds-text) underline-offset-4 hover:underline">
                            {trans('Open machine settings')}
                        </Link>
                    ) : null}
                </div>
            );
        }
        if (traffic.sites.length === 0 && role === 'app') {
            return (
                <div className={box}>
                    <p className="font-medium">{trans('No web server in front of it')}</p>
                    <p className="max-w-lg text-(--ds-text-muted)">
                        {traffic.ports?.length
                            ? trans(
                                  'ServerOS counts visits from the web server in front of an app, and none on :name sends requests to it. It may answer on port :port itself, or behind a load balancer elsewhere, where HTTPS hides each request from the machine.',
                                  {
                                      name: machineName,
                                      port: String(traffic.ports[0]),
                                  },
                              )
                            : trans('ServerOS counts visits from the web server in front of an app, and none on :name sends requests to it.', { name: machineName })}
                    </p>
                    <p className="max-w-lg text-(--ds-text-muted)">{trans('To see its visits, put the machine’s proxy in front of it with a domain, or count the access log it writes itself.')}</p>
                    {canManage && traffic.canAddFile ? (
                        <button type="button" className={appButtonClasses('secondary', 'md', 'mt-2')} onClick={() => setAdding(true)}>
                            {trans('Count its own log file')}
                        </button>
                    ) : null}
                </div>
            );
        }
        if (traffic.sites.length === 0) {
            return (
                <div className={box}>
                    <p className="font-medium">{trans('No sites to count')}</p>
                    <p className="max-w-md text-(--ds-text-muted)">{trans('ServerOS found no site in :server’s config. Sites show up here within a minute of being added.', { server })}</p>
                </div>
            );
        }

        return (
            <section className="ds-tile min-w-0 overflow-hidden" aria-label={trans('Sites')}>
                <table className="w-full table-fixed border-collapse text-left text-[13px]/5">
                    <thead>
                        <tr className="text-[12px]/4 text-(--ds-text-faint)">
                            <th className="py-2.5 pr-3 pl-4 font-normal">{trans('Site')}</th>
                            <th className="hidden w-[28%] border-l border-(--ds-divider) px-3 font-normal md:table-cell">{trans('Access log')}</th>
                            <th className="w-20 border-l border-(--ds-divider) px-3 text-right font-normal sm:w-24">{trans('Requests')}</th>
                            <th className="hidden w-24 border-l border-(--ds-divider) px-3 text-right font-normal sm:table-cell">{trans('Errors')}</th>
                            <th className="w-20 border-l border-(--ds-divider) px-3 text-right font-normal max-sm:pr-4 sm:w-24">{trans('Visitors')}</th>
                            <th className="hidden w-36 border-l border-(--ds-divider) pr-4 pl-3 font-normal lg:table-cell">{trans('Response times')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {traffic.sites.map((row) => (
                            <tr key={row.site} className="cursor-pointer border-t border-(--ds-divider) hover:bg-(--ds-hover)" onClick={() => open(row.site)}>
                                <td className="min-w-0 py-2.5 pr-3 pl-4">
                                    <Link
                                        href={siteUrl(row.site)}
                                        preserveScroll
                                        preserveState
                                        className="block truncate font-medium text-(--ds-text)"
                                        title={row.label}
                                        onClick={(event) => event.stopPropagation()}
                                    >
                                        {row.label}
                                    </Link>
                                    <span className="block truncate text-xs text-(--ds-text-faint)" title={detail(row)}>
                                        {detail(row) || ' '}
                                    </span>
                                </td>
                                <td className="hidden min-w-0 px-3 md:table-cell" title={row.existing?.logs.join(', ')}>
                                    {row.existing?.unlogged ? (
                                        <span className="text-(--ds-text-muted)">{trans('Not logged')}</span>
                                    ) : fromOutput(row) ? (
                                        <span className="text-(--ds-text-secondary)">{trans('Container output')}</span>
                                    ) : (
                                        // Cut from the left, so the file's name stays in view.
                                        <span className="block truncate text-left font-ui-mono text-[12px] text-(--ds-text-secondary) [direction:rtl]">{'‎' + ownLog(row)}</span>
                                    )}
                                </td>
                                {row.existing?.unlogged ? (
                                    <>
                                        <td className="px-3 text-right text-(--ds-text-faint) tabular-nums">—</td>
                                        <td className="hidden px-3 text-right text-(--ds-text-faint) tabular-nums sm:table-cell">—</td>
                                        <td className="px-3 text-right text-(--ds-text-faint) tabular-nums max-sm:pr-4">—</td>
                                        <td className="hidden pr-4 pl-3 text-(--ds-text-faint) lg:table-cell">—</td>
                                    </>
                                ) : (
                                    <>
                                        <td className="px-3 text-right tabular-nums">{compact(row.lastDay.requests)}</td>
                                        <td
                                            className={cn(
                                                'hidden px-3 text-right tabular-nums sm:table-cell',
                                                row.lastDay.requests > 0 && row.lastDay.errors / row.lastDay.requests >= 0.05 ? 'text-(--ds-red)' : 'text-(--ds-text-muted)',
                                            )}
                                        >
                                            {rate(row.lastDay.errors, row.lastDay.requests)}
                                        </td>
                                        <td className="px-3 text-right tabular-nums max-sm:pr-4">{compact(row.lastDay.visitors)}</td>
                                        <td className="hidden pr-4 pl-3 text-(--ds-text-muted) lg:table-cell">{row.existing?.timed ? trans('Recorded') : trans('Not recorded')}</td>
                                    </>
                                )}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </section>
        );
    }

    return (
        <div className="flex flex-col gap-5">
            <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-baseline gap-2">
                    <h2 className="text-[15px] font-medium">{trans('Traffic')}</h2>
                    {traffic.sites.length ? <span className="truncate text-[13px] text-(--ds-text-faint)">{title}</span> : null}
                </div>
                {traffic.collecting && counted.length ? <span className="text-xs text-(--ds-text-faint)">{trans('Last 24 hours')}</span> : null}
            </div>

            {body()}

            {traffic.collecting && traffic.sites.length ? (
                <p className="text-xs text-(--ds-text-faint)">
                    {trans('Counted on :name from the access logs already written, which ServerOS only reads. Errors are the share of server errors (5xx).', { name: machineName })}
                    {unloggedCount > 0
                        ? ' ' +
                          trans(unloggedCount === 1 ? 'One site writes no access log, so it has no numbers.' : ':count sites write no access log, so they have no numbers.', {
                              count: String(unloggedCount),
                          })
                        : null}
                </p>
            ) : null}

            {canManage && traffic.canAddFile ? <TrafficFileDialog open={adding} onOpenChange={setAdding} machineId={machineId} name={serviceName ?? ''} onAdded={reload} /> : null}
        </div>
    );
}
