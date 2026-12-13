/** resources/js/components/machines/SiteTraffic.vue */
import { LoaderCircle } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { Series } from '@/ui/components/machines/TimeSeriesChart';
import TimeSeriesChart from '@/ui/components/machines/TimeSeriesChart';
import type { TrafficChange } from '@/ui/components/machines/TrafficTimingDialog';
import TrafficTimingDialog from '@/ui/components/machines/TrafficTimingDialog';
import { appButtonClasses } from '@/ui/lib/appButton';
import { describe, errorMessage } from '@/ui/lib/errors';
import { fixed } from '@/ui/lib/formatting';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { themeColour } from '@/ui/lib/themeColour';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';
import machinesRoutes from '@/ui/routes/workspace/machines';
import sitesRoutes from '@/ui/routes/workspace/machines/sites';

/** A site the machine's own web servers serve (or a log file set by hand). */
export type ExistingSite = {
    server: string;
    names: string[];
    logs: string[];
    configs: string[];
    timed: boolean;
    shared: boolean;
    copy: boolean;
    container?: string | null;
    /** Containers it sends requests to (Traefik's labels). */
    apps?: string[];
    catchAll?: boolean;
    /** Why nothing is counted: its config writes no log, or one ServerOS can't read. */
    unlogged?: 'off' | 'elsewhere' | null;
    editable?: boolean;
    manual?: boolean;
    /** ServerOS can start, stop or time this site's log. */
    canChange?: boolean;
    update?: string | null;
};

export type SiteTrafficState = {
    site: string;
    domain: string | null;
    collecting: boolean;
    blocked: string | null;
    existing?: ExistingSite | null;
};

type Point = {
    ts: number;
    requests: number | null;
    s2xx: number | null;
    s3xx: number | null;
    s4xx: number | null;
    s5xx: number | null;
    bytes: number | null;
    p50: number | null;
    p95: number | null;
    visitors: number | null;
};

type Ranked = { name: string; requests: number; share: number };

const ranges = ['1h', '24h', '7d', '30d'] as const;
type Range = (typeof ranges)[number];

type Report = SiteTrafficState & {
    range: Range;
    step: number;
    hasData: boolean;
    summary: {
        requests: number;
        status: Record<'2xx' | '3xx' | '4xx' | '5xx', number>;
        errorRate: number | null;
        clientErrorRate: number | null;
        bytes: number;
        p50: number | null;
        p95: number | null;
        visitors: number;
    };
    series: Point[];
    paths: Ranked[];
    referrers: Ranked[];
};

type Props = {
    machineId: number;
    machineName: string;
    app: string;
    state: SiteTrafficState;
    canManage: boolean;
    onChanged?: () => void;
};

function compact(value: number): string {
    if (value >= 1e9) return `${fixed(value / 1e9, 1)}B`;
    if (value >= 1e6) return `${fixed(value / 1e6, 1)}M`;
    if (value >= 1e4) return `${Math.round(value / 1e3)}k`;
    if (value >= 1e3) return `${fixed(value / 1e3, 1)}k`;

    return String(Math.round(value));
}

function bytes(value: number): string {
    if (value >= 1e12) return `${fixed(value / 1e12, 2)} TB`;
    if (value >= 1e9) return `${fixed(value / 1e9, 2)} GB`;
    if (value >= 1e6) return `${fixed(value / 1e6, 1)} MB`;
    if (value >= 1e3) return `${Math.round(value / 1e3)} kB`;

    return `${Math.round(value)} B`;
}

function ms(value: number | null): string {
    if (value === null) return '—';
    if (value >= 1000) return `${fixed(value / 1000, 2)} s`;

    return `${value < 10 ? fixed(value, 1) : Math.round(value)} ms`;
}

function percent(value: number | null): string {
    if (value === null) return '—';
    const p = value * 100;
    if (p === 0) return '0%';
    if (p < 0.1) return '<0.1%';

    return `${p < 10 ? fixed(p, 1) : Math.round(p)}%`;
}

const share = (part: number | null, whole: number | null): number | null => (part === null || whole === null || whole === 0 ? null : part / whole);

const output = (log: string) => log === '/dev/stdout' || log === '/dev/stderr';

export default function SiteTraffic({ machineId, machineName, app, state, canManage, onChanged }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;

    const existing = state.existing ?? null;
    // Sites of the machine's own web server only have times when their log
    // format records them.
    const timed = existing?.timed ?? true;
    const [timing, setTiming] = useState(false);
    const [timingAsked, setTimingAsked] = useState(false);
    const [change, setChange] = useState<TrafficChange>('timing');
    const label = (() => {
        if (!existing) return state.domain ?? '';
        if (existing.shared) return existing.logs[0] ?? state.site;
        if (existing.catchAll) return trans('All other hosts');

        return state.domain ?? trans('Default site');
    })();
    const unlogged = existing?.unlogged ?? null;
    /** Where the web server runs, in words: "Caddy", "nginx in web". */
    const where = !existing
        ? ''
        : existing.container
          ? trans(':server in :container', {
                server: existing.server,
                container: existing.container,
            })
          : existing.server;
    const url = onWorkspace(
        existing
            ? sitesRoutes.traffic({
                  workspace: slug,
                  machine: machineId,
                  site: state.site,
              })
            : appsRoutes.traffic({
                  workspace: slug,
                  machine: machineId,
                  service: app,
              }),
    ).url;

    const [range, setRange] = useState<Range>('24h');
    const [report, setReport] = useState<Report | null>(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const controller = useRef<AbortController | null>(null);
    const refresh = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    const ready = (state.domain !== null || existing !== null) && state.blocked === null && state.collecting && unlogged === null;

    const latest = useRef({ ready, url, range });
    useEffect(() => {
        latest.current = { ready, url, range };
    });

    async function load(quiet = false): Promise<void> {
        const now = latest.current;
        if (!now.ready) return;
        controller.current?.abort();
        const own = new AbortController();
        controller.current = own;
        if (!quiet) setLoading(true);
        clearTimeout(refresh.current);

        try {
            const response = await fetch(`${now.url}?range=${now.range}`, {
                credentials: 'same-origin',
                headers: { Accept: 'application/json' },
                signal: own.signal,
            });
            const body = await response.json().catch(() => ({}));
            if (own.signal.aborted) return;
            if (!response.ok) throw new Error(describe(response.status, body));
            setReport(body as Report);
            setError(null);
        } catch (e) {
            if ((e as Error).name === 'AbortError') return;
            setError(errorMessage(e));
        } finally {
            if (controller.current === own) setLoading(false);
        }
        // Pick up each new minute promptly when watching the last hour.
        refresh.current = setTimeout(() => void load(true), now.range === '1h' ? 15_000 : 60_000);
    }

    const start = useEffectEvent(() => void load());

    useEffect(() => {
        const first = setTimeout(start, 0);

        return () => {
            clearTimeout(first);
            controller.current?.abort();
            clearTimeout(refresh.current);
        };
    }, []);

    useWatch(range, () => void load());
    useWatch(url, () => {
        setReport(null);
        void load();
    });
    useWatch(ready, (now) => {
        if (now) void load();
    });

    const spans: Record<Range, string> = {
        '1h': trans('in the last hour'),
        '24h': trans('in the last 24 hours'),
        '7d': trans('in the last 7 days'),
        '30d': trans('in the last 30 days'),
    };
    const per =
        (
            {
                60: trans('per minute'),
                900: trans('per 15 minutes'),
                3600: trans('per hour'),
                21600: trans('per 6 hours'),
            } as Record<number, string>
        )[report?.step ?? 900] ?? '';

    const series = report?.series ?? [];
    const timestamps = series.map((p) => p.ts);

    const charts = (() => {
        const points = series;
        const blue = themeColour('--ds-chart', '#60A5FA');
        const amber = themeColour('--ds-amber', '#FBBF24');
        const red = themeColour('--ds-red', '#F87171');

        const requests: Series[] = [
            {
                label: trans('All'),
                color: blue,
                values: points.map((p) => p.requests),
            },
            {
                label: '4xx',
                color: amber,
                values: points.map((p) => p.s4xx),
            },
            {
                label: '5xx',
                color: red,
                values: points.map((p) => p.s5xx),
            },
        ];
        const errors: Series[] = [
            {
                label: '4xx',
                color: amber,
                values: points.map((p) => share(p.s4xx, p.requests)),
            },
            {
                label: '5xx',
                color: red,
                values: points.map((p) => share(p.s5xx, p.requests)),
            },
        ];
        const bandwidth: Series[] = [
            {
                label: trans('Sent'),
                color: '#A78BFA',
                values: points.map((p) => p.bytes),
            },
        ];
        const times: Series[] = [
            {
                label: 'p50',
                color: '#34D399',
                values: points.map((p) => p.p50),
            },
            {
                label: 'p95',
                color: blue,
                values: points.map((p) => p.p95),
            },
        ];

        return { requests, errors, bandwidth, timing: times };
    })();

    const tiles = (() => {
        if (!report?.summary) return [];
        const s = report.summary;
        const rate = s.errorRate ?? 0;

        return [
            {
                label: trans('Requests'),
                value: compact(s.requests),
                note: spans[report.range],
                tone: '',
            },
            {
                label: trans('Error rate'),
                value: percent(s.errorRate),
                note: trans(':count server errors (5xx)', {
                    count: compact(s.status['5xx']),
                }),
                tone: rate >= 0.05 ? 'text-(--ds-red)' : rate >= 0.01 ? 'text-(--ds-amber)' : '',
            },
            {
                label: trans('Bandwidth'),
                value: bytes(s.bytes),
                note: trans('sent to visitors'),
                tone: '',
            },
            timed
                ? {
                      label: trans('Response time'),
                      value: ms(s.p95),
                      note: trans('p95, median :value', { value: ms(s.p50) }),
                      tone: '',
                  }
                : {
                      label: trans('Response time'),
                      value: trans('Not recorded'),
                      note: trans('not in this log’s format'),
                      // Words, not a number: smaller, so they fit the tile.
                      tone: 'text-[18px]/9 text-(--ds-text-muted)',
                  },
            {
                label: trans('Visitors'),
                value: compact(s.visitors),
                note: trans('unique per day'),
                tone: '',
            },
        ];
    })();

    const tables = [
        {
            key: 'paths',
            title: trans('Top pages'),
            column: trans('Path'),
            empty: trans('No pages counted yet.'),
            rows: report?.paths ?? [],
            mono: true,
        },
        {
            key: 'referrers',
            title: trans('Top referrers'),
            column: trans('Site'),
            empty: trans('No visits came from other sites.'),
            rows: report?.referrers ?? [],
            mono: false,
        },
    ];

    const settingsUrl = onWorkspace(
        machinesRoutes.settings({
            workspace: slug,
            machine: machineId,
        }),
    ).url;
    const files = existing?.logs.join(', ') ?? '';
    const fromOutput = !!existing?.container && existing.logs.length > 0 && existing.logs.every(output);
    const changeable = canManage && existing !== null && (existing.canChange ?? ((existing.editable ?? true) && !existing.unlogged));
    const canFix = changeable && !!existing && ['nginx', 'Apache'].includes(existing.server) && !existing.timed && !existing.copy && !existing.unlogged;
    const canStart = changeable && unlogged === 'off' && !existing?.copy;
    const canUndo = changeable && !!existing?.copy && !existing.manual;

    /** How to turn its log on by hand, when ServerOS won't change its config. */
    const byHand = (() => {
        if (!existing) return '';
        if (existing.server === 'Caddy') return trans('Add a log directive to this site in its Caddyfile. Logs to the container’s output are read too.');
        if (existing.server === 'Traefik') return trans('Start Traefik with --accesslog=true and --accesslog.format=json. Logs to the container’s output are read too.');

        return trans('Take out access_log off for this site in its config. Logs to the container’s output are read too.');
    })();

    function openChange(mode: TrafficChange): void {
        setChange(mode);
        setTiming(true);
    }

    function recorded(): void {
        if (change === 'timing') setTimingAsked(true);
        onChanged?.();
    }

    const box = 'ds-tile flex flex-col items-center gap-1 px-5 py-10 text-center text-[13px]/5';

    function body() {
        if (!state.domain && !existing) {
            return (
                <div className={box}>
                    <p className="font-medium">{trans('This app has no domain')}</p>
                    <p className="max-w-md text-(--ds-text-muted)">{trans('Traffic is counted for sites the proxy serves. Give the app a domain to see its visits here.')}</p>
                </div>
            );
        }
        if (state.blocked) {
            return (
                <div className={box}>
                    <p className="font-medium">{trans('Traffic isn’t available here')}</p>
                    <p className="max-w-md text-(--ds-text-muted)">{state.blocked}</p>
                </div>
            );
        }
        if (!state.collecting) {
            return (
                <div className={box}>
                    <p className="font-medium">{trans(':name doesn’t count traffic', { name: machineName })}</p>
                    <p className="max-w-md text-(--ds-text-muted)">
                        {existing
                            ? trans(
                                  'Turn on Traffic in the machine’s settings to count visits from the access logs your web server already writes. ServerOS only reads them, and visitor IPs never leave the machine.',
                              )
                            : trans('Turn on Traffic in the machine’s settings to count visits from the proxy’s access logs. Visitor IPs never leave the machine.')}
                    </p>
                    {canManage ? (
                        <Link href={settingsUrl} className="mt-2 font-medium text-(--ds-text) underline-offset-4 hover:underline">
                            {trans('Open machine settings')}
                        </Link>
                    ) : null}
                </div>
            );
        }
        if (unlogged) {
            return (
                <div className={box}>
                    <p className="font-medium">{trans('This site isn’t logged')}</p>
                    <p className="max-w-md text-(--ds-text-muted)">
                        {unlogged === 'off'
                            ? trans(':server writes no access log for this site, so there are no visits to count.', { server: where })
                            : trans('This site’s log goes to syslog or the journal, which ServerOS can’t read. Point it at a file to count its visits.')}{' '}
                        {unlogged === 'off' && !canStart ? (existing?.update ? existing.update : existing?.container ? byHand : '') : null}
                    </p>
                    {canStart ? (
                        <button type="button" className={appButtonClasses('secondary', 'md', 'mt-2')} onClick={() => openChange('add')}>
                            {trans('Start logging this site')}
                        </button>
                    ) : null}
                </div>
            );
        }
        if (error && !report) {
            return (
                <div className="ds-tile px-5 py-10 text-center text-[13px]/5 text-(--ds-red)" role="alert">
                    {error}
                </div>
            );
        }
        if (!report) {
            return (
                <div className="ds-tile flex items-center justify-center gap-2 px-5 py-10 text-[13px]/5 text-(--ds-text-muted)">
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    {trans('Loading traffic…')}
                </div>
            );
        }
        if (!report.hasData) {
            return (
                <div className={box}>
                    <p className="font-medium">{trans('No visits yet')}</p>
                    <p className="max-w-md text-(--ds-text-muted)">{trans('Traffic shows up within a couple of minutes of the first visit.')}</p>
                </div>
            );
        }

        return (
            <>
                {existing?.shared ? (
                    <section className="ds-tile flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between" aria-label={trans('Counted together')}>
                        <div className="flex min-w-0 flex-col gap-0.5 text-[13px]/5">
                            <h3 className="font-medium">{trans('Counted together')}</h3>
                            <p className="text-(--ds-text-muted)">
                                {trans(':count sites write :file, and its lines don’t say which site a request was for, so they’re counted as one: :names.', {
                                    count: String(existing.names.length),
                                    file: existing.logs[0] ?? '',
                                    names: existing.names.join(', '),
                                })}
                            </p>
                        </div>
                        {canFix ? (
                            <button type="button" className={appButtonClasses('secondary', 'md', 'self-start sm:self-center')} onClick={() => openChange('timing')}>
                                {trans('Count them apart')}
                            </button>
                        ) : null}
                    </section>
                ) : null}

                <ul className="grid grid-cols-2 gap-4 lg:grid-cols-5" aria-label={trans('Summary')}>
                    {tiles.map((tile) => (
                        <li key={tile.label} className="ds-tile flex min-w-0 flex-col gap-1 px-5 py-4 last:max-lg:col-span-2">
                            <span className="text-[13px] text-(--ds-text-muted)">{tile.label}</span>
                            <span className={cn('truncate font-medium tabular-nums', tile.tone.includes('text-[18px]') ? '' : 'text-[28px]/9', tile.tone)}>{tile.value}</span>
                            <span className="truncate text-xs text-(--ds-text-faint)">{tile.note}</span>
                        </li>
                    ))}
                </ul>

                <div className="grid gap-4 lg:grid-cols-2">
                    <TimeSeriesChart title={trans('Requests :per', { per })} timestamps={timestamps} series={charts.requests} format={compact} />
                    <TimeSeriesChart title={trans('Error rate')} timestamps={timestamps} series={charts.errors} format={percent} minMax={0.01} max={1} />
                    <TimeSeriesChart title={trans('Bandwidth :per', { per })} timestamps={timestamps} series={charts.bandwidth} format={bytes} minMax={1000} />
                    {timed ? (
                        <TimeSeriesChart title={trans('Response time')} timestamps={timestamps} series={charts.timing} format={ms} minMax={10} />
                    ) : (
                        <section className="ds-tile flex min-h-48 min-w-0 flex-col gap-3 p-4" aria-label={trans('Response time')}>
                            <h3 className="text-[13px]/5 font-medium text-(--ds-text-muted)">{trans('Response time')}</h3>
                            <div className="flex flex-1 flex-col items-center justify-center gap-1 px-4 text-center text-[13px]/5">
                                <p className="font-medium">{trans('Not recorded')}</p>
                                <p className="max-w-sm text-(--ds-text-muted)">
                                    {timingAsked
                                        ? trans('Response times show up here for new visits within a couple of minutes.')
                                        : trans('This site’s access log doesn’t say how long requests took. ServerOS can add a copy of the log that does, and shows you every line first.')}
                                </p>
                                {canFix && !timingAsked ? (
                                    <button type="button" className={appButtonClasses('secondary', 'md', 'mt-2')} onClick={() => openChange('timing')}>
                                        {trans('Record response times')}
                                    </button>
                                ) : null}
                            </div>
                        </section>
                    )}
                </div>

                <div className="grid gap-4 lg:grid-cols-2">
                    {tables.map((table) => (
                        <section key={table.key} className="ds-tile min-w-0 overflow-hidden" aria-label={table.title}>
                            <h3 className="px-4 pt-3 pb-2 text-[13px]/5 font-medium text-(--ds-text-muted)">{table.title}</h3>
                            <table className="w-full table-fixed border-collapse text-left text-[13px]/5">
                                <thead>
                                    <tr className="text-[12px]/4 text-(--ds-text-faint)">
                                        <th className="py-2 pr-3 pl-4 font-normal">{table.column}</th>
                                        <th className="w-24 border-l border-(--ds-divider) px-3 text-right font-normal">{trans('Requests')}</th>
                                        <th className="w-20 border-l border-(--ds-divider) pr-4 pl-3 text-right font-normal">{trans('Share')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {table.rows.map((row) => (
                                        <tr key={row.name} className="border-t border-(--ds-divider)">
                                            <td className="relative py-2 pr-3 pl-4">
                                                <span
                                                    className="absolute inset-y-1 left-1 rounded-sm bg-(--ds-blue)/10"
                                                    style={{
                                                        width: `calc(${Math.max(1, row.share * 100)}% - 0.25rem)`,
                                                    }}
                                                    aria-hidden="true"
                                                />
                                                <span className={cn('relative block truncate', table.mono && 'font-ui-mono text-[12px]')} title={row.name}>
                                                    {row.name}
                                                </span>
                                            </td>
                                            <td className="px-3 text-right tabular-nums">{compact(row.requests)}</td>
                                            <td className="pr-4 pl-3 text-right text-(--ds-text-muted) tabular-nums">{percent(row.share)}</td>
                                        </tr>
                                    ))}
                                    {table.rows.length === 0 ? (
                                        <tr className="border-t border-(--ds-divider)">
                                            <td colSpan={3} className="px-4 py-6 text-center text-(--ds-text-faint)">
                                                {table.empty}
                                            </td>
                                        </tr>
                                    ) : null}
                                </tbody>
                            </table>
                        </section>
                    ))}
                </div>

                {existing ? (
                    <p className="text-xs text-(--ds-text-faint)">
                        {existing.copy
                            ? trans(
                                  'Counted on :name from a log ServerOS added to :server’s config. Visitor IPs and user agents never leave the machine, and pages are shown without their query strings.',
                                  { name: machineName, server: where },
                              )
                            : fromOutput
                              ? trans(
                                    'Counted on :name from the output of the container :container, which ServerOS only reads. Visitor IPs and user agents never leave the machine, and pages are shown without their query strings.',
                                    {
                                        name: machineName,
                                        container: existing.container ?? '',
                                    },
                                )
                              : trans(
                                    'Counted on :name from :files, which ServerOS only reads. Visitor IPs and user agents never leave the machine, and pages are shown without their query strings.',
                                    { name: machineName, files },
                                )}{' '}
                        {canUndo ? (
                            <button type="button" className="cursor-pointer text-(--ds-text-muted) underline underline-offset-2 hover:text-(--ds-text)" onClick={() => openChange('remove')}>
                                {trans('Take ServerOS’s lines out')}
                            </button>
                        ) : null}
                    </p>
                ) : (
                    <p className="text-xs text-(--ds-text-faint)">
                        {trans('Counted on :name from the proxy’s access logs. Visitor IPs and user agents never leave the machine, and pages are shown without their query strings.', {
                            name: machineName,
                        })}
                    </p>
                )}
            </>
        );
    }

    return (
        <div className="flex flex-col gap-5">
            <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-baseline gap-2">
                    <h2 className="text-[15px] font-medium">{trans('Traffic')}</h2>
                    {label ? (
                        <span className={cn('truncate text-(--ds-text-faint)', existing?.catchAll ? 'text-[13px]' : 'font-ui-mono text-[12px]')} title={label}>
                            {label}
                        </span>
                    ) : null}
                </div>
                <div className="flex items-center gap-3">
                    {loading && report ? <LoaderCircle className="size-3.5 animate-spin text-(--ds-text-faint)" aria-hidden="true" /> : null}
                    {ready ? (
                        <div className="ds-segments ds-segments--sm" role="group" aria-label={trans('Time range')}>
                            {ranges.map((option) => (
                                <button key={option} type="button" className="cursor-pointer" aria-pressed={range === option} onClick={() => setRange(option)}>
                                    {option}
                                </button>
                            ))}
                        </div>
                    ) : null}
                </div>
            </div>

            {ready && error && report ? (
                <p className="text-[13px]/5 text-(--ds-red)" role="alert">
                    {error}
                </p>
            ) : null}

            {body()}

            {canFix || canStart || canUndo ? (
                <TrafficTimingDialog open={timing} onOpenChange={setTiming} machineId={machineId} site={state.site} label={label} mode={change} server={where} onApplied={recorded} />
            ) : null}
        </div>
    );
}
