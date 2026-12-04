/**
 * Laravel Pulse's dashboard (resources/views/vendor/pulse/dashboard.blade.php in the
 * pulse-layout): the same cards as the Livewire ones, refreshed every 5 seconds.
 * Props: server/support/Pulse/Dashboard.ts.
 */
import { ArrowLeft, Bug, Cloud, Database, HardDrive, ListOrdered, Rocket, Server, ServerOff, Terminal, ArrowLeftRight, MousePointerClick } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import type { EChartsType } from 'echarts/core';
import { router, usePage, usePoll } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

type Readings = Record<string, number | null>;

type ServerRow = {
    slug: string;
    name: string;
    cpu_current: number;
    cpu: Readings;
    memory_current: number;
    memory_total: number;
    memory: Readings;
    storage: { directory: string; total: number; used: number }[];
    updated_at: number;
    updated_ago: string;
    recently_reported: boolean;
};

type ListCard<Row> = { orderBy: string; rows: Row[]; sampleRate: number; threshold: number | null };

type Props = {
    period: string;
    periodForHumans: string;
    servers: ServerRow[];
    usage: {
        usage: 'requests' | 'slow_requests' | 'jobs';
        users: { key: string; user: { name: string; extra: string; avatar: string }; count: number }[];
        sampleRate: number;
        threshold: number | null;
    };
    queues: { queues: Record<string, Record<string, Readings>>; showConnection: boolean; sampleRate: number };
    cache: { all: { hits: number; misses: number }; keys: { key: string; hits: number; misses: number }[]; sampleRate: number };
    slowQueries: ListCard<{ sql: string; location: string | null; slowest: number; count: number; threshold: number }>;
    exceptions: ListCard<{ class: string; location: string | null; latest: number; latest_ago: string; count: number }>;
    slowRequests: ListCard<{ method: string; uri: string; action: string; count: number; slowest: number; threshold: number }>;
    slowJobs: ListCard<{ job: string; slowest: number; count: number; threshold: number }>;
    slowOutgoingRequests: ListCard<{ method: string; uri: string; slowest: number; count: number; threshold: number }>;
};

const CARDS = ['servers', 'usage', 'queues', 'cache', 'slowQueries', 'exceptions', 'slowRequests', 'slowJobs', 'slowOutgoingRequests'];

const PERIODS: [string, string][] = [
    ['1_hour', '1h'],
    ['6_hours', '6h'],
    ['24_hours', '24h'],
    ['7_days', '7d'],
];

/** PHP number_format(). */
function numberFormat(value: number, decimals = 0): string {
    return value.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/** A count, scaled up when the recorder samples (`~` marks an estimate). */
function Sampled({ value, rate }: { value: number; rate: number }) {
    if (rate < 1) return <span title={`Sample rate: ${rate}, Raw value: ${numberFormat(value)}`}>~{numberFormat(value * (1 / rate))}</span>;
    return <>{numberFormat(value)}</>;
}

/** The servers card's friendlySize(). */
function friendlySize(mb: number, precision = 0): string {
    const round = (n: number) => String(Math.round(n * 10 ** precision) / 10 ** precision);
    if (mb >= 1024 * 1024) return round(mb / 1024 / 1024) + 'TB';
    if (mb >= 1024) return round(mb / 1024) + 'GB';
    return round(mb) + 'MB';
}

function details(threshold: number | null, period: string): string {
    return `${threshold === null ? '' : `${threshold}ms threshold, `}past ${period}`;
}

/** Change one card's query parameter (the default leaves the URL) and reload that card. */
function setParam(name: string, value: string, fallback: string, only: string): void {
    const url = new URL(window.location.href);
    if (value === fallback) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
    router.get(url.pathname + url.search, {}, { only: [only], preserveState: true, preserveScroll: true, replace: true });
}

function Card({ title, details: text, icon, actions, className, children }: { title: string; details?: string; icon: ReactNode; actions?: ReactNode; className?: string; children: ReactNode }) {
    return (
        <section className={cn('ds-tile flex min-w-0 flex-col p-4 sm:p-5', className)} aria-label={title}>
            <header className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <div className="flex min-w-0 items-center gap-2">
                    <span className="text-(--ds-text-faint) [&>svg]:size-4">{icon}</span>
                    <h2 className="truncate text-[15px] font-[550] text-(--ds-text)">{title}</h2>
                    {text ? <p className="truncate text-xs text-(--ds-text-faint)">{text}</p> : null}
                </div>
                {actions}
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </section>
    );
}

function NoResults() {
    return (
        <div className="flex h-full min-h-24 flex-col items-center justify-center p-4">
            <p className="text-sm text-(--ds-text-faint)">No results</p>
        </div>
    );
}

function Select({ label, value, options, onChange, id }: { label: string; value: string; options: Record<string, string>; onChange: (value: string) => void; id: string }) {
    return (
        <label htmlFor={id} className="flex items-center gap-2 text-xs text-(--ds-text-muted)">
            <span>{label}</span>
            <select
                id={id}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                className="rounded-lg border border-(--ds-border) bg-(--ds-field) px-2 py-1 text-[13px] text-(--ds-text-secondary)"
            >
                {Object.entries(options).map(([key, text]) => (
                    <option key={key} value={key}>
                        {text}
                    </option>
                ))}
            </select>
        </label>
    );
}

function SortBy({ id, value, options, param, fallback, only }: { id: string; value: string; options: Record<string, string>; param: string; fallback: string; only: string }) {
    return <Select id={id} label="Sort by" value={value} options={options} onChange={(v) => setParam(param, v, fallback, only)} />;
}

function Th({ children, right }: { children: ReactNode; right?: boolean }) {
    return <th className={cn('px-2 pb-2 text-xs font-medium tracking-wide text-(--ds-text-muted) uppercase', right ? 'text-right' : 'text-left')}>{children}</th>;
}

function Td({ children, numeric, className }: { children: ReactNode; numeric?: boolean; className?: string }) {
    return <td className={cn('px-2 py-2 align-top text-sm', numeric && 'text-right font-semibold whitespace-nowrap tabular-nums', className)}>{children}</td>;
}

function Slowest({ ms }: { ms: number }) {
    return (
        <>
            <strong>{numberFormat(ms) === '0' ? '<1' : numberFormat(ms)}</strong> ms
        </>
    );
}

function MethodBadge({ method }: { method: string }) {
    return <span className="rounded-md bg-(--ds-subtle) px-1.5 py-0.5 font-mono text-[11px] font-semibold text-(--ds-text-secondary)">{method}</span>;
}

/** A small line chart (Chart.js in PHP's cards, echarts here). */
function Spark({ series, max, className, label }: { series: { label: string; color: string; data: Readings }[]; max?: number; className?: string; label: string }) {
    const element = useRef<HTMLDivElement>(null);
    const chart = useRef<EChartsType | null>(null);
    const key = JSON.stringify([series, max]);
    const latest = useRef({ series, max });
    useEffect(() => {
        latest.current = { series, max };
    });

    useEffect(() => {
        let gone = false;
        let observer: ResizeObserver | null = null;
        void (async () => {
            const { echarts } = await import('@/ui/components/machines/lineCharts');
            if (gone || !element.current) return;
            chart.current = echarts.init(element.current, undefined, { renderer: 'svg' });
            observer = new ResizeObserver(() => chart.current?.resize());
            observer.observe(element.current);
            draw();
        })();
        return () => {
            gone = true;
            observer?.disconnect();
            chart.current?.dispose();
            chart.current = null;
        };
    }, []);

    function draw(): void {
        const { series: list, max: top } = latest.current;
        const labels = Object.keys(list[0]?.data ?? {});
        chart.current?.setOption(
            {
                animation: false,
                grid: { top: 2, right: 0, bottom: 0, left: 0 },
                xAxis: { type: 'category', data: labels, show: false, boundaryGap: false },
                yAxis: { type: 'value', min: 0, max: top === undefined || top <= 0 ? undefined : top, show: false },
                tooltip: { trigger: 'axis', confine: true, textStyle: { fontSize: 11 } },
                series: list.map((s) => ({ name: s.label, type: 'line', data: Object.values(s.data), showSymbol: false, connectNulls: false, lineStyle: { color: s.color, width: 2 }, itemStyle: { color: s.color } })),
            },
            { notMerge: true },
        );
    }

    useEffect(() => {
        draw();
    }, [key]);

    return <div ref={element} role="img" aria-label={label} className={cn('h-9 w-full rounded-md bg-(--ds-subtle)', className)} />;
}

// ---------------------------------------------------------------- cards

function Servers({ servers }: { servers: ServerRow[] }) {
    if (servers.length === 0) return null;
    return (
        <section aria-label="Servers" className="col-span-full overflow-x-auto pb-px">
            <div className="grid min-w-[56rem] grid-cols-[max-content_minmax(max-content,1fr)_max-content_minmax(min-content,2fr)_max-content_minmax(min-content,2fr)_minmax(max-content,1fr)] items-center gap-x-6 gap-y-2">
                <div />
                <div />
                <div className="text-xs font-bold text-(--ds-text-muted) uppercase">CPU</div>
                <div />
                <div className="text-xs font-bold text-(--ds-text-muted) uppercase">Memory</div>
                <div />
                <div className="text-xs font-bold text-(--ds-text-muted) uppercase">Storage</div>
                {servers.map((server) => {
                    const dim = server.recently_reported ? '' : 'opacity-25 animate-pulse';
                    return (
                        <div key={server.slug} className="contents">
                            <div className="flex w-5 justify-center" title={server.updated_ago}>
                                {server.recently_reported ? <span className="size-1 animate-pulse rounded-full bg-green-500" /> : <ServerOff className="size-4 text-red-500" aria-label="Not reporting" />}
                            </div>
                            <div className={cn('flex items-center gap-2', dim)}>
                                <Server className="size-5 text-(--ds-text-faint)" />
                                <span className="text-base font-bold text-(--ds-text-secondary)">{server.name}</span>
                            </div>
                            <div className={cn('w-14 text-xl font-bold whitespace-nowrap tabular-nums', dim)}>{server.cpu_current}%</div>
                            <div className={dim}>
                                <Spark label={`${server.name} CPU`} max={100} className="max-w-xs min-w-20" series={[{ label: 'CPU', color: '#9333ea', data: server.cpu }]} />
                            </div>
                            <div className={cn('w-36 whitespace-nowrap tabular-nums', dim)}>
                                <span className="text-xl font-bold">{friendlySize(server.memory_current, 1)}</span>
                                <span className="text-sm font-medium text-(--ds-text-muted)"> / {friendlySize(server.memory_total, 1)}</span>
                            </div>
                            <div className={dim}>
                                <Spark label={`${server.name} memory`} max={server.memory_total} className="max-w-xs min-w-20" series={[{ label: 'Memory', color: '#9333ea', data: server.memory }]} />
                            </div>
                            <div className={cn('flex items-center gap-6', dim)}>
                                {server.storage.map((disk) => {
                                    const share = disk.total > 0 ? Math.min(100, (disk.used / disk.total) * 100) : 0;
                                    return (
                                        <div key={disk.directory} className="flex items-center gap-2" title={`${disk.directory}: ${friendlySize(disk.used)} / ${friendlySize(disk.total)}`}>
                                            <span className="size-8 rounded-full" style={{ background: `conic-gradient(#9333ea ${share}%, var(--ds-subtle) 0)` }} aria-hidden="true" />
                                            <div className="text-xs whitespace-nowrap">
                                                <div className="flex items-center gap-1 font-medium text-(--ds-text-secondary)">
                                                    <HardDrive className="size-3" />
                                                    {disk.directory}
                                                </div>
                                                <div className="text-(--ds-text-muted) tabular-nums">
                                                    {friendlySize(disk.used)} / {friendlySize(disk.total)}
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    );
                })}
            </div>
        </section>
    );
}

function Usage({ card, period }: { card: Props['usage']; period: string }) {
    return (
        <Card
            title="Application Usage"
            details={card.usage === 'slow_requests' ? details(card.threshold, period) : `past ${period}`}
            icon={<MousePointerClick />}
            className="lg:col-span-4 lg:row-span-2"
            actions={
                <Select
                    id="select-usage-by"
                    label="Top 10 users"
                    value={card.usage}
                    options={{ requests: 'making requests', slow_requests: 'experiencing slow endpoints', jobs: 'dispatching jobs' }}
                    onChange={(value) => setParam('usage', value, 'requests', 'usage')}
                />
            }
        >
            {card.users.length === 0 ? (
                <NoResults />
            ) : (
                <ul className="grid grid-cols-1 gap-2">
                    {card.users.map((row) => (
                        <li key={row.key} className="flex items-center justify-between gap-3 rounded-lg bg-(--ds-subtle) px-3 py-2">
                            <div className="flex min-w-0 items-center gap-3">
                                <img src={row.user.avatar} alt="" loading="lazy" className="size-8 shrink-0 rounded-full" />
                                <div className="min-w-0">
                                    <p className="truncate text-sm font-medium text-(--ds-text)">{row.user.name}</p>
                                    <p className="truncate text-xs text-(--ds-text-muted)">{row.user.extra}</p>
                                </div>
                            </div>
                            <span className="text-sm font-bold tabular-nums">
                                <Sampled value={row.count} rate={card.sampleRate} />
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </Card>
    );
}

const QUEUE_SERIES: { key: string; label: string; color: string }[] = [
    { key: 'queued', label: 'Queued', color: 'rgba(107,114,128,0.5)' },
    { key: 'processing', label: 'Processing', color: 'rgba(147,51,234,0.5)' },
    { key: 'processed', label: 'Processed', color: '#9333ea' },
    { key: 'released', label: 'Released', color: '#eab308' },
    { key: 'failed', label: 'Failed', color: '#e11d48' },
];

function Queues({ card, period }: { card: Props['queues']; period: string }) {
    const entries = Object.entries(card.queues);
    return (
        <Card
            title="Queues"
            details={`past ${period}`}
            icon={<ListOrdered />}
            className="lg:col-span-4"
            actions={
                <div className="flex flex-wrap gap-3">
                    {QUEUE_SERIES.map((s) => (
                        <span key={s.key} className="flex items-center gap-1.5 text-xs font-medium text-(--ds-text-muted)">
                            <span className="h-0.5 w-3 rounded-full" style={{ backgroundColor: s.color }} />
                            {s.label}
                        </span>
                    ))}
                </div>
            }
        >
            {entries.length === 0 ? (
                <NoResults />
            ) : (
                <div className="grid gap-3">
                    {entries.map(([queue, readings]) => {
                        const highest = Math.max(0, ...Object.values(readings).flatMap((r) => Object.values(r).filter((v): v is number => v !== null)));
                        const scale = 1 / card.sampleRate;
                        return (
                            <div key={queue}>
                                <h3 className="font-bold text-(--ds-text-secondary)">{card.showConnection ? queue : queue.slice(queue.indexOf(':') + 1)}</h3>
                                <div className="relative mt-3">
                                    <span className="absolute -top-2 left-0 z-10 rounded bg-purple-500 px-1 text-xs leading-4 font-bold text-white">
                                        <Sampled value={highest} rate={card.sampleRate} />
                                    </span>
                                    <Spark
                                        label={`${queue} jobs`}
                                        className="h-14"
                                        max={highest * scale}
                                        series={QUEUE_SERIES.map((s) => ({
                                            label: s.label,
                                            color: s.color,
                                            data: Object.fromEntries(Object.entries(readings[s.key] ?? {}).map(([k, v]) => [k, v === null ? null : v * scale])),
                                        }))}
                                    />
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </Card>
    );
}

function hitRate(hits: number, misses: number): string {
    return `${Math.trunc((hits / (hits + misses)) * 10000) / 100}%`;
}

function CacheCard({ card, period }: { card: Props['cache']; period: string }) {
    const { hits, misses } = card.all;
    return (
        <Card title="Cache" details={`past ${period}`} icon={<Rocket />} className="lg:col-span-4">
            {hits === 0 && misses === 0 ? (
                <NoResults />
            ) : (
                <div className="flex flex-col gap-6">
                    <div className="grid grid-cols-3 gap-3 text-center">
                        {[
                            ['Hits', <Sampled key="h" value={hits} rate={card.sampleRate} />],
                            ['Misses', <Sampled key="m" value={misses} rate={card.sampleRate} />],
                            ['Hit Rate', hitRate(hits, misses)],
                        ].map(([label, value]) => (
                            <div key={String(label)} className="flex flex-col justify-center rounded-lg bg-(--ds-subtle) px-1 py-3 @container">
                                <span className="text-xl font-bold tabular-nums">{value}</span>
                                <span className="text-xs font-bold text-(--ds-text-muted) uppercase">{label}</span>
                            </div>
                        ))}
                    </div>
                    <table className="w-full table-fixed">
                        <colgroup>
                            <col />
                            <col className="w-24" />
                            <col className="w-24" />
                            <col className="w-24" />
                        </colgroup>
                        <thead>
                            <tr>
                                <Th>Key</Th>
                                <Th right>Hits</Th>
                                <Th right>Misses</Th>
                                <Th right>Hit Rate</Th>
                            </tr>
                        </thead>
                        <tbody>
                            {card.keys.slice(0, 100).map((row) => (
                                <tr key={row.key}>
                                    <Td className="max-w-px">
                                        <code className="block truncate text-xs" title={row.key}>
                                            {row.key}
                                        </code>
                                    </Td>
                                    <Td numeric>
                                        <Sampled value={row.hits} rate={card.sampleRate} />
                                    </Td>
                                    <Td numeric>
                                        <Sampled value={row.misses} rate={card.sampleRate} />
                                    </Td>
                                    <Td numeric>{hitRate(row.hits, row.misses)}</Td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {card.keys.length > 100 ? <p className="text-center text-xs text-(--ds-text-faint)">Limited to 100 entries</p> : null}
                </div>
            )}
        </Card>
    );
}

function Limited({ count }: { count: number }) {
    return count > 100 ? <p className="mt-2 text-center text-xs text-(--ds-text-faint)">Limited to 100 entries</p> : null;
}

const SLOW_ORDER = { slowest: 'slowest', count: 'count' };

function SlowQueries({ card, period }: { card: Props['slowQueries']; period: string }) {
    return (
        <Card
            title="Slow Queries"
            details={details(card.threshold, period)}
            icon={<Database />}
            className="lg:col-span-8"
            actions={<SortBy id="select-slow-queries-order-by" value={card.orderBy} options={SLOW_ORDER} param="slow-queries" fallback="slowest" only="slowQueries" />}
        >
            {card.rows.length === 0 ? (
                <NoResults />
            ) : (
                <table className="w-full table-fixed">
                    <colgroup>
                        <col />
                        <col className="w-24" />
                        <col className="w-24" />
                    </colgroup>
                    <thead>
                        <tr>
                            <Th>Query</Th>
                            <Th right>Count</Th>
                            <Th right>Slowest</Th>
                        </tr>
                    </thead>
                    <tbody>
                        {card.rows.slice(0, 100).map((row, i) => (
                            <tr key={`${row.sql}${row.location}${i}`}>
                                <Td className="max-w-px">
                                    <div className="overflow-x-auto rounded-md bg-(--ds-subtle) px-3 py-2">
                                        <code className="block text-xs whitespace-nowrap">{row.sql}</code>
                                        {row.location ? <p className="mt-1 text-xs text-(--ds-text-muted)">{row.location}</p> : null}
                                        {card.threshold === null ? <p className="mt-1 text-xs text-(--ds-text-muted)">{row.threshold}ms threshold</p> : null}
                                    </div>
                                </Td>
                                <Td numeric>
                                    <Sampled value={row.count} rate={card.sampleRate} />
                                </Td>
                                <Td numeric>
                                    <Slowest ms={row.slowest} />
                                </Td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            <Limited count={card.rows.length} />
        </Card>
    );
}

function Exceptions({ card, period }: { card: Props['exceptions']; period: string }) {
    return (
        <Card
            title="Exceptions"
            details={`past ${period}`}
            icon={<Bug />}
            className="lg:col-span-6"
            actions={<SortBy id="select-exceptions-order-by" value={card.orderBy} options={{ count: 'count', latest: 'latest' }} param="exceptions" fallback="count" only="exceptions" />}
        >
            {card.rows.length === 0 ? (
                <NoResults />
            ) : (
                <table className="w-full table-fixed">
                    <colgroup>
                        <col />
                        <col className="w-24" />
                        <col className="w-24" />
                    </colgroup>
                    <thead>
                        <tr>
                            <Th>Type</Th>
                            <Th right>Latest</Th>
                            <Th right>Count</Th>
                        </tr>
                    </thead>
                    <tbody>
                        {card.rows.slice(0, 100).map((row) => (
                            <tr key={`${row.class}${row.location}`}>
                                <Td className="max-w-px">
                                    <code className="block truncate text-xs" title={row.class}>
                                        {row.class}
                                    </code>
                                    <p className="mt-1 truncate text-xs text-(--ds-text-muted)" title={row.location ?? ''}>
                                        {row.location}
                                    </p>
                                </Td>
                                <Td numeric>{row.latest_ago}</Td>
                                <Td numeric>
                                    <Sampled value={row.count} rate={card.sampleRate} />
                                </Td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            <Limited count={card.rows.length} />
        </Card>
    );
}

function SlowRequests({ card, period }: { card: Props['slowRequests']; period: string }) {
    return (
        <Card
            title="Slow Requests"
            details={details(card.threshold, period)}
            icon={<ArrowLeftRight />}
            className="lg:col-span-6"
            actions={<SortBy id="select-slow-requests-order-by" value={card.orderBy} options={SLOW_ORDER} param="slow-requests" fallback="slowest" only="slowRequests" />}
        >
            {card.rows.length === 0 ? (
                <NoResults />
            ) : (
                <table className="w-full table-fixed">
                    <colgroup>
                        <col className="w-24" />
                        <col />
                        <col className="w-24" />
                        <col className="w-24" />
                    </colgroup>
                    <thead>
                        <tr>
                            <Th>Method</Th>
                            <Th>Route</Th>
                            <Th right>Count</Th>
                            <Th right>Slowest</Th>
                        </tr>
                    </thead>
                    <tbody>
                        {card.rows.slice(0, 100).map((row) => (
                            <tr key={`${row.method}${row.uri}`}>
                                <Td>
                                    <MethodBadge method={row.method} />
                                </Td>
                                <Td className="max-w-px">
                                    <code className="block truncate text-xs" title={row.uri}>
                                        {row.uri}
                                    </code>
                                    <p className="truncate text-xs text-(--ds-text-muted)" title={row.action}>
                                        {row.action}
                                    </p>
                                    {card.threshold === null ? <p className="mt-1 text-xs text-(--ds-text-muted)">{row.threshold}ms threshold</p> : null}
                                </Td>
                                <Td numeric>
                                    <Sampled value={row.count} rate={card.sampleRate} />
                                </Td>
                                <Td numeric>
                                    <Slowest ms={row.slowest} />
                                </Td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            <Limited count={card.rows.length} />
        </Card>
    );
}

function SlowJobs({ card, period }: { card: Props['slowJobs']; period: string }) {
    return (
        <Card
            title="Slow Jobs"
            details={details(card.threshold, period)}
            icon={<Terminal />}
            className="lg:col-span-6"
            actions={<SortBy id="select-slow-jobs-order-by" value={card.orderBy} options={SLOW_ORDER} param="slow-jobs" fallback="slowest" only="slowJobs" />}
        >
            {card.rows.length === 0 ? (
                <NoResults />
            ) : (
                <table className="w-full table-fixed">
                    <colgroup>
                        <col />
                        <col className="w-24" />
                        <col className="w-24" />
                    </colgroup>
                    <thead>
                        <tr>
                            <Th>Job</Th>
                            <Th right>Count</Th>
                            <Th right>Slowest</Th>
                        </tr>
                    </thead>
                    <tbody>
                        {card.rows.slice(0, 100).map((row) => (
                            <tr key={row.job}>
                                <Td className="max-w-px">
                                    <code className="block truncate text-xs" title={row.job}>
                                        {row.job}
                                    </code>
                                    {card.threshold === null ? <p className="mt-1 text-xs text-(--ds-text-muted)">{row.threshold}ms threshold</p> : null}
                                </Td>
                                <Td numeric>
                                    <Sampled value={row.count} rate={card.sampleRate} />
                                </Td>
                                <Td numeric>
                                    <Slowest ms={row.slowest} />
                                </Td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            <Limited count={card.rows.length} />
        </Card>
    );
}

function SlowOutgoingRequests({ card, period }: { card: Props['slowOutgoingRequests']; period: string }) {
    return (
        <Card
            title="Slow Outgoing Requests"
            details={details(card.threshold, period)}
            icon={<Cloud />}
            className="lg:col-span-6"
            actions={<SortBy id="select-slow-outgoing-requests-order-by" value={card.orderBy} options={SLOW_ORDER} param="slow-outgoing-requests" fallback="slowest" only="slowOutgoingRequests" />}
        >
            {card.rows.length === 0 ? (
                <NoResults />
            ) : (
                <table className="w-full table-fixed">
                    <colgroup>
                        <col className="w-24" />
                        <col />
                        <col className="w-24" />
                        <col className="w-24" />
                    </colgroup>
                    <thead>
                        <tr>
                            <Th>Method</Th>
                            <Th>URI</Th>
                            <Th right>Count</Th>
                            <Th right>Slowest</Th>
                        </tr>
                    </thead>
                    <tbody>
                        {card.rows.slice(0, 100).map((row) => (
                            <tr key={`${row.method}${row.uri}`}>
                                <Td>
                                    <MethodBadge method={row.method} />
                                </Td>
                                <Td className="max-w-px">
                                    <code className="block truncate text-xs" title={row.uri}>
                                        {row.uri}
                                    </code>
                                    {card.threshold === null ? <p className="mt-1 text-xs text-(--ds-text-muted)">{row.threshold}ms threshold</p> : null}
                                </Td>
                                <Td numeric>
                                    <Sampled value={row.count} rate={card.sampleRate} />
                                </Td>
                                <Td numeric>
                                    <Slowest ms={row.slowest} />
                                </Td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            <Limited count={card.rows.length} />
        </Card>
    );
}

// ---------------------------------------------------------------- page

export default function Pulse(props: Props) {
    usePoll(5000, { only: CARDS });
    const page = usePage();
    const period = props.periodForHumans;
    // The layout's period links keep the other query parameters (request()->except('period')).
    const periodHref = (value: string) => {
        const params = new URLSearchParams(page.url.includes('?') ? page.url.slice(page.url.indexOf('?') + 1) : '');
        params.delete('period');
        if (value !== '1_hour') params.set('period', value);
        return `?${params.toString()}`;
    };

    return (
        <div className="min-h-screen bg-(--ds-frame) text-(--ds-text)">
            <title>Pulse · ServerOS admin</title>
            <header className="px-4 sm:px-5">
                <div className="container mx-auto border-b border-(--ds-divider) py-3 sm:py-4">
                    <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className="flex min-w-0 items-center gap-3">
                            {/* A full page load, as the Blade layout's link (Pulse is outside the admin layout). */}
                            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
                            <a href="/admin" className="flex items-center gap-2 text-(--ds-text-muted)" title="Back to the admin">
                                <ArrowLeft className="size-4" aria-hidden="true" />
                                <span className="text-[13px]">Admin</span>
                            </a>
                            <span className="h-[18px] w-px bg-(--ds-border)" aria-hidden="true" />
                            <img src="/images/landing/serveros-logo.svg" alt="" className="h-[18px] w-auto invert dark:invert-0" />
                            <h1 className="text-[17px] font-[550] text-(--ds-text)">Pulse</h1>
                        </div>
                        <nav className="ds-segments" aria-label="Period">
                            {PERIODS.map(([value, label]) => (
                                <a key={value} href={periodHref(value)} aria-current={props.period === value ? 'page' : undefined} className="px-2.5 py-1 text-[13px] font-medium">
                                    {label}
                                </a>
                            ))}
                        </nav>
                    </div>
                </div>
            </header>

            <main className="px-4 pt-6 pb-12 sm:px-6">
                <div className="container mx-auto grid grid-cols-1 gap-6 lg:grid-cols-12">
                    <Servers servers={props.servers} />
                    <Usage card={props.usage} period={period} />
                    <Queues card={props.queues} period={period} />
                    <CacheCard card={props.cache} period={period} />
                    <SlowQueries card={props.slowQueries} period={period} />
                    <Exceptions card={props.exceptions} period={period} />
                    <SlowRequests card={props.slowRequests} period={period} />
                    <SlowJobs card={props.slowJobs} period={period} />
                    <SlowOutgoingRequests card={props.slowOutgoingRequests} period={period} />
                </div>
            </main>
        </div>
    );
}

/** Its own page, like Pulse's Blade layout: no admin sidebar around it. */
Pulse.layout = [] as never[];
