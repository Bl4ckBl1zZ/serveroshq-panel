/** resources/js/pages/workspace/Activity.vue */
import { Check, Ellipsis } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import serverosMark from '@/ui/components/dash/assets/serveros-mark.svg';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashAvatar from '@/ui/components/dash/DashAvatar';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import SearchWell from '@/ui/components/dash/SearchWell';
import ToolbarButton from '@/ui/components/dash/ToolbarButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { useMounted, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import activityRoutes from '@/ui/routes/workspace/activity';
import machinesRoutes from '@/ui/routes/workspace/machines';
import type { Workspace } from '@/ui/types';

type Entry = {
    id: number;
    at: string;
    user: { name: string; avatar: string | null; support: boolean } | null;
    machine: { id: number; name: string; provider: string | null } | null;
    action: string;
    verb: string;
    subject: string | null;
    after: string | null;
    detail: string | null;
    mono: boolean;
    tone: 'neutral' | 'good' | 'warn' | 'bad';
    leads: boolean;
    via: {
        source: string | null;
        client: string | null;
        workflow: string | null;
    };
    origin: {
        source: string | null;
        client: string | null;
        device: string | null;
        ip: string | null;
        userAgent: string | null;
        requestId: string | null;
    } | null;
};

type Person = {
    value: string;
    name: string;
    avatar: string | null;
    left: boolean;
};

type When = 'today' | '7d' | '30d';

type Agent = 'any' | 'fixes' | 'assistant' | 'mcp' | 'api' | 'task';

type Filters = {
    who: 'people' | 'system' | 'support' | null;
    person: string | null;
    group: string | null;
    machine: number | null;
    agent: Agent | null;
    when: When | null;
    from: string | null;
    to: string | null;
    q: string | null;
};

type Props = {
    workspace: Workspace;
    machines: { id: number; name: string; provider: string | null }[];
    people: Person[];
    groups: { value: string; label: string }[];
    filters: Filters;
    entries: Entry[];
    hasMore: boolean;
    keepDays: number;
    canExport: boolean;
};

type Who = { kind: 'person'; name: string; avatar: string | null } | { kind: 'mark'; name: string } | { kind: 'workflow'; name: string };

type From = {
    icon: FilledIconName | null;
    logo: string | null;
    label: string;
    extra: string | null;
};

type Row = { type: 'day'; key: string; label: string; count: number } | { type: 'entry'; key: number; entry: Entry };

const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
const fullFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });

const toneDot: Record<Entry['tone'], string> = {
    neutral: '',
    good: 'bg-status-live',
    warn: 'bg-status-pending',
    bad: 'bg-status-down',
};

const dateField =
    'h-8 cursor-text rounded-[8px] border-[0.5px] border-edge-control bg-surface-control px-2 font-ui text-[13px]/5 text-fg-secondary outline-none focus-visible:outline-2 focus-visible:outline-(--ds-ring) [color-scheme:dark]';

function capital(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
}

function who(entry: Entry): Who {
    if (entry.user?.support) return { kind: 'mark', name: entry.user.name };
    if (entry.user) {
        return { kind: 'person', name: entry.user.name, avatar: entry.user.avatar };
    }
    if (entry.via.workflow) {
        return { kind: 'workflow', name: entry.via.workflow };
    }

    return { kind: 'mark', name: trans('Automatic') };
}

function from(entry: Entry): From {
    const { source, client } = entry.via;
    const origin = entry.origin;
    const base = { icon: null, logo: null, extra: null };

    switch (source) {
        case 'support':
            return { ...base, icon: 'globe-fill', label: trans('Support access') };
        case 'mcp':
            return {
                ...base,
                icon: client?.toLowerCase().includes('claude') ? null : 'sparkle-fill',
                logo: client?.toLowerCase().includes('claude') ? 'claude' : null,
                label: client ? trans('MCP (:client)', { client }) : trans('MCP'),
            };
        case 'api':
            return { ...base, icon: 'terminal-fill', label: client ? trans('API (:client)', { client }) : trans('API') };
        case 'chat':
            return {
                ...base,
                logo: client,
                label: ({ slack: 'Slack', discord: 'Discord', telegram: 'Telegram', teams: 'Microsoft Teams' } as Record<string, string>)[client ?? ''] ?? trans('Chat'),
            };
        case 'workflow':
            return { ...base, icon: 'branch-fill', label: trans('Workflow') };
        case 'machine':
            return { ...base, icon: 'machines-fill', label: trans('Machine') };
        case 'web':
            return { ...base, icon: 'globe-fill', label: origin?.device ?? trans('Web'), extra: origin?.ip ?? null };
    }
    if (entry.action.startsWith('monitor.')) {
        return { ...base, icon: 'monitors-fill', label: trans('Monitor') };
    }
    if (entry.action.startsWith('backup')) {
        return { ...base, icon: 'activity-fill', label: trans('Backup schedule') };
    }
    if (/^(service|machine)\./.test(entry.action)) {
        return { ...base, icon: 'activity-fill', label: trans('Health checks') };
    }

    return { ...base, icon: 'activity-fill', label: trans('Automatic') };
}

async function copy(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
    } catch {
        return;
    }
}

/** Day rows: dates are in the viewer's time zone, so only the browser groups them. */
function groupRows(entries: Entry[]): Row[] {
    const out: Row[] = [];
    let previous = '';
    let day: { count: number } | null = null;
    const now = Date.now();
    const today = new Date(now).toDateString();
    const yesterday = new Date(now - 86_400_000).toDateString();
    const thisYear = new Date(now).getFullYear();

    for (const entry of entries) {
        const date = new Date(entry.at);
        const key = date.toDateString();
        if (key !== previous) {
            const row = {
                type: 'day' as const,
                key: `day-${entry.id}`,
                count: 0,
                label:
                    key === today
                        ? trans('Today')
                        : key === yesterday
                          ? trans('Yesterday')
                          : date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: date.getFullYear() === thisYear ? undefined : 'numeric' }),
            };
            out.push(row);
            day = row;
            previous = key;
        }
        if (day) day.count++;
        out.push({ type: 'entry', key: entry.id, entry });
    }

    return out;
}

function timeZone(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export default function Activity({ workspace, machines, people, groups, filters, entries: freshEntries, hasMore, keepDays, canExport }: Props) {
    const mounted = useMounted();
    const [entries, setEntries] = useState<Entry[]>([...freshEntries]);
    const [more, setMore] = useState(hasMore);
    const [loading, setLoading] = useState(false);
    const loadingRef = useRef(false);
    const [search, setSearch] = useState(filters.q ?? '');
    const [custom, setCustom] = useState(filters.from !== null || filters.to !== null);

    const activityUrl = onWorkspace(activityRoutes.index(workspace.slug)).url;

    useWatch(freshEntries, (fresh) => {
        if (loadingRef.current) {
            setEntries((list) => [...list, ...fresh]);
            loadingRef.current = false;
            setLoading(false);
        } else {
            setEntries([...fresh]);
        }
        setMore(hasMore);
    });

    function query(changes: Partial<Filters> & { before?: number }): Record<string, string | number> {
        const next = { ...filters, ...changes };
        const out: Record<string, string | number> = {};
        for (const [key, value] of Object.entries(next)) {
            if (value !== null && value !== undefined && value !== '') {
                out[key] = value;
            }
        }
        if (next.when || next.from || next.to) {
            out.tz = timeZone();
        }

        return out;
    }

    const filtered = Object.values(filters).some((value) => value !== null);

    const exportHref = (() => {
        const base = onWorkspace(activityRoutes.export(workspace.slug)).url;
        // The time zone only exists in the browser.
        if (!mounted) return base;
        const params = new URLSearchParams(Object.entries(query({})).map(([k, v]) => [k, String(v)])).toString();

        return params ? `${base}?${params}` : base;
    })();

    function apply(changes: Partial<Filters>): void {
        // A filtered result always replaces the list, even while "Show older" is loading.
        loadingRef.current = false;
        setLoading(false);
        router.get(activityUrl, query(changes), {
            preserveState: true,
            preserveScroll: true,
            replace: true,
            only: ['entries', 'hasMore', 'filters'],
        });
    }

    const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const applyRef = useRef(apply);
    const filtersRef = useRef(filters);
    useEffect(() => {
        applyRef.current = apply;
        filtersRef.current = filters;
    });
    useEffect(() => {
        const timer = searchTimer;

        return () => clearTimeout(timer.current);
    }, []);

    function onSearch(value: string): void {
        setSearch(value);
        clearTimeout(searchTimer.current);
        searchTimer.current = setTimeout(() => {
            const q = value.trim() || null;
            if (q !== filtersRef.current.q) applyRef.current({ q });
        }, 300);
    }

    function clearFilters(): void {
        setCustom(false);
        setSearch('');
        clearTimeout(searchTimer.current);
        apply({ who: null, person: null, group: null, machine: null, agent: null, when: null, from: null, to: null, q: null });
    }

    function loadMore(): void {
        const last = entries.at(-1);
        if (!last || loading) return;
        loadingRef.current = true;
        setLoading(true);
        let succeeded = false;
        router.get(activityUrl, query({ before: last.id }), {
            preserveUrl: true,
            preserveState: true,
            preserveScroll: true,
            replace: true,
            only: ['entries', 'hasMore'],
            onSuccess: () => {
                succeeded = true;
            },
            // On success the new entries clear the flag; a cancelled, failed or invalid visit clears it here.
            onFinish: () => {
                if (succeeded) return;
                loadingRef.current = false;
                setLoading(false);
            },
        });
    }

    const members = people.filter((p) => !p.left);
    const former = people.filter((p) => p.left);

    const whoLabel = (() => {
        const person = people.find((p) => p.value === filters.person);
        if (person) return person.name;

        return filters.who === 'people'
            ? trans('People')
            : filters.who === 'system'
              ? trans('Automatic')
              : filters.who === 'support'
                ? trans('ServerOS Support')
                : trans('Everyone');
    })();

    const groupLabel = groups.find((g) => g.value === filters.group)?.label ?? trans('Everything');

    const whenOptions = [
        { value: null, label: trans('Any time') },
        { value: 'today', label: trans('Today') },
        { value: '7d', label: trans('Last 7 days') },
        { value: '30d', label: trans('Last 30 days') },
    ] as const;

    const whenLabel = custom ? trans('Custom range') : (whenOptions.find((o) => o.value === filters.when)?.label ?? trans('Any time'));

    const machineLabel = machines.find((m) => m.id === filters.machine)?.name ?? trans('All machines');

    const agentOptions: { value: Agent; label: string }[] = [
        { value: 'any', label: trans('Any agent') },
        { value: 'fixes', label: trans('Fixes agent') },
        { value: 'assistant', label: trans('Ask AI') },
        { value: 'mcp', label: trans('MCP clients') },
        { value: 'api', label: trans('API keys') },
        { value: 'task', label: trans('Coding agents') },
    ];
    const agentLabel = agentOptions.find((o) => o.value === filters.agent)?.label ?? trans('People and agents');

    function chooseWhen(when: When | null): void {
        setCustom(false);
        apply({ when, from: null, to: null });
    }

    function chooseCustom(): void {
        setCustom(true);
        if (filters.when) apply({ when: null });
    }

    const rows: Row[] = mounted ? groupRows(entries) : entries.map((entry) => ({ type: 'entry', key: entry.id, entry }));

    function machineHref(id: number): string {
        return onWorkspace(machinesRoutes.show({ workspace: workspace.slug, machine: id })).url;
    }

    const whoOptions = [
        { value: null, label: trans('Everyone') },
        { value: 'people', label: trans('People') },
        { value: 'system', label: trans('Automatic') },
        { value: 'support', label: trans('ServerOS Support') },
    ] as const;

    return (
        <>
            <Head title={trans('Activity')} />

            <DashHeader
                crumbs={[{ label: trans('Activity') }]}
                actions={
                    <>
                        {filtered ? (
                            <button
                                type="button"
                                className="h-8 cursor-pointer rounded-[8px] px-2.5 text-[13px]/5 font-medium text-fg-tertiary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                onClick={clearFilters}
                            >
                                {trans('Clear filters')}
                            </button>
                        ) : null}
                        {canExport ? (
                            <a href={exportHref} className="dash-button dash-button--secondary" title={trans('Download what’s shown as a CSV')} download>
                                <FilledIcon name="download" />
                                {trans('Export CSV')}
                            </a>
                        ) : null}
                    </>
                }
            />

            <div className="flex min-h-full flex-col">
                <div className="flex min-h-14 flex-wrap items-center gap-2 px-5 py-3">
                    <SearchWell value={search} onValueChange={onSearch} placeholder={trans('Search activity, like “restarted” or “db-1”')} width={340} className="max-sm:w-full!" />

                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <ToolbarButton icon="user-fill" label={whoLabel} menu active={filters.who !== null || filters.person !== null} />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="max-h-96 min-w-52 overflow-y-auto font-ui" align="start">
                            {whoOptions.map((option) => (
                                <DropdownMenuItem key={option.label} onSelect={() => apply({ who: option.value, person: null })}>
                                    {option.label}
                                    {filters.who === option.value && filters.person === null ? <Check className="ml-auto size-3.5" /> : null}
                                </DropdownMenuItem>
                            ))}
                            {members.length ? (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuLabel className="text-xs font-medium text-fg-muted">{trans('Members')}</DropdownMenuLabel>
                                    {members.map((person) => (
                                        <DropdownMenuItem key={person.value} onSelect={() => apply({ who: null, person: person.value })}>
                                            <DashAvatar src={person.avatar} name={person.name} />
                                            <span className="truncate">{person.name}</span>
                                            {filters.person === person.value ? <Check className="ml-auto size-3.5" /> : null}
                                        </DropdownMenuItem>
                                    ))}
                                </>
                            ) : null}
                            {former.length ? (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuLabel className="text-xs font-medium text-fg-muted">{trans('Former members')}</DropdownMenuLabel>
                                    {former.map((person) => (
                                        <DropdownMenuItem key={person.value} onSelect={() => apply({ who: null, person: person.value })}>
                                            <DashAvatar src={person.avatar} name={person.name} />
                                            <span className="truncate">{trans(':name (left)', { name: person.name })}</span>
                                            {filters.person === person.value ? <Check className="ml-auto size-3.5" /> : null}
                                        </DropdownMenuItem>
                                    ))}
                                </>
                            ) : null}
                        </DropdownMenuContent>
                    </DropdownMenu>

                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <ToolbarButton icon="layers-fill" label={groupLabel} menu active={filters.group !== null} />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="min-w-52 font-ui" align="start">
                            <DropdownMenuItem onSelect={() => apply({ group: null })}>
                                {trans('Everything')}
                                {filters.group === null ? <Check className="ml-auto size-3.5" /> : null}
                            </DropdownMenuItem>
                            {groups.map((group) => (
                                <DropdownMenuItem key={group.value} onSelect={() => apply({ group: group.value })}>
                                    {group.label}
                                    {filters.group === group.value ? <Check className="ml-auto size-3.5" /> : null}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>

                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <ToolbarButton icon="sparkle-fill" label={agentLabel} menu active={(filters.agent ?? null) !== null} />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="min-w-52 font-ui" align="start">
                            <DropdownMenuItem onSelect={() => apply({ agent: null })}>
                                {trans('People and agents')}
                                {(filters.agent ?? null) === null ? <Check className="ml-auto size-3.5" /> : null}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            {agentOptions.map((option) => (
                                <DropdownMenuItem key={option.value} onSelect={() => apply({ agent: option.value })}>
                                    {option.label}
                                    {filters.agent === option.value ? <Check className="ml-auto size-3.5" /> : null}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>

                    {machines.length > 1 ? (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <ToolbarButton icon="machines-fill" label={machineLabel} menu active={filters.machine !== null} />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="max-h-80 min-w-44 overflow-y-auto font-ui" align="start">
                                <DropdownMenuItem onSelect={() => apply({ machine: null })}>
                                    {trans('All machines')}
                                    {filters.machine === null ? <Check className="ml-auto size-3.5" /> : null}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                {machines.map((machine) => (
                                    <DropdownMenuItem key={machine.id} onSelect={() => apply({ machine: machine.id })}>
                                        <BrandLogo name={machine.provider} />
                                        {machine.name}
                                        {filters.machine === machine.id ? <Check className="ml-auto size-3.5" /> : null}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    ) : null}

                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <ToolbarButton icon="activity-fill" label={whenLabel} menu active={custom || filters.when !== null} />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="min-w-44 font-ui" align="start">
                            {whenOptions.map((option) => (
                                <DropdownMenuItem key={option.label} onSelect={() => chooseWhen(option.value)}>
                                    {option.label}
                                    {!custom && filters.when === option.value ? <Check className="ml-auto size-3.5" /> : null}
                                </DropdownMenuItem>
                            ))}
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={chooseCustom}>
                                {trans('Custom range…')}
                                {custom ? <Check className="ml-auto size-3.5" /> : null}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>

                    {custom ? (
                        <>
                            <label className="sr-only" htmlFor="activity-from">
                                {trans('From')}
                            </label>
                            <input
                                id="activity-from"
                                type="date"
                                className={dateField}
                                title={trans('From')}
                                defaultValue={filters.from ?? ''}
                                key={`from-${filters.from ?? ''}`}
                                max={filters.to ?? undefined}
                                onChange={(e) => apply({ from: e.target.value || null })}
                            />
                            <label className="sr-only" htmlFor="activity-to">
                                {trans('To')}
                            </label>
                            <input
                                id="activity-to"
                                type="date"
                                className={dateField}
                                title={trans('To')}
                                defaultValue={filters.to ?? ''}
                                key={`to-${filters.to ?? ''}`}
                                min={filters.from ?? undefined}
                                onChange={(e) => apply({ to: e.target.value || null })}
                            />
                        </>
                    ) : null}

                    <span className="min-w-0 flex-1" />
                    <span className="text-[12px]/4 text-fg-muted">{trans('Kept for :days days', { days: String(keepDays) })}</span>
                </div>

                {entries.length === 0 ? (
                    <div className="flex flex-1 flex-col items-center justify-center border-t-[0.5px] border-edge-tabs px-6 py-20 text-center">
                        <span
                            className="flex size-10 items-center justify-center rounded-[10px] border-[0.5px] border-edge-control bg-surface-raised text-fg-tertiary shadow-tile"
                            aria-hidden="true"
                        >
                            <FilledIcon name="activity-fill" size={20} />
                        </span>
                        <h2 className="mt-4 text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{filtered ? trans('Nothing matches') : trans('Nothing yet')}</h2>
                        <p className="mt-1 max-w-sm text-[13px]/5 text-fg-tertiary">
                            {trans('Deploys, restarts, console commands, settings changes, machines going quiet and monitors going down all show up here.')}
                        </p>
                    </div>
                ) : (
                    <>
                        <DashTable
                            className="border-t-[0.5px] border-edge-tabs"
                            head={
                                <>
                                    <DashTh icon="activity-fill" width={84} first>
                                        {trans('When')}
                                    </DashTh>
                                    <DashTh icon="user-fill" width={200}>
                                        {trans('Who')}
                                    </DashTh>
                                    <DashTh icon="activity-fill" width={398}>
                                        {trans('What')}
                                    </DashTh>
                                    <DashTh icon="machines-fill" width={136}>
                                        {trans('Machine')}
                                    </DashTh>
                                    <DashTh icon="globe-fill" fill>
                                        {trans('From')}
                                    </DashTh>
                                </>
                            }
                        >
                            {rows.map((row) => {
                                if (row.type === 'day') {
                                    return (
                                        <tr key={row.key}>
                                            <td colSpan={5} className="h-8 border-b-[0.5px] border-edge bg-surface-card-footer p-0 pl-5">
                                                <span className="flex items-center gap-2 text-[12.5px]/4">
                                                    <span className="font-medium tracking-[-0.005em] text-fg-primary">{row.label}</span>
                                                    <span className="text-[12px] text-fg-faint">{row.count === 1 ? trans('1 event') : trans(':count events', { count: String(row.count) })}</span>
                                                </span>
                                            </td>
                                        </tr>
                                    );
                                }
                                const entry = row.entry;
                                const actor = who(entry);
                                const source = from(entry);
                                const origin = entry.origin;

                                return (
                                    <DashTr key={row.key}>
                                        <DashTd first>
                                            <time className="font-ui-mono text-[12px]/4 text-fg-tertiary" dateTime={entry.at} title={mounted ? fullFormat.format(new Date(entry.at)) : undefined}>
                                                {mounted ? timeFormat.format(new Date(entry.at)) : ''}
                                            </time>
                                        </DashTd>
                                        <DashTd>
                                            {actor.kind === 'person' ? (
                                                <DashAvatar src={actor.avatar} name={actor.name} />
                                            ) : (
                                                <span
                                                    className="flex size-5 shrink-0 items-center justify-center rounded-[5px] bg-[#e9e9e9] text-fg-primary shadow-[0_1px_1.5px_rgb(0_0_0/0.45),inset_0_1px_0_rgb(255_255_255/0.05)] dark:bg-[#262626]"
                                                    aria-hidden="true"
                                                >
                                                    {actor.kind === 'workflow' ? (
                                                        <FilledIcon name="branch-fill" size={12} className="text-fg-tertiary" />
                                                    ) : (
                                                        <span className="flex h-[13.5px] w-3 [&>svg]:size-full" dangerouslySetInnerHTML={{ __html: serverosMark }} />
                                                    )}
                                                </span>
                                            )}
                                            <span className="max-w-[150px] truncate font-medium tracking-[-0.01em] text-fg-primary" title={actor.name}>
                                                {actor.name}
                                            </span>
                                        </DashTd>
                                        <DashTd>
                                            <span className="flex max-w-[370px] min-w-0 items-center" title={entry.detail ?? undefined}>
                                                {toneDot[entry.tone] ? <span className={cn('mr-2 size-1.5 shrink-0 rounded-full', toneDot[entry.tone])} aria-hidden="true" /> : null}
                                                <span className="min-w-0 truncate tracking-[-0.005em] text-fg-tertiary">
                                                    {entry.leads ? (
                                                        <>
                                                            <span className="font-medium text-fg-primary">{entry.subject}</span>
                                                            {' ' + entry.verb}
                                                        </>
                                                    ) : (
                                                        <>
                                                            {capital(entry.verb)}
                                                            {entry.subject ? (
                                                                <>
                                                                    {' '}
                                                                    <span className="font-medium text-fg-primary">{entry.subject}</span>
                                                                </>
                                                            ) : null}
                                                        </>
                                                    )}
                                                    {entry.after ? ` ${entry.after}` : null}
                                                </span>
                                                {entry.detail ? (
                                                    <span className="ml-2 flex h-[18px] max-w-[140px] min-w-0 shrink-0 items-center rounded-[4px] border-[0.5px] border-edge-control bg-surface-raised px-[5px] font-ui-mono text-[11px]/3.5 text-fg-tertiary">
                                                        <span className="truncate">{entry.detail}</span>
                                                    </span>
                                                ) : null}
                                            </span>
                                        </DashTd>
                                        <DashTd>
                                            {entry.machine ? (
                                                <Link href={machineHref(entry.machine.id)} className="flex min-w-0 items-center gap-2 font-medium tracking-[-0.01em] hover:text-fg-primary">
                                                    <BrandLogo name={entry.machine.provider} />
                                                    <span className="max-w-[90px] truncate">{entry.machine.name}</span>
                                                </Link>
                                            ) : (
                                                <span className="font-medium text-fg-faint">–</span>
                                            )}
                                        </DashTd>
                                        <DashTd>
                                            <span className="flex min-w-0 items-center gap-[7px]">
                                                {source.logo ? (
                                                    <BrandLogo name={source.logo} size={14} />
                                                ) : source.icon ? (
                                                    <FilledIcon name={source.icon} size={14} className="text-fg-muted" />
                                                ) : null}
                                                <span className="truncate text-[12.5px]/4 font-medium tracking-[-0.005em]" title={origin?.userAgent ?? undefined}>
                                                    {source.label}
                                                </span>
                                                {source.extra ? <span className="font-ui-mono text-[11.5px]/4 text-fg-faint">{source.extra}</span> : null}
                                            </span>
                                            <span className="min-w-0 flex-1" />
                                            {origin ? (
                                                <DropdownMenu>
                                                    <DropdownMenuTrigger asChild>
                                                        <button
                                                            type="button"
                                                            className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[6px] text-fg-muted hover:bg-surface-raised hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-surface-raised"
                                                            aria-label={trans('Where this came from')}
                                                        >
                                                            <Ellipsis className="size-4" />
                                                        </button>
                                                    </DropdownMenuTrigger>
                                                    <DropdownMenuContent className="max-w-80 min-w-56 font-ui" align="end">
                                                        <DropdownMenuLabel className="flex flex-col gap-0.5 text-[12px]/4 font-normal text-fg-tertiary">
                                                            <span className="font-medium text-fg-secondary">{fullFormat.format(new Date(entry.at))}</span>
                                                            {origin.userAgent ? <span className="break-words">{origin.userAgent}</span> : null}
                                                            {!origin.userAgent && !origin.ip && !origin.requestId ? <span>{trans('Nothing recorded about where this came from.')}</span> : null}
                                                        </DropdownMenuLabel>
                                                        {origin.ip || origin.requestId || entry.machine ? <DropdownMenuSeparator /> : null}
                                                        {origin.ip ? (
                                                            <DropdownMenuItem onSelect={() => void copy(origin.ip as string)}>{trans('Copy IP address :ip', { ip: origin.ip })}</DropdownMenuItem>
                                                        ) : null}
                                                        {origin.requestId ? (
                                                            <DropdownMenuItem onSelect={() => void copy(origin.requestId as string)}>
                                                                {trans('Copy reference :id', { id: origin.requestId.slice(0, 8) })}
                                                            </DropdownMenuItem>
                                                        ) : null}
                                                        {entry.machine ? (
                                                            <DropdownMenuItem onSelect={() => router.visit(machineHref((entry.machine as { id: number }).id))}>
                                                                {trans('Open :name', { name: entry.machine.name })}
                                                            </DropdownMenuItem>
                                                        ) : null}
                                                    </DropdownMenuContent>
                                                </DropdownMenu>
                                            ) : null}
                                        </DashTd>
                                    </DashTr>
                                );
                            })}
                        </DashTable>

                        {more ? (
                            <div className="flex justify-center py-3.5">
                                <button type="button" className="dash-button dash-button--secondary" disabled={loading} onClick={loadMore}>
                                    {loading ? trans('Loading…') : trans('Show older')}
                                </button>
                            </div>
                        ) : null}
                    </>
                )}
            </div>
        </>
    );
}
