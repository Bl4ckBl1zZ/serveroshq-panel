/** resources/js/pages/status/Show.vue */
import { ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { localTime, maintenanceWhen, startsIn, timeAgo } from '@/ui/components/status/status';
import type { ComponentStatus, StatusComponent, StatusReport } from '@/ui/components/status/status';
import { describe, errorMessage } from '@/ui/lib/errors';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

type Props = {
    status: StatusReport;
    statusBrand: { name: string; logoUrl: string | null };
    pageTitle: string | null;
    private: boolean;
    jsonUrl: string;
    subscribeUrl: string | null;
    feedUrl: string | null;
    poweredByUrl: string;
    meta: Record<string, string> | null;
};

type Row = { kind: 'service'; key: string; component: StatusComponent } | { kind: 'group'; key: string; name: string; components: StatusComponent[] };

const DAYS = 30;

const rank: Record<ComponentStatus, number> = {
    operational: 0,
    unknown: 1,
    degraded: 2,
    down: 3,
};

function worst(statuses: ComponentStatus[]): ComponentStatus {
    return statuses.reduce<ComponentStatus>((acc, s) => (rank[s] > rank[acc] ? s : acc), 'operational');
}

function uptime(values: (number | null)[]): number | null {
    const known = values.filter((v): v is number => v !== null);

    return known.length ? known.reduce((sum, v) => sum + v, 0) / known.length : null;
}

function percent(value: number | null): string {
    if (value === null) return trans('No data yet');

    const shown = value >= 99.995 ? '100' : value.toFixed(3).replace(/\.?0+$/, '');

    return trans(':value% uptime', { value: shown });
}

function tone(value: number | null): string {
    if (value === null) return 'is-empty';
    if (value >= 99.9) return 'is-up';
    if (value >= 95) return 'is-degraded';

    return 'is-down';
}

function duration(seconds: number): string {
    if (seconds < 60) return trans(':count seconds', { count: String(seconds) });
    if (seconds < 3600) {
        const m = Math.floor(seconds / 60);

        return `${m} ${m === 1 ? trans('minute') : trans('minutes')}`;
    }
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);

    return `${h} h${m ? ` ${m} min` : ''}`;
}

function whenAt(iso: string): string {
    return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Date.now() for the relative times; only effects and timers call it. */
function clockNow(): number {
    return Date.now();
}

export default function Show({ status, statusBrand, pageTitle, private: isPrivate, jsonUrl, subscribeUrl, feedUrl, poweredByUrl }: Props) {
    // Dates and "ago" times follow the viewer's clock and time zone, so they render in the browser.
    const mounted = useMounted();
    const [now, setNow] = useState(0);

    const word: Record<ComponentStatus, string> = {
        operational: trans('Operational'),
        degraded: trans('Degraded'),
        down: trans('Down'),
        unknown: trans('Not reporting'),
    };

    const dayOffset = Math.max(0, status.days.length - DAYS);
    const days = status.days.slice(dayOffset);

    function bars(components: StatusComponent[]): (number | null)[] {
        return days.map((_, i) => {
            const values = components.map((c) => c.uptime?.days[dayOffset + i] ?? null).filter((v): v is number => v !== null);

            return values.length ? Math.min(...values) : null;
        });
    }

    function dayLabel(index: number, value: number | null): string | undefined {
        if (!mounted) return undefined;
        const date = new Date(`${days[index]}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

        return value === null ? trans(':date: no data', { date }) : `${date}: ${value}%`;
    }

    const range = (() => {
        if (!mounted) return '';
        const format = (day: string | undefined) => (day ? new Date(`${day}T00:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : '');
        const from = format(days[0]);
        const to = format(days[days.length - 1]);

        return from === to ? from : `${from} – ${to}`;
    })();

    const rows: Row[] = status.sections.flatMap((section, index): Row[] =>
        section.name
            ? [{ kind: 'group', key: `group-${index}`, name: section.name, components: section.components }]
            : section.components.map((component) => ({ kind: 'service', key: component.key, component })),
    );

    const [opened, setOpened] = useState<Record<string, boolean>>({});
    function toggle(key: string): void {
        setOpened({ ...opened, [key]: !opened[key] });
    }

    const overall = status.overall.status;
    const affected = status.sections
        .flatMap((s) => s.components)
        .filter((c) => c.status === 'down' || c.status === 'degraded')
        .map((c) => c.label);
    const bannerText = (() => {
        const notice = status.notice;
        if (notice?.kind === 'maintenance' && notice.until)
            return (
                (notice.reason ? `${notice.reason.replace(/\.$/, '')}. ` : `${trans('Planned maintenance.')} `) +
                trans('Expected to finish by :time.', { time: mounted ? localTime(notice.until) : '' })
            );
        if (notice) return notice.text;
        const open = status.notices?.find((n) => !n.resolvedAt);
        if (open) return open.title;
        if (overall === 'operational') return trans('We’re not aware of any issues affecting our systems.');
        if (affected.length) return trans('Having trouble: :names.', { names: affected.join(', ') });

        return trans('Some services aren’t reporting right now.');
    })();

    const [subscribing, setSubscribing] = useState(false);
    const [email, setEmail] = useState('');
    const [subscribeState, setSubscribeState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
    const [subscribeMessage, setSubscribeMessage] = useState('');

    async function subscribe(): Promise<void> {
        if (!subscribeUrl || subscribeState === 'sending') return;
        setSubscribeState('sending');
        try {
            const response = await fetch(subscribeUrl, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
                },
                body: JSON.stringify({ email }),
            });
            const json = await response.json().catch(() => ({}));
            setSubscribeState(response.ok ? 'sent' : 'failed');
            setSubscribeMessage(response.ok ? trans('Check your inbox for a link to confirm.') : describe(response.status, json));
        } catch (cause) {
            setSubscribeState('failed');
            setSubscribeMessage(errorMessage(cause));
        }
    }

    const noticeStates: Record<string, string> = {
        investigating: trans('Investigating'),
        identified: trans('Identified'),
        monitoring: trans('Monitoring'),
        resolved: trans('Resolved'),
    };
    const noticeImpacts: Record<string, string> = {
        degraded: trans('Degraded performance'),
        partial: trans('Partial outage'),
        major: trans('Major outage'),
    };
    function noticeDot(notice: { impact: string; resolvedAt: string | null }): string {
        if (notice.resolvedAt) return 'is-operational';
        return notice.impact === 'degraded' ? 'is-degraded' : 'is-down';
    }

    const [history, setHistory] = useState(false);

    function when(iso: string): string {
        return mounted ? whenAt(iso) : '';
    }

    useEffect(() => {
        const start = setTimeout(() => setNow(clockNow()));
        const tick = setInterval(() => setNow(clockNow()), 15000);
        const reload = setInterval(() => router.reload({ only: ['status'] }), 30000);

        return () => {
            clearTimeout(start);
            clearInterval(tick);
            clearInterval(reload);
        };
    }, []);

    const updated = now ? timeAgo(status.checkedAt) : '';

    function componentLine(component: StatusComponent, nested: boolean) {
        const values = bars([component]);

        return (
            <>
                <div className="flex h-7 items-center gap-2">
                    <span className={cn('dot', `is-${component.status}`)} title={word[component.status]} />
                    <span className="min-w-0 truncate text-[14px]/5 font-medium text-(--sp-strong)">{component.label}</span>
                    <span className={cn('shrink-0 text-[13px]/5', `word is-${component.status}`)}>{word[component.status]}</span>
                    {component.responseMs ? (
                        <span className="text-[13px]/5 text-(--sp-muted) tabular-nums" title={trans('Last response time')}>
                            {component.responseMs} ms
                        </span>
                    ) : null}
                    <span className="ml-auto shrink-0 text-[14px]/5 text-(--sp-muted)">{component.uptime ? percent(uptime(values)) : nested ? '' : word[component.status]}</span>
                </div>
                {component.uptime && days.length ? (
                    <div className="bars mt-1" role="img" aria-label={percent(uptime(values))}>
                        {values.map((value, i) => (
                            <span key={days[i]} className={tone(value)} title={dayLabel(i, value)} />
                        ))}
                    </div>
                ) : null}
            </>
        );
    }

    return (
        <>
            <Head title={pageTitle || status.title} />

            <div className="status-page min-h-screen font-ui antialiased">
                <main className="mx-auto flex max-w-[702px] flex-col px-4 pt-10 pb-16 sm:pt-12">
                    <header className="flex items-center justify-between gap-4">
                        <div className="flex min-w-0 items-center gap-3">
                            {statusBrand.logoUrl ? <img src={statusBrand.logoUrl} alt="" className="size-8 shrink-0 rounded-md object-cover" /> : null}
                            <h1 className="truncate text-[22px]/7 font-semibold tracking-[-0.02em]">{status.title}</h1>
                        </div>
                        <div className="flex shrink-0 items-center gap-3">
                            <p className={cn('text-[13px]/5 text-(--sp-muted)', subscribeUrl && 'hidden sm:block')}>{trans('Updated :updated', { updated })}</p>
                            {subscribeUrl ? (
                                <button
                                    type="button"
                                    className="ghost-button cursor-pointer rounded-md px-2.5 py-1 text-[13px]/5 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--sp-focus)"
                                    aria-expanded={subscribing}
                                    aria-controls="get-updates"
                                    onClick={() => setSubscribing(!subscribing)}
                                >
                                    {trans('Get updates')}
                                </button>
                            ) : null}
                        </div>
                    </header>

                    {subscribeUrl && subscribing ? (
                        <section id="get-updates" className="card mt-4 rounded-lg p-px">
                            <div className="rounded-[7px] bg-(--sp-card) px-4 py-3.5">
                                {subscribeState === 'sent' ? (
                                    <p className="text-[14px]/5" role="status">
                                        {subscribeMessage}
                                    </p>
                                ) : (
                                    <form
                                        className="flex flex-wrap items-center gap-2"
                                        onSubmit={(e) => {
                                            e.preventDefault();
                                            void subscribe();
                                        }}
                                    >
                                        <label htmlFor="subscribe-email" className="sr-only">
                                            {trans('Email address')}
                                        </label>
                                        <input
                                            id="subscribe-email"
                                            value={email}
                                            onChange={(e) => setEmail(e.target.value)}
                                            type="email"
                                            required
                                            autoComplete="email"
                                            placeholder={trans('you@example.com')}
                                            className="h-8 min-w-0 grow basis-52 rounded-md border-[0.5px] border-(--sp-edge) bg-transparent px-2.5 text-[14px] text-(--sp-text) outline-none placeholder:text-(--sp-muted) focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--sp-focus)"
                                        />
                                        <button
                                            type="submit"
                                            className="ghost-button h-8 cursor-pointer rounded-md px-3 text-[13px]/5 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--sp-focus) disabled:opacity-60"
                                            disabled={subscribeState === 'sending'}
                                        >
                                            {trans('Email me updates')}
                                        </button>
                                        {feedUrl ? (
                                            <a href={feedUrl} className="ml-auto text-[13px]/5 text-(--sp-muted) underline-offset-2 hover:underline">
                                                {trans('Feed')}
                                            </a>
                                        ) : null}
                                        {subscribeState === 'failed' ? (
                                            <p className="w-full text-[13px]/5 text-(--sp-down)" role="alert">
                                                {subscribeMessage}
                                            </p>
                                        ) : null}
                                    </form>
                                )}
                                {subscribeState !== 'sent' ? (
                                    <p className="mt-2 text-[12px]/4 text-(--sp-muted)">
                                        {trans('We’ll email you when something goes wrong and when it’s fixed. Every email has a link to stop them.')}
                                    </p>
                                ) : null}
                            </div>
                        </section>
                    ) : null}
                    {status.description ? <p className="mt-2 text-[14px]/5 text-pretty text-(--sp-muted)">{status.description}</p> : null}
                    {isPrivate ? <p className="mt-2 text-[13px]/5 text-(--sp-muted)">{trans('Only members of :name can see this page.', { name: statusBrand.name })}</p> : null}

                    <section className={cn('banner mt-6 rounded-lg p-px', `is-${overall}`)} aria-live="polite">
                        <div className="overflow-hidden rounded-[7px] bg-(--sp-card)">
                            <div className="banner-head flex items-center gap-2 px-4 py-3.5">
                                <svg viewBox="2 2 16 16" className="banner-icon size-4 shrink-0" aria-hidden="true">
                                    {overall === 'operational' ? (
                                        <path d="M10 2C5.589 2 2 5.589 2 10s3.589 8 8 8 8-3.589 8-8-3.589-8-8-8Zm3.843 5.708-4.25 5.5a.75.75 0 0 1-1.151.043l-2.25-2.5a.75.75 0 1 1 1.116-1.004l1.648 1.832 3.701-4.789a.75.75 0 1 1 1.187.918Z" />
                                    ) : (
                                        <path d="M10 2C5.589 2 2 5.589 2 10s3.589 8 8 8 8-3.589 8-8-3.589-8-8-8Zm-.75 4.5a.75.75 0 0 1 1.5 0v4a.75.75 0 0 1-1.5 0v-4ZM10 14.5a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z" />
                                    )}
                                </svg>
                                <h2 className="text-[16px]/6 font-medium tracking-[-0.0125em]">{overall === 'operational' ? trans('We’re fully operational') : status.overall.label}</h2>
                            </div>
                            <p className="px-4 py-4 text-[14px]/5 whitespace-pre-line">{bannerText}</p>
                        </div>
                    </section>

                    {status.notices?.length ? (
                        <section className="card mt-6 rounded-lg p-px" aria-labelledby="recent-incidents">
                            <div className="rounded-[7px] bg-(--sp-card)">
                                <h2 id="recent-incidents" className="border-b border-(--sp-line) px-4 py-3.5 text-[16px]/6 font-medium tracking-[-0.0125em]">
                                    {trans('Incidents')}
                                </h2>
                                {status.notices.map((notice, index) => (
                                    <article key={notice.id} className={cn('px-4 py-4', index > 0 && 'border-t-[0.5px] border-(--sp-line)')}>
                                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                            <span className={cn('dot', noticeDot(notice))} aria-hidden="true" />
                                            <h3 className="text-[14px]/5 font-medium text-(--sp-strong)">{notice.title}</h3>
                                            <span className="text-[13px]/5 text-(--sp-muted)">
                                                {notice.resolvedAt ? noticeStates.resolved : noticeImpacts[notice.impact]}
                                                {notice.machine ? ` · ${notice.machine}` : null}
                                            </span>
                                        </div>
                                        <ol className="mt-3 grid gap-3">
                                            {notice.updates.map((entry, i) => (
                                                <li key={i} className="grid gap-0.5 text-[13px]/5 sm:grid-cols-[7.5rem_1fr] sm:gap-4">
                                                    <span className="font-medium text-(--sp-strong)">{noticeStates[entry.state] ?? entry.state}</span>
                                                    <div>
                                                        <p className="whitespace-pre-line text-(--sp-text)">{entry.message}</p>
                                                        <time className="text-[12px]/4 text-(--sp-muted)" dateTime={entry.at}>
                                                            {when(entry.at)}
                                                        </time>
                                                    </div>
                                                </li>
                                            ))}
                                        </ol>
                                    </article>
                                ))}
                            </div>
                        </section>
                    ) : null}

                    {status.upcoming?.length ? (
                        <section className="card mt-6 rounded-lg p-px" aria-labelledby="upcoming-maintenance">
                            <div className="rounded-[7px] bg-(--sp-card)">
                                <div className="flex items-center gap-2 border-b border-(--sp-line) px-4 py-3.5">
                                    <span className="dot is-degraded" aria-hidden="true" />
                                    <h2 id="upcoming-maintenance" className="text-[16px]/6 font-medium tracking-[-0.0125em]">
                                        {trans('Upcoming maintenance')}
                                    </h2>
                                </div>
                                <ul>
                                    {status.upcoming.map((window, index) => (
                                        <li
                                            key={window.startsAt + index}
                                            className={cn('flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-3', index > 0 && 'border-t-[0.5px] border-(--sp-line)')}
                                        >
                                            <span className="text-[14px]/5 font-medium text-(--sp-strong)">
                                                {window.reason || trans('Planned maintenance')}
                                                {window.machine ? (
                                                    <>
                                                        {' '}
                                                        <span className="font-normal text-(--sp-muted)">· {window.machine}</span>
                                                    </>
                                                ) : null}
                                            </span>
                                            <span className="ml-auto text-[13px]/5 text-(--sp-muted)">{now ? startsIn(window.startsAt, now) : ''}</span>
                                            <span className="basis-full text-[13px]/5 text-(--sp-muted)">{mounted ? maintenanceWhen(window.startsAt, window.endsAt) : ''}</span>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        </section>
                    ) : null}

                    <section className="card mt-6 rounded-lg p-px" aria-labelledby="system-status">
                        <div className="rounded-[7px] bg-(--sp-card)">
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-(--sp-line) px-4 py-3.5">
                                <h2 id="system-status" className="text-[16px]/6 font-medium tracking-[-0.0125em]">
                                    {trans('System status')}
                                </h2>
                                <span className="text-[14px]/5 font-medium text-(--sp-muted)">{range}</span>
                                {status.uptimePercent !== null ? (
                                    <span className="ml-auto text-[14px]/5 text-(--sp-muted)">
                                        {percent(status.uptimePercent)}, {trans('90 days')}
                                    </span>
                                ) : null}
                            </div>

                            {rows.length ? (
                                <ul>
                                    {rows.map((row, index) => (
                                        <li key={row.key} className={cn(index > 0 && 'border-t-[0.5px] border-(--sp-line)')}>
                                            {row.kind === 'service' ? (
                                                <div className="px-4 py-3">
                                                    {componentLine(row.component, false)}
                                                </div>
                                            ) : (
                                                <>
                                                    <div className="px-4 py-3">
                                                        <div className="flex h-7 items-center gap-2">
                                                            <span
                                                                className={cn('dot', `is-${worst(row.components.map((c) => c.status))}`)}
                                                                title={word[worst(row.components.map((c) => c.status))]}
                                                            />
                                                            <span className="min-w-0 truncate text-[14px]/5 font-medium text-(--sp-strong)">{row.name}</span>
                                                            <button
                                                                type="button"
                                                                className="flex cursor-pointer items-center gap-0.5 rounded text-[14px]/5 text-(--sp-muted) hover:text-(--sp-strong) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--sp-focus)"
                                                                aria-expanded={!!opened[row.key]}
                                                                aria-controls={`${row.key}-list`}
                                                                onClick={() => toggle(row.key)}
                                                            >
                                                                {row.components.length === 1 ? trans('1 component') : trans(':count components', { count: String(row.components.length) })}
                                                                <ChevronRight className={cn('size-3.5 transition-transform', opened[row.key] && 'rotate-90')} aria-hidden="true" />
                                                            </button>
                                                            <span className="ml-auto shrink-0 text-[14px]/5 text-(--sp-muted)">{percent(uptime(bars(row.components)))}</span>
                                                        </div>
                                                        {days.length ? (
                                                            <div className="bars mt-1" role="img" aria-label={percent(uptime(bars(row.components)))}>
                                                                {bars(row.components).map((value, i) => (
                                                                    <span key={days[i]} className={tone(value)} title={dayLabel(i, value)} />
                                                                ))}
                                                            </div>
                                                        ) : null}
                                                    </div>
                                                    <ul id={`${row.key}-list`} className="border-t-[0.5px] border-(--sp-line) bg-(--sp-sunken)" hidden={!opened[row.key]}>
                                                        {row.components.map((component, ci) => (
                                                            <li key={component.key} className={cn('py-3 pr-4 pl-8', ci > 0 && 'border-t-[0.5px] border-(--sp-line)')}>
                                                                {componentLine(component, true)}
                                                            </li>
                                                        ))}
                                                    </ul>
                                                </>
                                            )}
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p className="px-4 py-10 text-center text-[14px]/5 text-(--sp-muted)">{trans('Nothing is listed on this page yet.')}</p>
                            )}
                        </div>
                    </section>

                    {status.incidents ? (
                        <div className="mt-6 flex flex-col items-center gap-4">
                            <button
                                type="button"
                                className="ghost-button flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[14px]/5 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--sp-focus)"
                                aria-expanded={history}
                                aria-controls="incident-history"
                                onClick={() => setHistory(!history)}
                            >
                                <svg viewBox="0 0 20 20" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                                    <rect x="3" y="4.5" width="14" height="12" rx="2" />
                                    <path d="M3 8.5h14M7 3v3M13 3v3" strokeLinecap="round" />
                                </svg>
                                {history ? trans('Hide history') : trans('View history')}
                            </button>
                            <section id="incident-history" className="card w-full rounded-lg p-px" aria-label={trans('Past 14 days')} hidden={!history}>
                                <div className="rounded-[7px] bg-(--sp-card)">
                                    <h2 className="border-b border-(--sp-line) px-4 py-3.5 text-[16px]/6 font-medium tracking-[-0.0125em]">{trans('Past 14 days')}</h2>
                                    {status.incidents.length ? (
                                        <ul>
                                            {status.incidents.map((incident, i) => (
                                                <li
                                                    key={i}
                                                    className={cn('flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-4 py-3 text-[14px]/5', i > 0 && 'border-t-[0.5px] border-(--sp-line)')}
                                                >
                                                    <span>
                                                        <span className="font-medium text-(--sp-strong)">{incident.label}</span>
                                                        <span className="text-(--sp-muted)">
                                                            {incident.resolvedAt ? ' ' + trans('was down for :duration', { duration: duration(incident.seconds) }) : ' ' + trans('is down')}
                                                        </span>
                                                    </span>
                                                    <span className={cn('text-[13px]/5 tabular-nums', incident.resolvedAt ? 'text-(--sp-muted)' : 'incident-open font-medium')}>
                                                        {incident.resolvedAt ? when(incident.startedAt) : trans('Since :when', { when: when(incident.startedAt) })}
                                                    </span>
                                                </li>
                                            ))}
                                        </ul>
                                    ) : (
                                        <p className="px-4 py-4 text-[14px]/5 text-(--sp-muted)">{trans('No downtime recorded.')}</p>
                                    )}
                                </div>
                            </section>
                        </div>
                    ) : null}

                    <footer className="mt-10 flex flex-col items-center gap-2 text-[14px]/5 text-(--sp-muted)">
                        <a href={poweredByUrl} className="hover:text-(--sp-strong)">
                            {trans('Powered by ServerOS')}
                        </a>
                        <a href={jsonUrl} className="text-[12px]/4 hover:text-(--sp-strong)">
                            JSON
                        </a>
                    </footer>
                </main>
            </div>
        </>
    );
}
