/** resources/js/components/service/ServiceLogs.vue */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import chevron from '@/ui/components/dash/assets/chevron-small.svg';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { LogSummary } from '@/ui/components/service/serviceTypes';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { jobReason } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import servicesRoutes from '@/ui/routes/workspace/machines/services';

type Line = {
    id: number;
    at: number;
    level: string;
    stream: string;
    message: string;
};

type MachineJob = {
    state: string;
    result: Record<string, unknown> | null;
    error: { message?: string; next_step?: string } | null;
} | null;

type Props = {
    workspaceSlug: string;
    machineId: number;
    serviceKey: string;
    summary: LogSummary;
    managed: boolean;
    canFetch: boolean;
    machineJob: MachineJob;
    historyUrl: string;
    planLabel: string | null;
    onFetch?: (lines: number) => void;
};

const LINE_OPTIONS = [100, 300, 1000] as const;
type RangeValue = '15m' | '1h' | '6h' | '24h' | '7d' | 'all';

const LEVEL = 'error|err|fatal|warn(?:ing)?|info|notice|debug|trace';
const MARKER = new RegExp(`^\\s*(?:\\[\\s*(?:${LEVEL})\\s*\\]|(?:${LEVEL})\\s*[-:|])\\s*`, 'i');

function message(line: Line): string {
    return line.message.replace(MARKER, '');
}

const tone: Record<string, { row: string; level: string; text: string }> = {
    error: {
        row: 'bg-status-down/8',
        level: 'text-status-down',
        text: 'text-fg-primary',
    },
    warn: {
        row: 'bg-[#f5a833]/5',
        level: 'text-[#c77d12] dark:text-[#f5a833]',
        text: 'text-fg-primary',
    },
    info: { row: '', level: 'text-fg-muted', text: 'text-fg-secondary' },
    debug: { row: '', level: 'text-fg-faint', text: 'text-fg-tertiary' },
};

const field =
    'flex h-8 w-[280px] shrink-0 cursor-text items-center gap-2 rounded-[8px] border-[0.5px] border-edge-card bg-surface-field px-2.5 shadow-field focus-within:border-edge-checkbox-hover max-sm:w-full';
const select =
    'flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-[8px] border-[0.5px] border-edge-control bg-[#f7f7f7] pr-2.5 pl-3 text-[13px]/5 font-medium tracking-[-0.005em] whitespace-nowrap text-fg-secondary shadow-card hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:text-fg-primary dark:bg-[#1c1c1c]';

export function serviceLogCursor(lines: Pick<Line, 'id'>[], failed: string | null): number | null {
    // A replacement may have failed under a different filter. Retry it before polling.
    return failed !== null ? null : lines.at(-1)?.id ?? 0;
}

export function serviceLogPage(ok: boolean, body: { lines?: Line[]; message?: string } | null) {
    if (!ok || !Array.isArray(body?.lines)) return { lines: [], failed: body?.message || trans('The lines couldn’t be loaded.') };
    return { lines: body.lines, failed: null };
}

function clock(at: number): string {
    return new Intl.DateTimeFormat(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
    }).format(new Date(at));
}

export default function ServiceLogs({ workspaceSlug, machineId, serviceKey, summary, managed, canFetch, machineJob, historyUrl, planLabel, onFetch }: Props) {
    const RANGES: { value: RangeValue; label: string }[] = [
        { value: '15m', label: trans('Last 15 minutes') },
        { value: '1h', label: trans('Last hour') },
        { value: '6h', label: trans('Last 6 hours') },
        { value: '24h', label: trans('Last 24 hours') },
        { value: '7d', label: trans('Last 7 days') },
        { value: 'all', label: trans('Everything kept') },
    ];

    const [fromMachine, setFromMachine] = useState(!summary.stored);
    const fromStore = !fromMachine;
    const [count, setCount] = useState<(typeof LINE_OPTIONS)[number]>(300);
    const [range, setRange] = useState<RangeValue>('1h');
    const [query, setQuery] = useState('');
    const [live, setLive] = useState(true);
    const [lines, setLines] = useState<Line[]>([]);
    const [today, setToday] = useState<number | null>(summary.today);
    const [loading, setLoading] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const viewer = useRef<HTMLDivElement>(null);

    // What the timer and late answers read.
    const latest = useRef({ fromStore, count, range, query, live, loading, lines, failed });
    useEffect(() => {
        latest.current = { fromStore, count, range, query, live, loading, lines, failed };
    });

    const rangeLabel = RANGES.find((option) => option.value === range)?.label ?? '';

    function needsLiteralSearch(): boolean {
        return /[%_\\]/.test(latest.current.query);
    }

    function compatible(body: { literal?: boolean }): boolean {
        if (!needsLiteralSearch() || body.literal) return true;
        setLive(false);
        setFailed(trans('This page was open too long. Reload it and try again.'));
        return false;
    }

    function url(extra: Record<string, string | number>): string {
        const now = latest.current;
        const params: Record<string, string | number> = {
            lines: now.count,
            ...(now.range !== 'all' ? { range: now.range } : {}),
            ...(now.query.trim() ? { q: now.query.trim() } : {}),
            ...(needsLiteralSearch() ? { literal: 1 } : {}),
            ...extra,
        };

        return onWorkspace(
            servicesRoutes.logLines(
                {
                    workspace: workspaceSlug,
                    machine: machineId,
                    service: serviceKey,
                },
                { query: params },
            ),
        ).url;
    }

    function atBottom(): boolean {
        const box = viewer.current;

        return !box || box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    }

    function toBottom(): void {
        requestAnimationFrame(() => {
            if (viewer.current) viewer.current.scrollTop = viewer.current.scrollHeight;
        });
    }

    const asked = useRef(0);
    const following = useRef(false);
    const reloading = useRef(false);

    async function load(): Promise<void> {
        if (!latest.current.fromStore) return;
        const ticket = ++asked.current;
        reloading.current = false;
        setLoading(true);
        latest.current.loading = true;
        // Leave the previous error in place while a retry is in flight.
        try {
            const response = await fetch(url({}), {
                credentials: 'same-origin',
                headers: { Accept: 'application/json' },
            });
            const body = await response.json().catch(() => null);
            if (ticket !== asked.current) return;
            const page = serviceLogPage(response.ok, body);
            if (!page.failed && !compatible(body)) {
                latest.current.lines = [];
                setLines([]);
                return;
            }
            latest.current.lines = page.lines;
            latest.current.failed = page.failed;
            setLines(page.lines);
            setFailed(page.failed);
            if (page.failed) return;
            setToday((current) => body.today ?? current);
            toBottom();
        } catch {
            if (ticket === asked.current) {
                const error = trans('The lines couldn’t be loaded.');
                latest.current.lines = [];
                latest.current.failed = error;
                setLines([]);
                setFailed(error);
            }
        } finally {
            if (ticket === asked.current) {
                setLoading(false);
                latest.current.loading = false;
            }
        }
    }

    async function follow(): Promise<void> {
        const now = latest.current;
        if (!now.fromStore || !now.live || now.loading || following.current || reloading.current) return;
        if (document.visibilityState !== 'visible') return;
        const last = serviceLogCursor(now.lines, now.failed);
        if (last == null) return load();
        const ticket = asked.current;
        following.current = true;
        try {
            const response = await fetch(url({ after: last, lines: 1000 }), {
                credentials: 'same-origin',
                headers: { Accept: 'application/json' },
            });
            if (!response.ok || ticket !== asked.current) return;
            const body = (await response.json()) as {
                lines: Line[];
                today: number | null;
                literal?: boolean;
            };
            if (ticket !== asked.current || !compatible(body)) return;
            setToday((current) => body.today ?? current);
            const newest = latest.current.lines[latest.current.lines.length - 1]?.id ?? 0;
            const fresh = body.lines.filter((line) => line.id > newest);
            if (!fresh.length) return;
            const stick = atBottom();
            const next = [...latest.current.lines, ...fresh].slice(-latest.current.count);
            latest.current.lines = next;
            setLines(next);
            if (stick) toBottom();
        } catch {
            // The next tick tries again.
        } finally {
            following.current = false;
        }
    }

    const start = useEffectEvent(() => {
        if (latest.current.fromStore) void load();
        else if (!machineJob) onFetch?.(latest.current.count);
    });

    useEffect(() => {
        const first = setTimeout(start, 0);
        const timer = setInterval(() => void follow(), 3000);

        return () => {
            clearTimeout(first);
            clearInterval(timer);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useWatch(`${count}|${range}`, () => {
        if (fromStore) void load();
        else onFetch?.(count);
    });

    useWatch(query, () => {
        if (!fromStore) return;
        // Live follow waits for the new query's first load, so it doesn't mix two queries.
        asked.current++;
        reloading.current = true;
        const typing = setTimeout(() => void load(), 300);

        return () => clearTimeout(typing);
    });

    function readMachine(): void {
        setFromMachine(true);
        latest.current.fromStore = false;
        onFetch?.(count);
    }

    function readStore(): void {
        setFromMachine(false);
        latest.current.fromStore = true;
        void load();
    }

    const machineLines = (() => {
        const raw = (machineJob?.result?.lines as string[] | undefined) ?? [];
        const needle = query.trim().toLowerCase();

        return needle ? raw.filter((line) => line.toLowerCase().includes(needle)) : raw;
    })();

    useWatch(machineLines.length, () => toBottom());

    const machineBusy = !!machineJob && ['queued', 'running'].includes(machineJob.state);

    const footer = (() => {
        if (!fromStore) {
            if (summary.stored) {
                return trans('These lines come straight from the machine.');
            }

            return summary.shipping ? trans('Nothing from this service is kept yet, so these lines come straight from the machine.') : trans('This service’s logs aren’t kept, so these lines come straight from the machine.');
        }
        const shownCount = lines.length;
        const shown =
            shownCount === 0
                ? today
                    ? trans(':today lines today.', {
                          today: today.toLocaleString(),
                      })
                    : trans('No lines today.')
                : today !== null && today >= shownCount
                  ? trans('Showing :shown of :today lines today.', {
                        shown: shownCount.toLocaleString(),
                        today: today.toLocaleString(),
                    })
                  : trans('Showing :shown lines.', {
                        shown: shownCount.toLocaleString(),
                    });
        const days = summary.retentionDays;
        const kept = planLabel
            ? days === 1
                ? trans(':plan keeps logs for 1 day.', { plan: planLabel })
                : trans(':plan keeps logs for :days days.', {
                      plan: planLabel,
                      days: String(days),
                  })
            : days === 1
              ? trans('Logs are kept for 1 day.')
              : trans('Logs are kept for :days days.', { days: String(days) });

        return `${shown} ${kept}`;
    })();

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-6 pt-4 pb-[34px]">
            <div className="flex flex-wrap items-center gap-2">
                <label className={field}>
                    <FilledIcon name="search-fill" size={14} className="shrink-0 text-fg-muted" />
                    <span className="sr-only">{trans('Filter log lines')}</span>
                    <input
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        type="search"
                        placeholder={trans('Filter lines')}
                        className="h-full min-w-0 grow bg-transparent text-[13px]/5 tracking-[-0.005em] text-fg-primary outline-none placeholder:text-fg-faint [&::-webkit-search-cancel-button]:hidden"
                    />
                </label>
                <DropdownMenu>
                    <DropdownMenuTrigger className={select}>
                        {trans('Last :count lines', {
                            count: count.toLocaleString(),
                        })}
                        <span className="flex size-[13px] shrink-0 text-fg-muted" aria-hidden="true" dangerouslySetInnerHTML={{ __html: chevron }} />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="ds-modal min-w-40 font-ui" align="start">
                        {LINE_OPTIONS.map((option) => (
                            <DropdownMenuItem key={option} onSelect={() => setCount(option)}>
                                {trans('Last :count lines', {
                                    count: option.toLocaleString(),
                                })}
                                {count === option ? <FilledIcon name="check" className="ml-auto text-fg-muted" /> : null}
                            </DropdownMenuItem>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>
                {fromStore ? (
                    <DropdownMenu>
                        <DropdownMenuTrigger className={select}>
                            {rangeLabel}
                            <span className="flex size-[13px] shrink-0 text-fg-muted" aria-hidden="true" dangerouslySetInnerHTML={{ __html: chevron }} />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="ds-modal min-w-44 font-ui" align="start">
                            {RANGES.map((option) => (
                                <DropdownMenuItem key={option.value} onSelect={() => setRange(option.value)}>
                                    {option.label}
                                    {range === option.value ? <FilledIcon name="check" className="ml-auto text-fg-muted" /> : null}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                ) : null}
                <span className="grow" />
                {fromStore ? (
                    <button
                        type="button"
                        className="flex h-5 cursor-pointer items-center gap-1.5 rounded-md text-[13px]/5 tracking-[-0.005em] text-fg-secondary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                        aria-pressed={live}
                        title={live ? trans('Pause') : trans('Follow new lines')}
                        onClick={() => setLive(!live)}
                    >
                        <span className={cn('size-1.5 rounded-full', live ? 'bg-status-live' : 'bg-status-stopped')} aria-hidden="true" />
                        {live ? trans('Live') : trans('Paused')}
                    </button>
                ) : (
                    <button
                        type="button"
                        className="flex h-5 cursor-pointer items-center gap-1.5 rounded-md text-[13px]/5 tracking-[-0.005em] text-fg-secondary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:cursor-default disabled:opacity-50"
                        disabled={!canFetch || machineBusy}
                        onClick={() => onFetch?.(count)}
                    >
                        <FilledIcon name="history" size={14} className="text-fg-muted" />
                        {machineBusy ? trans('Fetching…') : trans('Refresh')}
                    </button>
                )}
            </div>

            <div
                ref={viewer}
                className="relative min-h-80 flex-1 basis-0 overflow-auto rounded-[14px] border-[0.5px] border-edge-tray bg-surface-tray py-3 font-ui-mono text-[12px]/[18px] shadow-card"
                role="log"
                aria-label={trans('Service logs')}
                aria-live="off"
            >
                {fromStore ? (
                    <>
                        {failed ? (
                            <p className="px-4 text-status-down">{failed}</p>
                        ) : loading && !lines.length ? (
                            <p className="px-4 text-fg-faint">{trans('Loading lines…')}</p>
                        ) : !lines.length ? (
                            <div className="flex flex-col items-start gap-2 px-4">
                                <p className="text-fg-faint">{query.trim() ? trans('No lines match.') : range === 'all' ? trans('No lines kept yet.') : trans('No lines in this time.')}</p>
                                <span className="flex flex-wrap gap-3 font-ui text-[12px]/4">
                                    {range !== 'all' ? (
                                        <button type="button" className="cursor-pointer text-fg-tertiary underline-offset-4 hover:text-fg-secondary hover:underline" onClick={() => setRange('all')}>
                                            {trans('Show everything kept')}
                                        </button>
                                    ) : null}
                                    {canFetch ? (
                                        <button type="button" className="cursor-pointer text-fg-tertiary underline-offset-4 hover:text-fg-secondary hover:underline" onClick={readMachine}>
                                            {trans('Read the last lines from the machine')}
                                        </button>
                                    ) : null}
                                </span>
                            </div>
                        ) : null}
                        {lines.map((line) => (
                            <div key={line.id} className={cn('flex min-h-[22px] items-start gap-3.5 px-4 py-0.5', tone[line.level]?.row)}>
                                <time className="shrink-0 whitespace-nowrap text-fg-faint" dateTime={new Date(line.at).toISOString()} title={new Date(line.at).toLocaleString()}>
                                    {clock(line.at)}
                                </time>
                                <span className={cn('w-10 shrink-0', tone[line.level]?.level ?? 'text-fg-muted')}>{line.level}</span>
                                <span className={cn('min-w-0 flex-1 break-words whitespace-pre-wrap', tone[line.level]?.text ?? 'text-fg-secondary')}>{message(line)}</span>
                            </div>
                        ))}
                        {live && !failed ? (
                            <div className="flex items-center gap-2 px-4 pt-2.5">
                                <span className="size-1.5 animate-pulse rounded-full bg-status-live motion-reduce:animate-none" aria-hidden="true" />
                                <span className="text-fg-faint">{trans('Waiting for new lines')}</span>
                            </div>
                        ) : null}
                    </>
                ) : (
                    <>
                        {!managed ? (
                            <p className="px-4 text-fg-faint">{trans('Adopt the service to read its logs.')}</p>
                        ) : !machineJob || (machineBusy && machineLines.length === 0) ? (
                            <p className="px-4 text-fg-faint">{trans('Fetching logs…')}</p>
                        ) : machineJob.error ? (
                            <p className="px-4 text-status-down">{jobReason(machineJob.error, trans('That didn’t finish.'))}</p>
                        ) : machineLines.length === 0 ? (
                            <p className="px-4 text-fg-faint">{query ? trans('No lines match.') : trans('No log output.')}</p>
                        ) : null}
                        {machineLines.map((line, index) => (
                            <div key={index} className="px-4 py-0.5 break-words whitespace-pre-wrap text-fg-secondary">
                                {line}
                            </div>
                        ))}
                    </>
                )}
            </div>

            <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                {footer}{' '}
                {fromMachine && summary.stored ? (
                    <>
                        <button type="button" className="cursor-pointer text-fg-tertiary underline-offset-4 hover:text-fg-secondary hover:underline" onClick={readStore}>
                            {trans('Back to kept lines')}
                        </button>{' '}
                    </>
                ) : null}
                <Link href={historyUrl} className="text-fg-tertiary underline-offset-4 hover:text-fg-secondary hover:underline">
                    {trans('Search every log')}
                </Link>
            </p>
        </div>
    );
}
