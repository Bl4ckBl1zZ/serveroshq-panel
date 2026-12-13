/** resources/js/pages/workspace/Logs.vue */
import { ArrowDown, ArrowLeft, Check, ChevronDown, Search } from 'lucide-react';
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import AppButton from '@/ui/components/workspace/AppButton';
import ConnectMachineButton from '@/ui/components/workspace/ConnectMachineButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import LogHistogram from '@/ui/components/workspace/LogHistogram';
import type { Histogram } from '@/ui/components/workspace/LogHistogram';
import WorkspacePage from '@/ui/components/workspace/WorkspacePage';
import { useSelfHosted } from '@/ui/composables/useSelfHosted';
import { describe, errorMessage } from '@/ui/lib/errors';
import { useMounted, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router, usePage } from '@/ui/lib/inertia';
import { SolarScrollText as ScrollText, SolarTextSearch as TextSearch, SolarTrash2 as Trash2 } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import agentsRoutes from '@/ui/routes/workspace/agents';
import logsRoutes from '@/ui/routes/workspace/logs';
import type { Workspace } from '@/ui/types';

type Level = 'error' | 'warn' | 'info' | 'debug';

type LogLine = {
    id: number;
    machineId: number;
    service: string;
    serviceKey: string;
    at: number;
    level: Level;
    stream: 'stdout' | 'stderr' | 'journal';
    message: string;
};

type Filters = {
    machine: number | null;
    service: string | null;
    level: 'error' | 'warn' | null;
    q: string | null;
    range: string | null;
};

const MAX_SEARCH = 200;

// Scan from the edges. A pasted line can contain a long run of internal spaces.
function trimEdges(value: string, match: RegExp): string {
    let start = 0;
    let end = value.length;
    while (start < end && match.test(value[start])) start++;
    while (start < end && match.test(value[end - 1])) end--;
    return value.slice(start, end);
}

// Match TrimStrings and LogController.readFilters, including invisible marks from pasted text.
function searchText(value: string): string {
    return trimEdges(trimEdges(value, /[\s\u200B\u200E]/u), /[ \t\n\r\0\x0B]/);
}

function tooLong(value: string): boolean {
    // At most two UTF-16 code units per code point.
    return value.length > 2 * MAX_SEARCH || (value.length > MAX_SEARCH && [...value].length > MAX_SEARCH);
}

/** A new visit can cancel the one carrying the typed search or selected machine. */
export function nextLogFilters(current: Filters, search: string, changes: Partial<Filters>): Filters {
    const text = searchText(search);
    const next = { ...current, q: tooLong(text) ? current.q : text || null, ...changes };
    if (changes.machine !== undefined && changes.service === undefined) next.service = null;
    return next;
}

export function needsLiteralConfirmation(filters: Filters, ids: number[]): boolean {
    // An explicit selection ignores the text matcher in both controller versions.
    return ids.length === 0 && /[%_\\]/.test(filters.q ?? '');
}

type Props = {
    workspace: Workspace;
    machines: { id: number; name: string }[];
    services: { machineId: number; name: string; label: string }[];
    filters: Filters & { literalSearch?: boolean };
    lines: LogLine[];
    hasOlder: boolean;
    retentionDays: number;
    canDelete: boolean;
    canDeleteLiteral?: boolean;
    shipping: boolean;
    histogram: Histogram;
    quota: {
        limit: number;
        kept: number;
        dropped: number;
        fullAt: string | null;
        resetsAt: string;
    };
    logStore: {
        external: boolean;
        status: 'ok' | 'unreachable';
        error: string | null;
    };
};

type Structured = {
    message: string;
    logger: string | null;
    fields: string;
    pretty: string;
};

type Deleting = {
    mode: 'matching' | 'picked';
    filters: Filters;
    literal?: boolean;
    count: number;
    upTo: number;
    since: number | null;
    ids: number[];
};

type Context = { anchor: LogLine; lines: LogLine[] };

const KEEP = 2000;
const FOLLOW_EVERY = 2000;
const CHART_EVERY = 30_000;

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

const QUIET_KEYS = new Set(['level', 'lvl', 'severity', 'ts', 'time', 'timestamp', '@timestamp', 'msg', 'message', 'logger', 'name']);

const rowTone: Record<Level, string> = {
    error: 'bg-(--ds-red)/6 shadow-[inset_2px_0_0_var(--ds-red)]',
    warn: 'bg-(--ds-amber)/6 shadow-[inset_2px_0_0_var(--ds-amber)]',
    info: '',
    debug: 'text-(--ds-text-muted)',
};

const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const fullFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

function clock(at: number): string {
    const d = new Date(at);
    const pad = (n: number, w = 2) => String(n).padStart(w, '0');

    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

function day(at: number): string {
    return dayFormat.format(at);
}

function fullTime(at: number): string {
    return fullFormat.format(at);
}

const structuredCache = new WeakMap<LogLine, Structured | null>();

function structured(line: LogLine): Structured | null {
    if (structuredCache.has(line)) return structuredCache.get(line)!;

    let result: Structured | null = null;
    const text = line.message.trim();
    if (text.startsWith('{') && text.endsWith('}')) {
        try {
            const data = JSON.parse(text) as Record<string, unknown>;
            const message = data.msg ?? data.message;
            if (typeof message === 'string') {
                const logger = data.logger ?? data.name;
                result = {
                    message,
                    logger: typeof logger === 'string' ? logger : null,
                    fields: Object.entries(data)
                        .filter(([key]) => !QUIET_KEYS.has(key))
                        .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
                        .join('  '),
                    pretty: JSON.stringify(data, null, 2),
                };
            }
        } catch {
            // Not JSON after all: shown as plain text.
        }
    }

    structuredCache.set(line, result);
    return result;
}

async function getJson<T>(url: string): Promise<T | null> {
    try {
        const response = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });

        return response.ok ? ((await response.json()) as T) : null;
    } catch {
        return null;
    }
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

/** State that async code can read after an await (Vue's ref.value). */
function useLive<T>(initial: T): [T, (value: T) => void, { current: T }] {
    const [value, setValue] = useState(initial);
    const liveRef = useRef(initial);
    const set = useCallback((next: T) => {
        liveRef.current = next;
        setValue(next);
    }, []);

    return [value, set, liveRef];
}

export function LogServiceTrigger({ name, disabled }: { name: string; disabled: boolean }) {
    return (
        <DropdownMenuTrigger asChild disabled={disabled}>
            <button type="button" className={cn('ds-raised-button cursor-pointer text-[13px]! disabled:cursor-default disabled:opacity-50', focusRing)}>
                <span className="text-(--ds-text-muted)">{trans('Service')}</span>
                <span className="max-w-36 truncate font-medium">{name}</span>
                <ChevronDown className="size-2.5 text-(--ds-text-muted)" strokeWidth={2} />
            </button>
        </DropdownMenuTrigger>
    );
}

function Highlighted({ parts }: { parts: { text: string; match: boolean }[] }) {
    return (
        <>
            {parts.map((part, i) =>
                part.match ? (
                    <mark key={i} className="rounded-[2px] bg-(--ds-amber)/30 text-inherit">
                        {part.text}
                    </mark>
                ) : (
                    <Fragment key={i}>{part.text}</Fragment>
                ),
            )}
        </>
    );
}

export default function Logs(props: Props) {
    // An older server may share the same Inertia asset version across a rollback.
    const { literalSearch, ...filters } = props.filters;
    if (/[%_\\]/.test(filters.q ?? '') && !literalSearch) {
        return (
            <WorkspacePage title={trans('Logs')}>
                <p role="alert">{trans('This page was open too long. Reload it and try again.')}</p>
            </WorkspacePage>
        );
    }

    // Older compatible tabs requested the filters without the new permission.
    const canDelete = literalSearch ? (props.canDeleteLiteral ?? props.canDelete) : props.canDelete;
    return <LogViewer {...props} filters={filters} canDelete={canDelete} />;
}

function LogViewer({ workspace, machines, services, filters, lines: initialLines, hasOlder, retentionDays, canDelete, shipping, histogram, quota, logStore }: Props) {
    const selfHosted = useSelfHosted();
    // Times are in the viewer's time zone, which only the browser knows.
    const mounted = useMounted();

    // With a machine picked, an agent can start from its recent logs.
    const agentsPage = usePage<{ agentsPreview?: boolean }>();
    const agentsPreview = agentsPage.props.agentsPreview === true;

    const fixWithAgentHref = onWorkspace(
        agentsRoutes.index(workspace.slug, {
            query: { from: `logs:${filters.machine}${filters.service ? ':' + filters.service : ''}` },
        }),
    ).url;

    const quotaParams = (() => {
        const time = (iso: string) => (mounted ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');

        return {
            limit: quota.limit.toLocaleString(),
            dropped: quota.dropped.toLocaleString(),
            time: quota.fullAt ? time(quota.fullAt) : '',
            reset: time(quota.resetsAt),
        };
    })();

    const [search, setSearch] = useState(filters.q ?? '');
    const queryText = searchText(search);
    const invalidSearch = tooLong(queryText);

    const levels = [
        { value: null, label: trans('All levels'), title: undefined },
        { value: 'warn', label: trans('Warnings'), title: trans('Warnings and errors') },
        { value: 'error', label: trans('Errors'), title: undefined },
    ] as const;

    const ranges = [
        { value: '15m', label: trans('Last 15 minutes') },
        { value: '1h', label: trans('Last hour') },
        { value: '6h', label: trans('Last 6 hours') },
        { value: '24h', label: trans('Last 24 hours') },
        { value: '7d', label: trans('Last 7 days') },
    ] as const;

    const rangeLabel = ranges.find((r) => r.value === filters.range)?.label ?? trans(retentionDays === 1 ? 'All :count day' : 'All :count days', { count: String(retentionDays) });

    const machineName = machines.find((m) => m.id === filters.machine)?.name ?? trans('All');

    const serviceOptions = (() => {
        const seen = new Set<string>();

        return services.filter((service) => {
            if (filters.machine !== null && service.machineId !== filters.machine) return false;
            if (seen.has(service.name)) return false;
            seen.add(service.name);

            return true;
        });
    })();

    const labels = new Map<string, string>();
    for (const service of services) {
        labels.set(`${service.machineId}|${service.name}`, service.label);
    }

    function serviceLabel(line: { machineId: number; service: string }): string {
        return labels.get(`${line.machineId}|${line.service}`) ?? line.service;
    }

    const serviceName = serviceOptions.find((s) => s.name === filters.service)?.label ?? filters.service ?? trans('All');

    const machineNames = new Map(machines.map((m) => [m.id, m.name]));

    const filtered = filters.machine !== null || filters.service !== null || filters.level !== null || filters.q !== null || filters.range !== null;

    const [lines, setLines, linesRef] = useLive<LogLine[]>([...initialLines]);
    const [older, setOlder] = useState(hasOlder);
    const [live, setLive, liveRef] = useLive(true);
    const [unseen, setUnseen] = useState(0);
    const [skipped, setSkipped] = useState(false);
    const [context, setContext, contextRef] = useLive<Context | null>(null);

    const scroller = useRef<HTMLDivElement>(null);
    const [atBottom, setAtBottom, atBottomRef] = useLive(true);

    const [feedOutdated, setFeedOutdated] = useState(false);
    const filtersRef = useRef(filters);
    useEffect(() => {
        filtersRef.current = filters;
    });

    const preview = useRef(0);
    const [deleting, setDeleting] = useState<Deleting | null>(null);
    const [confirmOpen, setConfirmOpen, confirmOpenRef] = useLive(false);

    function discardPreview(): void {
        preview.current++;
        setConfirmOpen(false);
        setDeleting(null);
    }

    useWatch(JSON.stringify(filters), discardPreview);

    const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const [requested, setRequested, requestedRef] = useLive<Filters | null>(null);
    const filtersPending = requested !== null || queryText !== (filters.q ?? '');

    // Bumped when the filters change, so follow and loadOlder drop answers for the old ones.
    const generation = useRef(0);

    function apply(changes: Partial<Filters>): void {
        discardPreview();
        setFeedOutdated(false);
        clearTimeout(searchTimer.current);
        generation.current++;
        const next = nextLogFilters(requestedRef.current ?? filtersRef.current, search, changes);
        setRequested(next);

        const query: Record<string, string | number> = {};
        for (const [key, value] of Object.entries(next)) {
            if (value !== null && value !== '') query[key] = value;
        }

        setContext(null);
        router.get(onWorkspace(logsRoutes.index(workspace.slug)).url, query, {
            preserveState: true,
            preserveScroll: true,
            replace: true,
            only: ['lines', 'hasOlder', 'filters', 'histogram', 'canDelete', 'canDeleteLiteral'],
            onFinish: () => {
                if (requestedRef.current === next) setRequested(null);
            },
        });
    }

    function onSearch(value: string): void {
        discardPreview();
        setSearch(value);
        clearTimeout(searchTimer.current);
        const text = searchText(value);
        if (tooLong(text)) return;
        searchTimer.current = setTimeout(() => apply({ q: text || null }), 300);
    }

    const toBottom = useCallback((): void => {
        const el = scroller.current;
        if (!el) return;
        el.scrollTop = el.scrollHeight;
        setAtBottom(true);
        setUnseen(0);
    }, [setAtBottom]);

    useWatch(initialLines, (fresh) => {
        generation.current++;
        setLines([...fresh]);
        setOlder(hasOlder);
        setUnseen(0);
        setSkipped(false);
        requestAnimationFrame(toBottom);
    });

    function onScroll(): void {
        const el = scroller.current;
        if (!el) return;
        const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        setAtBottom(bottom);
        if (bottom) setUnseen(0);
    }

    async function readFeed<T>(extra: Record<string, number>): Promise<T | null> {
        const asked = generation.current;
        const params = new URLSearchParams();
        const literal = /[%_\\]/.test(filtersRef.current.q ?? '');
        if (literal) params.set('literal', '1');
        for (const [key, value] of Object.entries({ ...filtersRef.current, ...extra })) {
            if (value !== null && value !== '') params.set(key, String(value));
        }

        const result = await getJson<T & { literal?: true }>(`${onWorkspace(logsRoutes.feed(workspace.slug)).url}?${params}`);
        if (!result || asked !== generation.current) return null;
        // A tab can outlive a rollback. A plain JSON fetch has no Inertia version check.
        if (literal && !result.literal) {
            setLive(false);
            setFeedOutdated(true);
            return null;
        }
        setFeedOutdated(false);
        return result;
    }

    const following = useRef(false);

    async function follow(): Promise<void> {
        if (following.current || !liveRef.current || contextRef.current !== null) return;
        if (document.visibilityState !== 'visible') return;
        following.current = true;

        const after = linesRef.current.at(-1)?.id ?? 0;
        const result = await readFeed<{ lines: LogLine[]; skipped: boolean }>({ after });
        following.current = false;

        if (!result || result.lines.length === 0 || contextRef.current !== null) return;

        const stick = atBottomRef.current;
        if (result.skipped) {
            setLines(result.lines);
            setOlder(true);
            setSkipped(true);
        } else {
            let next = [...linesRef.current, ...result.lines];
            if (next.length > KEEP) {
                next = next.slice(-KEEP);
                setOlder(true);
            }
            setLines(next);
        }

        requestAnimationFrame(() => {
            if (stick) toBottom();
            else setUnseen((count) => count + result.lines.length);
        });
    }

    const [loadingOlder, setLoadingOlder] = useState(false);

    async function loadOlder(): Promise<void> {
        const first = linesRef.current[0]?.id;
        if (!first || loadingOlder) return;
        setLoadingOlder(true);

        const result = await readFeed<{ lines: LogLine[]; hasOlder: boolean }>({ before: first });
        setLoadingOlder(false);
        if (!result) return;

        const el = scroller.current;
        const from = el ? el.scrollHeight - el.scrollTop : 0;
        setLines([...result.lines, ...linesRef.current]);
        setOlder(result.hasOlder);
        requestAnimationFrame(() => {
            if (el) el.scrollTop = el.scrollHeight - from;
        });
    }

    async function showContext(line: LogLine): Promise<void> {
        const result = await getJson<{ lines: LogLine[] }>(onWorkspace(logsRoutes.feed(workspace.slug, { query: { around: line.id } })).url);
        if (!result) return;

        setContext({ anchor: line, lines: result.lines });
        requestAnimationFrame(() => scroller.current?.querySelector('[data-anchor]')?.scrollIntoView({ block: 'center' }));
    }

    function leaveContext(): void {
        setContext(null);
        requestAnimationFrame(toBottom);
    }

    const shown = context?.lines ?? lines;

    const levelTag: Record<Level, { text: string; class: string }> = {
        error: { text: trans('ERR'), class: 'bg-(--ds-red)/14 text-(--ds-red)' },
        warn: { text: trans('WRN'), class: 'bg-(--ds-amber)/14 text-(--ds-amber)' },
        info: { text: trans('INF'), class: 'text-(--ds-text-faint)' },
        debug: { text: trans('DBG'), class: 'text-(--ds-text-faint)' },
    };

    const rows = (() => {
        const out: ({ type: 'day'; key: string; label: string } | { type: 'line'; key: number; line: LogLine })[] = [];
        let previous = '';

        for (const line of shown) {
            const label = mounted ? day(line.at) : '';
            if (mounted && label !== previous) {
                out.push({ type: 'day', key: `day-${line.id}`, label });
                previous = label;
            }
            out.push({ type: 'line', key: line.id, line });
        }

        return out;
    })();

    function parts(message: string): { text: string; match: boolean }[] {
        const q = context ? null : filters.q;
        if (!q) return [{ text: message, match: false }];

        const out: { text: string; match: boolean }[] = [];
        const lower = message.toLowerCase();
        const needle = q.toLowerCase();
        let from = 0;
        let at = lower.indexOf(needle);

        while (at !== -1) {
            if (at > from) out.push({ text: message.slice(from, at), match: false });
            out.push({ text: message.slice(at, at + q.length), match: true });
            from = at + q.length;
            at = lower.indexOf(needle, from);
        }
        if (from < message.length) out.push({ text: message.slice(from), match: false });

        return out;
    }

    const [opened, setOpened] = useState(new Set<number>());

    function toggleOpen(id: number): void {
        const next = new Set(opened);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setOpened(next);
    }

    const [picking, setPicking, pickingRef] = useLive(false);
    const [picked, setPicked] = useState(new Set<number>());

    const canDeleteMatching = filters.range !== null || filters.service !== null;

    function startPicking(): void {
        discardPreview();
        setContext(null);
        setLive(false);
        setPicked(new Set());
        setPicking(true);
    }

    function stopPicking(): void {
        discardPreview();
        setPicking(false);
        setPicked(new Set());
    }

    function togglePicked(id: number): void {
        discardPreview();
        const next = new Set(picked);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setPicked(next);
    }

    const [deleteBusy, setDeleteBusy] = useState(false);
    const [deleteError, setDeleteError] = useState<string | null>(null);
    const [deleteNote, setDeleteNote] = useState<string | null>(null);

    function deleteParams(ids: number[]): URLSearchParams {
        const params = new URLSearchParams({ literal: '1' });
        for (const [key, value] of Object.entries(filters)) {
            if (value !== null && value !== '') params.set(key, String(value));
        }
        for (const id of ids) params.append('ids[]', String(id));

        return params;
    }

    async function askToDelete(mode: 'matching' | 'picked'): Promise<void> {
        if (filtersPending) return;
        const request = ++preview.current;
        const ids = mode === 'picked' ? [...picked] : [];
        setDeleteError(null);
        setDeleteNote(null);
        const params = deleteParams(ids);
        const literal = needsLiteralConfirmation(filters, ids);
        const result = await getJson<Pick<Deleting, 'count' | 'upTo' | 'since' | 'literal'>>(`${onWorkspace(logsRoutes.deletion(workspace.slug)).url}?${params}`);
        if (request !== preview.current) return;
        if (!result || (literal && !result.literal)) {
            setDeleteNote(trans('Couldn’t count the lines. Try again.'));
            return;
        }

        setDeleting({ mode, ids, filters, ...result, literal });
        setConfirmOpen(true);
    }

    async function confirmDelete(): Promise<void> {
        const pending = deleting;
        if (!pending || deleteBusy || filtersPending) return;
        setDeleteBusy(true);
        setDeleteError(null);

        const cursor = pending.literal ? { literal_up_to: pending.upTo, literal: true } : { up_to: pending.upTo };
        const body: Record<string, unknown> = { ...cursor, since: pending.since, ids: pending.ids };
        for (const [key, value] of Object.entries(pending.filters)) {
            if (value !== null && value !== '') body[key] = value;
        }

        try {
            const response = await fetch(onWorkspace(logsRoutes.destroy(workspace.slug)).url, {
                method: 'DELETE',
                credentials: 'same-origin',
                headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-TOKEN': csrf() },
                body: JSON.stringify(body),
            });
            const data = (await response.json().catch(() => null)) as { deleted?: number; queued?: boolean; message?: string } | null;
            if (!response.ok) {
                setDeleteError(describe(response.status, data));
                return;
            }

            setConfirmOpen(false);
            const gone = new Set(pending.ids);
            if (pending.mode === 'picked') {
                setLines(linesRef.current.filter((line) => !gone.has(line.id)));
                stopPicking();
            }
            if (data?.queued) {
                setDeleteNote(trans('Deleting :count lines in the background. They’ll be gone in a few minutes.', { count: (data.deleted ?? 0).toLocaleString() }));
            }
            router.reload({ only: ['lines', 'hasOlder', 'filters', 'histogram', 'canDelete', 'canDeleteLiteral'] });
        } catch (cause) {
            setDeleteError(errorMessage(cause));
        } finally {
            setDeleteBusy(false);
        }
    }

    const searchInput = useRef<HTMLInputElement>(null);

    // The timers and the key handler call the latest closures.
    const followRef = useRef(follow);
    const keyRef = useRef<(event: KeyboardEvent) => void>(() => {});
    useEffect(() => {
        followRef.current = follow;
        keyRef.current = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement | null;
            if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '') && !target?.isContentEditable) {
                event.preventDefault();
                searchInput.current?.focus();
            }
            if (event.key === 'Escape' && contextRef.current) leaveContext();
            else if (event.key === 'Escape' && pickingRef.current && !confirmOpenRef.current) stopPicking();
        };
    });

    useEffect(() => {
        toBottom();
        const timer = setInterval(() => void followRef.current(), FOLLOW_EVERY);
        const chartTimer = setInterval(() => {
            if (liveRef.current && !contextRef.current && !document.hidden) {
                router.reload({ only: ['histogram'] });
            }
        }, CHART_EVERY);
        const onKey = (event: KeyboardEvent) => keyRef.current(event);
        window.addEventListener('keydown', onKey);
        const search = searchTimer;

        return () => {
            clearInterval(timer);
            clearInterval(chartTimer);
            clearTimeout(search.current);
            window.removeEventListener('keydown', onKey);
        };
    }, [toBottom, liveRef, contextRef]);

    function toggleLive(): void {
        const on = !live;
        setLive(on);
        if (on) void follow();
    }

    function onRowKey(event: ReactKeyboardEvent, id: number): void {
        if (event.key !== ' ') return;
        event.preventDefault();
        if (picking) togglePicked(id);
    }

    return (
        <>
            <Head title={trans('Logs')} />

            <WorkspacePage
                title={trans('Logs')}
                toolbar
                descriptionSlot={
                    ' ' +
                    trans('Every line your services write, kept for :retentionDays :value. Search all of them at once, or follow one as it runs.', {
                        retentionDays: String(retentionDays ?? ''),
                        value: retentionDays === 1 ? trans('day') : trans('days'),
                    }) +
                    ' '
                }
                tabs={
                    machines.length > 0 ? (
                        <div className="max-w-full overflow-x-auto">
                            <div className="ds-segments" role="group" aria-label={trans('Level')}>
                                {levels.map((level) => (
                                    <button
                                        key={level.label}
                                        title={level.title}
                                        type="button"
                                        className={cn('cursor-pointer', focusRing)}
                                        aria-pressed={filters.level === level.value}
                                        onClick={() => apply({ level: level.value })}
                                    >
                                        {level.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    ) : undefined
                }
                actions={
                    machines.length > 0 ? (
                        <>
                            {agentsPreview && filters.machine !== null ? (
                                <a href={fixWithAgentHref} className="ds-raised-button cursor-pointer text-[13px]!">
                                    {trans('Fix with an agent')}
                                </a>
                            ) : null}
                            <label className="ds-raised-button w-full cursor-text focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-(--ds-ring) sm:w-72">
                                <Search className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.6} />
                                <span className="sr-only">{trans('Search lines')}</span>
                                <input
                                    ref={searchInput}
                                    aria-invalid={invalidSearch || undefined}
                                    aria-describedby={invalidSearch ? 'log-search-error' : undefined}
                                    value={search}
                                    onChange={(e) => onSearch(e.target.value)}
                                    type="search"
                                    placeholder={trans('Search lines')}
                                    className="h-full min-w-0 grow bg-transparent text-[13px]/4 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) [&::-webkit-search-cancel-button]:hidden"
                                />
                                <kbd className="rounded-[5px] border border-(--ds-border-hover) px-1.25 py-px font-ui text-[11px]/3.5 text-(--ds-text-muted)" aria-hidden="true">
                                    /
                                </kbd>
                            </label>

                            {machines.length > 1 ? (
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <button type="button" className={cn('ds-raised-button cursor-pointer text-[13px]!', focusRing)}>
                                            <span className="text-(--ds-text-muted)">{trans('Machine')}</span>
                                            <span className="max-w-32 truncate font-medium">{machineName}</span>
                                            <ChevronDown className="size-2.5 text-(--ds-text-muted)" strokeWidth={2} />
                                        </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent className="ds-modal min-w-40 font-ui" align="end">
                                        <DropdownMenuItem onSelect={() => apply({ machine: null })}>
                                            {' ' + trans('All')}
                                            {filters.machine === null ? <Check className="ml-auto size-3.5" /> : null}
                                        </DropdownMenuItem>
                                        {machines.map((machine) => (
                                            <DropdownMenuItem key={machine.id} onSelect={() => apply({ machine: machine.id })}>
                                                {machine.name}
                                                {filters.machine === machine.id ? <Check className="ml-auto size-3.5" /> : null}
                                            </DropdownMenuItem>
                                        ))}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            ) : null}

                            <DropdownMenu>
                                <LogServiceTrigger name={serviceName} disabled={requested !== null && requested.machine !== filters.machine} />
                                <DropdownMenuContent className="ds-modal max-h-80 min-w-48 overflow-y-auto font-ui" align="end">
                                    <DropdownMenuItem onSelect={() => apply({ service: null })}>
                                        {' ' + trans('All')}
                                        {filters.service === null ? <Check className="ml-auto size-3.5" /> : null}
                                    </DropdownMenuItem>
                                    {serviceOptions.length ? <DropdownMenuSeparator /> : null}
                                    {serviceOptions.map((service) => (
                                        <DropdownMenuItem key={`${service.machineId}|${service.name}`} title={service.name} onSelect={() => apply({ service: service.name })}>
                                            <span className="truncate">{service.label}</span>
                                            {filters.machine === null && machines.length > 1 ? (
                                                <span className="truncate text-xs text-(--ds-text-muted)">{machineNames.get(service.machineId)}</span>
                                            ) : null}
                                            {filters.service === service.name ? <Check className="ml-auto size-3.5 shrink-0" /> : null}
                                        </DropdownMenuItem>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>

                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button type="button" className={cn('ds-raised-button cursor-pointer text-[13px]!', focusRing)}>
                                        <span className="font-medium">{rangeLabel}</span>
                                        <ChevronDown className="size-2.5 text-(--ds-text-muted)" strokeWidth={2} />
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-44 font-ui" align="end">
                                    {ranges.map((range) => (
                                        <DropdownMenuItem key={range.value} onSelect={() => apply({ range: range.value })}>
                                            {range.label}
                                            {filters.range === range.value ? <Check className="ml-auto size-3.5" /> : null}
                                        </DropdownMenuItem>
                                    ))}
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem onSelect={() => apply({ range: null })}>
                                        {' ' + trans('Everything kept')}
                                        {filters.range === null ? <Check className="ml-auto size-3.5" /> : null}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>

                            {canDelete && shipping ? (
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <button type="button" className={cn('ds-raised-button cursor-pointer text-[13px]!', focusRing)} title={trans('Delete lines')}>
                                            <Trash2 className="size-3.5" strokeWidth={1.75} />
                                            <span className="sr-only">{trans('Delete lines')}</span>
                                        </button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent className="ds-modal min-w-56 font-ui" align="end">
                                        <DropdownMenuItem onSelect={startPicking}>{' ' + trans('Pick lines to delete')}</DropdownMenuItem>
                                        <DropdownMenuItem disabled={!canDeleteMatching || filtersPending} onSelect={() => void askToDelete('matching')}>
                                            <span className="flex flex-col">
                                                <span>{trans('Delete what these filters match')}</span>
                                                {!canDeleteMatching ? <span className="text-xs text-(--ds-text-muted)">{trans('Pick a time range or a service first')}</span> : null}
                                            </span>
                                        </DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            ) : null}

                            <button
                                type="button"
                                className={cn('ds-raised-button cursor-pointer text-[13px]!', focusRing)}
                                aria-pressed={live}
                                title={live ? trans('Pause following new lines') : trans('Follow new lines')}
                                onClick={toggleLive}
                            >
                                <span className="relative flex size-2" aria-hidden="true">
                                    {live ? <span className="absolute inline-flex size-full animate-ping rounded-full bg-(--ds-green) opacity-60 motion-reduce:hidden" /> : null}
                                    <span className={cn('relative inline-flex size-2 rounded-full', live ? 'bg-(--ds-green)' : 'bg-(--ds-text-faint)')} />
                                </span>
                                <span className="font-medium">{live ? trans('Live') : trans('Paused')}</span>
                            </button>
                        </>
                    ) : undefined
                }
            >
                {logStore.external && logStore.status === 'unreachable' ? (
                    <div className="mb-4 rounded-xl bg-(--ds-amber)/8 px-4 py-3 text-[13px]/5 shadow-[inset_2px_0_0_var(--ds-amber)]" role="status">
                        <p className="font-medium">{trans('Can’t reach your log database.')}</p>
                        <p className="mt-0.5 text-pretty text-(--ds-text-muted)">
                            {logStore.error ? <span className="break-words">{logStore.error + ' '}</span> : null}
                            {trans('New lines are held for a while and stored once it answers.')}
                        </p>
                    </div>
                ) : null}

                {!logStore.external && quota.dropped > 0 ? (
                    <div className="mb-4 rounded-xl bg-(--ds-amber)/8 px-4 py-3 text-[13px]/5 shadow-[inset_2px_0_0_var(--ds-amber)]" role="status">
                        <p className="font-medium">{trans("Today's log limit is reached, so new lines aren't kept.")}</p>
                        <p className="mt-0.5 text-pretty text-(--ds-text-muted)" suppressHydrationWarning>
                            {' ' +
                                (selfHosted
                                    ? trans(
                                          'This install keeps :limit lines a day. :dropped more came in since :time and were left out. It starts again at :reset. To make room, stop keeping logs from a chatty service on its page.',
                                          quotaParams,
                                      )
                                    : trans(
                                          'Your plan keeps :limit lines a day. :dropped more came in since :time and were left out. It starts again at :reset. To make room, stop keeping logs from a chatty service on its page.',
                                          quotaParams,
                                      )) +
                                ' '}
                        </p>
                    </div>
                ) : null}

                {feedOutdated ? (
                    <p role="status" className="mb-4 text-[13px]/5 text-(--ds-text-secondary)">
                        {trans('This page was open too long. Reload it and try again.')}
                    </p>
                ) : null}

                {invalidSearch ? (
                    <p id="log-search-error" role="alert" className="mb-4 text-[13px]/5 text-(--ds-red)">
                        {trans('Use :maxLength characters or fewer.', { maxLength: String(MAX_SEARCH) })}
                    </p>
                ) : null}

                {deleteNote ? (
                    <p className="mb-4 rounded-xl bg-(--ds-hover) px-4 py-3 text-[13px]/5 text-(--ds-text-secondary)" role="status">
                        {deleteNote}
                    </p>
                ) : null}

                {machines.length === 0 ? (
                    <div className="ds-tile flex flex-col items-center px-6 py-20 text-center">
                        <div className="ds-icon-chip" aria-hidden="true">
                            <ScrollText className="size-4.5" strokeWidth={2} />
                        </div>
                        <h2 className="mt-5 text-base/6 font-semibold">{trans('No logs yet')}</h2>
                        <p className="mt-1.5 max-w-sm text-[13px]/5 text-pretty text-(--ds-text-muted)">
                            {' ' + trans('Connect a machine and every service on it sends its logs here, with secrets taken out before they leave the machine.') + ' '}
                        </p>
                        <ConnectMachineButton className="mt-6" />
                    </div>
                ) : !shipping ? (
                    <div className="ds-tile flex flex-col items-center px-6 py-20 text-center">
                        <div className="ds-icon-chip" aria-hidden="true">
                            <ScrollText className="size-4.5" strokeWidth={2} />
                        </div>
                        <h2 className="mt-5 text-base/6 font-semibold">{trans('Waiting for lines')}</h2>
                        <p className="mt-1.5 max-w-md text-[13px]/5 text-pretty text-(--ds-text-muted)">
                            {' ' +
                                trans(
                                    'Containers and systemd services send what they write as they write it. Lines show up here within a few seconds of the daemon updating; nothing to install or configure.',
                                ) +
                                ' '}
                        </p>
                    </div>
                ) : (
                    <div className="ds-tile relative overflow-hidden">
                        {context ? (
                            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-(--ds-divider) px-4 py-2.5 text-[13px]/5">
                                <span className="min-w-0 text-(--ds-text-secondary)">
                                    {' ' + trans('Lines around')} <span className="font-medium text-(--ds-text)">{clock(context.anchor.at)}</span> {trans('from')}{' '}
                                    <span className="font-medium text-(--ds-text)">{serviceLabel(context.anchor)}</span>
                                    {machines.length > 1 ? ' ' + trans('on :value', { value: String(machineNames.get(context.anchor.machineId) ?? '') }) : null}
                                </span>
                                <button
                                    type="button"
                                    className={cn('inline-flex cursor-pointer items-center gap-1.5 font-medium text-(--ds-blue) hover:underline hover:underline-offset-4', focusRing)}
                                    onClick={leaveContext}
                                >
                                    <ArrowLeft className="size-3.5" />
                                    {trans('Back to results') + ' '}
                                </button>
                            </div>
                        ) : null}

                        {picking ? (
                            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-(--ds-divider) px-4 py-2.5 text-[13px]/5">
                                <span className="text-(--ds-text-secondary)">
                                    {picked.size === 0
                                        ? trans('Click lines to pick them for deleting.')
                                        : trans(picked.size === 1 ? ':count line picked' : ':count lines picked', { count: String(picked.size) })}
                                </span>
                                <span className="flex items-center gap-2">
                                    <AppButton size="sm" onClick={stopPicking}>
                                        {' ' + trans('Cancel') + ' '}
                                    </AppButton>
                                    <AppButton size="sm" disabled={picked.size === 0 || filtersPending} onClick={() => void askToDelete('picked')}>
                                        {' ' + trans('Delete') + ' '}
                                    </AppButton>
                                </span>
                            </div>
                        ) : null}

                        {!context ? <LogHistogram histogram={histogram} searching={filters.q !== null} /> : null}

                        <div
                            ref={scroller}
                            className="h-[calc(100dvh-25rem)] min-h-96 overflow-y-auto overscroll-contain font-ui-mono text-[12px]/5"
                            role="log"
                            aria-label={trans('Log lines')}
                            aria-live={live && !context ? 'polite' : 'off'}
                            onScroll={onScroll}
                        >
                            {!context && older ? (
                                <div className="flex justify-center border-b border-(--ds-divider) py-2">
                                    <button
                                        type="button"
                                        className={cn(
                                            'cursor-pointer rounded-md px-2 py-1 font-ui text-xs font-medium text-(--ds-text-secondary) hover:bg-(--ds-hover) hover:text-(--ds-text) disabled:opacity-60',
                                            focusRing,
                                        )}
                                        disabled={loadingOlder}
                                        onClick={() => void loadOlder()}
                                    >
                                        {loadingOlder ? trans('Loading…') : trans('Load older lines')}
                                    </button>
                                </div>
                            ) : null}

                            {!context && skipped ? (
                                <div className="border-b border-(--ds-divider) px-4 py-1.5 font-ui text-xs text-(--ds-text-muted)">
                                    {' ' + trans('Lines came in faster than the page shows them, so it jumped to the newest. Pause to read, or narrow the filters.') + ' '}
                                </div>
                            ) : null}

                            {shown.length === 0 ? (
                                <div className="flex h-full flex-col items-center justify-center px-6 text-center font-ui">
                                    <h2 className="text-sm/6 font-semibold">{filtered ? trans('No lines match') : trans('Quiet so far')}</h2>
                                    <p className="mt-1 max-w-sm text-[13px]/5 text-pretty text-(--ds-text-muted)">
                                        {filtered ? trans('Nothing kept matches these filters.') : trans('New lines appear here as your services write them.')}
                                        {filtered && live ? ' ' + trans('New ones that do will appear here.') + ' ' : null}
                                    </p>
                                    {filtered ? (
                                        <button
                                            type="button"
                                            className={cn('mt-4 cursor-pointer text-[13px] font-medium text-(--ds-blue) hover:underline hover:underline-offset-4', focusRing)}
                                            onClick={() => {
                                                setSearch('');
                                                apply({ machine: null, service: null, level: null, q: null, range: null });
                                            }}
                                        >
                                            {' ' + trans('Clear filters') + ' '}
                                        </button>
                                    ) : null}
                                </div>
                            ) : null}

                            {rows.map((row) => {
                                if (row.type === 'day') {
                                    return (
                                        <div
                                            key={row.key}
                                            className="sticky top-0 z-10 border-b border-(--ds-divider) bg-(--ds-card) px-4 py-1 font-ui text-[11px]/4 font-medium text-(--ds-text-muted)"
                                        >
                                            {row.label}
                                        </div>
                                    );
                                }
                                const line = row.line;
                                const info = structured(line);
                                const isAnchor = context?.anchor.id === line.id;

                                return (
                                    <div
                                        key={row.key}
                                        className={cn(
                                            'group grid grid-cols-[5.75rem_2.25rem_minmax(0,1fr)] items-start gap-x-3 px-4 py-1 hover:bg-(--ds-row-hover) md:grid-cols-[5.75rem_2.25rem_8.5rem_minmax(0,1fr)_1.25rem]',
                                            rowTone[line.level],
                                            picking ? 'cursor-pointer *:pointer-events-none' : '',
                                            picked.has(line.id) ? 'bg-(--ds-red)/10! shadow-[inset_2px_0_0_var(--ds-red)]!' : '',
                                            isAnchor ? 'bg-(--ds-blue)/10! shadow-[inset_2px_0_0_var(--ds-blue)]!' : '',
                                        )}
                                        data-anchor={isAnchor ? '' : undefined}
                                        role={picking ? 'checkbox' : undefined}
                                        aria-checked={picking ? picked.has(line.id) : undefined}
                                        tabIndex={picking ? 0 : undefined}
                                        onClick={() => picking && togglePicked(line.id)}
                                        onKeyDown={(e) => onRowKey(e, line.id)}
                                    >
                                        <time className="text-(--ds-text-faint) tabular-nums select-none" dateTime={new Date(line.at).toISOString()} title={mounted ? fullTime(line.at) : undefined}>
                                            {mounted ? clock(line.at) : ''}
                                        </time>
                                        <span className={cn('w-fit rounded-[4px] px-1 text-[11px]/5 font-medium select-none', levelTag[line.level].class)} title={line.stream}>
                                            {levelTag[line.level].text}
                                        </span>
                                        <button
                                            type="button"
                                            className="cursor-pointer truncate text-left font-ui text-[12px]/5 font-medium text-(--ds-text-secondary) hover:text-(--ds-text) hover:underline"
                                            title={
                                                machines.length > 1
                                                    ? trans('Only :service on :machine', { service: serviceLabel(line), machine: String(machineNames.get(line.machineId) ?? '') })
                                                    : trans('Only :service', { service: serviceLabel(line) })
                                            }
                                            onClick={() => apply({ machine: line.machineId, service: line.service })}
                                        >
                                            {serviceLabel(line)}
                                        </button>

                                        {info ? (
                                            <div className="col-span-3 min-w-0 md:col-span-1">
                                                <button type="button" className="block w-full cursor-pointer text-left" aria-expanded={opened.has(line.id)} onClick={() => toggleOpen(line.id)}>
                                                    {info.logger ? <span className="mr-2 text-(--ds-text-faint)">{info.logger}</span> : null}
                                                    <span className="text-(--ds-text)">
                                                        <Highlighted parts={parts(info.message)} />
                                                    </span>
                                                    {info.fields && !opened.has(line.id) ? <span className="block truncate text-[11px]/4.5 text-(--ds-text-faint)">{info.fields}</span> : null}
                                                </button>
                                                {opened.has(line.id) ? (
                                                    <pre className="mt-1.5 mb-1 overflow-x-auto rounded-md bg-(--ds-code) px-3 py-2 text-[11px]/4.5 text-(--ds-text-secondary)">{info.pretty}</pre>
                                                ) : null}
                                            </div>
                                        ) : (
                                            <span className="col-span-3 min-w-0 break-words whitespace-pre-wrap md:col-span-1">
                                                <Highlighted parts={parts(line.message)} />
                                            </span>
                                        )}
                                        {!context ? (
                                            <button
                                                type="button"
                                                className={cn(
                                                    'hidden size-5 cursor-pointer items-center justify-center rounded text-(--ds-text-muted) opacity-0 group-hover:opacity-100 hover:bg-(--ds-hover) hover:text-(--ds-text) focus-visible:opacity-100 md:flex',
                                                    focusRing,
                                                )}
                                                title={trans('Show the lines around this one')}
                                                aria-label={trans('Show the lines around this one')}
                                                onClick={() => void showContext(line)}
                                            >
                                                <TextSearch className="size-3.5" strokeWidth={1.75} />
                                            </button>
                                        ) : null}
                                    </div>
                                );
                            })}
                        </div>

                        {!context && unseen > 0 && !atBottom ? (
                            <button
                                type="button"
                                className={cn('ds-raised-button absolute bottom-4 left-1/2 -translate-x-1/2 cursor-pointer text-[13px]! shadow-md', focusRing)}
                                onClick={toBottom}
                            >
                                <ArrowDown className="size-3.5" />
                                {trans(':unseen new :value', { unseen: String(unseen ?? ''), value: unseen === 1 ? trans('line') : trans('lines') })}
                            </button>
                        ) : null}
                    </div>
                )}
                <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
                    <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                        <DialogHeader>
                            <DialogTitle>
                                {deleting?.count
                                    ? trans(deleting.count === 1 ? 'Delete :count line?' : 'Delete :count lines?', { count: deleting.count.toLocaleString() })
                                    : trans('Nothing to delete')}
                            </DialogTitle>
                            <DialogDescription>
                                {deleting?.count
                                    ? trans('They’re gone for good, from search, the live view and the chart. Lines that come in after now are kept.')
                                    : trans('No lines match these filters any more.')}
                            </DialogDescription>
                        </DialogHeader>
                        {deleteError ? (
                            <p className="text-[13px]/5 text-(--ds-red)" role="alert">
                                {deleteError}
                            </p>
                        ) : null}
                        <form
                            className="flex justify-end gap-2"
                            onSubmit={(e) => {
                                e.preventDefault();
                                void confirmDelete();
                            }}
                        >
                            <AppButton size="sm" onClick={() => setConfirmOpen(false)}>
                                {' ' + (deleting?.count ? trans('Cancel') : trans('Close')) + ' '}
                            </AppButton>
                            {deleting?.count ? (
                                <DangerButton
                                    label={trans(deleting.count === 1 ? 'Delete :count line' : 'Delete :count lines', { count: deleting.count.toLocaleString() })}
                                    processing={deleteBusy}
                                    error={deleteError}
                                />
                            ) : null}
                        </form>
                    </DialogContent>
                </Dialog>
            </WorkspacePage>
        </>
    );
}
