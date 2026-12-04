/** resources/js/pages/status/Embed.vue */
import { ArrowUpRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { maintenanceWhen, timeAgo } from '@/ui/components/status/status';
import type { ComponentStatus, StatusComponent, StatusReport } from '@/ui/components/status/status';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

type Props = {
    status: StatusReport;
    view: 'card' | 'bar';
    theme: 'light' | 'dark' | 'auto';
    pageUrl: string;
    poweredByUrl: string;
};

type Row = {
    key: string;
    label: string;
    status: ComponentStatus;
    components: StatusComponent[];
};

const rank: Record<ComponentStatus, number> = {
    operational: 0,
    unknown: 1,
    degraded: 2,
    down: 3,
};

function worst(components: StatusComponent[]): ComponentStatus {
    return components.reduce<ComponentStatus>((acc, c) => (rank[c.status] > rank[acc] ? c.status : acc), 'operational');
}

const MAX_ROWS = 8;
const DAYS = 30;

function uptime(values: (number | null)[] | null): string {
    const known = (values ?? []).filter((v): v is number => v !== null);
    if (!known.length) return '';
    const value = known.reduce((sum, v) => sum + v, 0) / known.length;

    return `${value >= 99.995 ? '100' : value.toFixed(2).replace(/\.?0+$/, '')}%`;
}

function tone(value: number | null): string {
    if (value === null) return 'is-empty';
    if (value >= 99.9) return 'is-up';
    if (value >= 95) return 'is-degraded';

    return 'is-down';
}

/** Date.now() for "Updated ..."; only effects and timers call it. */
function clockNow(): number {
    return Date.now();
}

export default function Embed({ status, view, theme, pageUrl, poweredByUrl }: Props) {
    const mounted = useMounted();
    const label: Record<ComponentStatus, string> = {
        operational: trans('Operational'),
        degraded: trans('Degraded'),
        down: trans('Down'),
        unknown: trans('Not reporting'),
    };

    const rows: Row[] = (() => {
        const all = status.sections.flatMap((s) => s.components);
        if (all.length <= MAX_ROWS) return all.map((c) => ({ key: c.key, label: c.label, status: c.status, components: [c] }));

        return status.sections.map((s, i) => ({
            key: s.name ?? `section-${i}`,
            label: s.name ?? trans('Other'),
            status: worst(s.components),
            components: s.components,
        }));
    })();

    const offset = Math.max(0, status.days.length - DAYS);

    function bars(row: Row): (number | null)[] | null {
        if (!row.components.some((c) => c.uptime)) return null;

        return status.days.slice(offset).map((_, i) => {
            const values = row.components.map((c) => c.uptime?.days[offset + i] ?? null).filter((v): v is number => v !== null);

            return values.length ? Math.min(...values) : null;
        });
    }

    const shown = rows.slice(0, MAX_ROWS);
    const more = rows.length - shown.length;

    const [now, setNow] = useState(0);
    const updated = now ? timeAgo(status.checkedAt) : '';

    const root = useRef<HTMLDivElement>(null);

    useEffect(() => {
        function postHeight(): void {
            if (!root.current || window.parent === window) return;
            window.parent.postMessage({ type: 'serveros:status-height', height: Math.ceil(root.current.getBoundingClientRect().height) }, '*');
        }

        document.documentElement.classList.remove('dark');
        const start = setTimeout(() => setNow(clockNow()));
        const tick = setInterval(() => setNow(clockNow()), 15000);
        const reload = setInterval(() => router.reload({ only: ['status'] }), 60000);
        const observer = new ResizeObserver(postHeight);
        if (root.current) observer.observe(root.current);
        postHeight();

        return () => {
            clearTimeout(start);
            clearInterval(tick);
            clearInterval(reload);
            observer.disconnect();
        };
    }, []);

    return (
        <>
            <Head title={status.title} />

            <div ref={root} className={cn('embed font-ui antialiased', `theme-${theme}`)} data-view={view}>
                {view === 'bar' ? (
                    <a
                        href={pageUrl}
                        target="_blank"
                        rel="noopener"
                        className="bar"
                        aria-label={trans(':title: :label. Open the status page', { title: String(status.title), label: String(status.overall.label) })}
                    >
                        <span className={cn('dot', `is-${status.overall.status}`)} />
                        <span className="bar-label">{status.overall.label}</span>
                        <span className="bar-title">{status.title}</span>
                        <ArrowUpRight className="arrow" strokeWidth={2} aria-hidden="true" />
                    </a>
                ) : (
                    <section className={cn('card', `is-${status.overall.status}`)} aria-label={status.title}>
                        <header className="head">
                            <span className={cn('dot', `is-${status.overall.status}`)} />
                            <h1 className="title">{status.overall.label}</h1>
                            <span className="head-name">{status.title}</span>
                        </header>

                        {status.notice ? (
                            <p className="notice">{status.notice.text}</p>
                        ) : status.upcoming?.length ? (
                            <p className="notice">
                                {trans('Maintenance planned: :when.', {
                                    when: mounted ? maintenanceWhen(status.upcoming[0].startsAt, status.upcoming[0].endsAt) : '',
                                })}
                            </p>
                        ) : null}

                        {shown.length ? (
                            <ul className="rows">
                                {shown.map((row) => {
                                    const values = bars(row);

                                    return (
                                        <li key={row.key} className="row">
                                            <div className="row-line">
                                                <span className={cn('dot', `is-${row.status}`)} />
                                                <span className="row-label">{row.label}</span>
                                                <span className={cn('row-word', `is-${row.status}`)}>{label[row.status]}</span>
                                                <span className="row-uptime">{uptime(values)}</span>
                                            </div>
                                            {values ? (
                                                <div className="days" aria-hidden="true">
                                                    {values.map((value, i) => (
                                                        <span key={i} className={tone(value)} />
                                                    ))}
                                                </div>
                                            ) : null}
                                        </li>
                                    );
                                })}
                                {more > 0 ? <li className="row more">{trans('And :more more on the status page', { more: String(more ?? '') })}</li> : null}
                            </ul>
                        ) : (
                            <p className="empty">{trans('Nothing is listed yet.')}</p>
                        )}

                        <footer className="foot">
                            <span>{trans('Updated :updated', { updated })}</span>
                            <span className="foot-links">
                                <a href={pageUrl} target="_blank" rel="noopener">
                                    {trans('Status page')}
                                </a>
                                <a href={poweredByUrl} target="_blank" rel="noopener">
                                    {trans('ServerOS')}
                                </a>
                            </span>
                        </footer>
                    </section>
                )}
            </div>
        </>
    );
}
