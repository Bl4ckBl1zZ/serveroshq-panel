/** resources/js/pages/workspace/Machines.vue */
import { Check, Ellipsis, X } from 'lucide-react';
import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ComponentType, MouseEvent, ReactNode } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTab from '@/ui/components/dash/DashTab';
import DashTable from '@/ui/components/dash/DashTable';
import DashTabs from '@/ui/components/dash/DashTabs';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import EmptyArt from '@/ui/components/dash/EmptyArt';
import SearchWell from '@/ui/components/dash/SearchWell';
import type { SearchWellHandle } from '@/ui/components/dash/SearchWell';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import TablePagination from '@/ui/components/dash/TablePagination';
import ToolbarButton from '@/ui/components/dash/ToolbarButton';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import InputError from '@/ui/components/InputError';
import ClearDataDialog from '@/ui/components/machines/ClearDataDialog';
import MachineLogoStack from '@/ui/components/machines/MachineLogoStack';
import ServiceLogo from '@/ui/components/machines/ServiceLogo';
import UsageMeter from '@/ui/components/machines/UsageMeter';
import { diskOf, memoryOf, reporting, sizePair, staleBackup, updatedAgo } from '@/ui/components/machines/machineFormat';
import { environmentLabels } from '@/ui/components/machines/machines';
import type { Environment, Machine } from '@/ui/components/machines/machines';
import SavedViewCreate from '@/ui/components/saved-views/SavedViewCreate';
import SavedViewTab from '@/ui/components/saved-views/SavedViewTab';
import TagChip from '@/ui/components/tags/TagChip';
import TagFilter from '@/ui/components/tags/TagFilter';
import TagPicker from '@/ui/components/tags/TagPicker';
import { matchesTags, tagFilterFromUrl, tagFilterToUrl } from '@/ui/components/tags/tags';
import type { Tag, TagMatch } from '@/ui/components/tags/tags';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import ConnectMachineButton from '@/ui/components/workspace/ConnectMachineButton';
import type { ConnectMachineButtonHandle } from '@/ui/components/workspace/ConnectMachineButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import { usePagination } from '@/ui/composables/usePagination';
import { initialSavedViewFilters, useSavedViews, type SavedView, type SavedViewSummaryRow } from '@/ui/composables/useSavedViews';
import { useWhenVisible } from '@/ui/composables/useWhenVisible';
import { packageModules } from '@/ui/extensions';
import { fixed } from '@/ui/lib/formatting';
import { useMounted, useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, usePage } from '@/ui/lib/inertia';
import { fieldLabel } from '@/ui/lib/machinePolicies';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import metadataRoutes from '@/ui/routes/workspace/machines/metadata';
import settingsRoutes from '@/ui/routes/workspace/settings';
import tagRoutes from '@/ui/routes/workspace/tags';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

// What a package adds under the empty state's Connect button.
const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots/workspace/Machines/empty');

type Props = {
    workspace: Workspace;
    machines: Machine[];
    tags: Tag[];
    savedViews: SavedView<MachineView>[];
    activeView: number | null;
    fleetStatus: { live: boolean };
};

type EnvironmentFilter = Environment | 'all';
type SortKey = 'cpu' | 'memory' | 'name';

type MachineView = {
    q: string | null;
    env: EnvironmentFilter;
    provider: string | null;
    region: string | null;
    tier: string | null;
    tags: string[];
    match: TagMatch;
    group: string | null;
    sort: SortKey;
};

const defaults: MachineView = { q: null, env: 'all', provider: null, region: null, tier: null, tags: [], match: 'any', group: null, sort: 'cpu' };
const details = ['provider', 'region', 'tier'] as const;

function detailsOf(filters: MachineView): Record<string, string> {
    const result: Record<string, string> = {};
    for (const field of details) if (filters[field]) result[field] = filters[field];
    return result;
}

type Summary = {
    count: number;
    providers: number;
    online: number;
    cpu: number | null;
    memory: { used: number; total: number; percent: number } | null;
    disk: { used: number; total: number; percent: number } | null;
    services: number;
    never: number;
};

type GroupRow = {
    kind: 'group';
    key: string;
    id: number;
    name: string;
    tag: Tag | null;
    open: boolean;
    machines: Machine[];
    summary: Summary;
};
type MachineRowEntry = {
    kind: 'machine';
    key: string;
    machine: Machine;
    nested: boolean;
};

const environmentIcons: Record<EnvironmentFilter, FilledIconName> = {
    all: 'machines-fill',
    production: 'layers-fill',
    staging: 'branch-fill',
    development: 'code-fill',
};

const environmentDots: Record<Environment, string> = {
    production: 'bg-dash-blue',
    staging: 'bg-[#f5a833]',
    development: 'bg-fg-muted',
};

const storageKey = 'serveros:open-machine-sections';

function noSubscription(): () => void {
    return () => {};
}

function readOpen(): Set<number> {
    try {
        return new Set(JSON.parse(localStorage.getItem(storageKey) ?? '[]'));
    } catch {
        return new Set();
    }
}

function detailValue(machine: Machine, field: string): string | null {
    const value = field === 'provider' ? machine.provider : field === 'region' ? machine.region : field === 'tier' ? machine.tier : null;

    return value ? value : null;
}

function tagsOf(machine: Machine): Tag[] {
    return machine.tags ?? [];
}

function settingUp(machine: Machine): boolean {
    return !!machine.setup;
}

function sortKey(machine: Machine): number {
    if (settingUp(machine)) return 0;
    if (machine.connection === 'offline') return 2;

    return 1;
}

const comparators: Record<SortKey, (a: Machine, b: Machine) => number> = {
    cpu: (a, b) => (b.cpu ?? -1) - (a.cpu ?? -1) || a.name.localeCompare(b.name),
    memory: (a, b) => (b.memoryMb ?? -1) - (a.memoryMb ?? -1),
    name: (a, b) => a.name.localeCompare(b.name),
};

function hash(text: string): number {
    let h = 0;
    for (const char of text) h = (h * 31 + char.charCodeAt(0)) % 2_000_000_000;

    return h;
}

function hasBackup(machine: Machine): boolean {
    return !!machine.lastBackupAt;
}

function summarize(list: Machine[]): Summary {
    const live = list.filter((m) => reporting(m) && !settingUp(m));
    const cpus = live.map((m) => m.cpu).filter((cpu): cpu is number => cpu !== null);
    const memories = live.map(memoryOf).filter((m): m is NonNullable<typeof m> => m !== null);
    const disks = live.map(diskOf).filter((d): d is NonNullable<typeof d> => d !== null);
    const memory = memories.length
        ? {
              used: memories.reduce((sum, m) => sum + m.used, 0),
              total: memories.reduce((sum, m) => sum + m.total, 0),
              percent: 0,
          }
        : null;
    const disk = disks.length
        ? {
              used: disks.reduce((sum, d) => sum + d.used, 0),
              total: disks.reduce((sum, d) => sum + d.total, 0),
              percent: 0,
          }
        : null;
    if (memory) memory.percent = (memory.used / memory.total) * 100;
    if (disk) disk.percent = (disk.used / disk.total) * 100;

    return {
        count: list.length,
        providers: new Set(list.map((m) => m.provider)).size,
        online: list.filter((m) => reporting(m)).length,
        cpu: cpus.length ? Math.round(cpus.reduce((sum, cpu) => sum + cpu, 0) / cpus.length) : null,
        memory,
        disk,
        services: list.reduce((sum, m) => sum + (m.services ?? 0), 0),
        never: list.filter((m) => !settingUp(m) && !hasBackup(m)).length,
    };
}

/** The tag a machine has in a scope, if any. */
function scopedTag(machine: Machine, scope: string): Tag | null {
    return tagsOf(machine).find((tag) => tag.scope === scope) ?? null;
}

function pair(value: { used: number; total: number }) {
    return sizePair(value.used, value.total);
}

function formatBytes(bytes: number | undefined): string {
    if (!bytes || bytes < 0) return trans('Unknown');

    return `${fixed(bytes / 1024 ** 3)} GiB`;
}

function connectionLine(machine: Machine): { text: string; tone: string } {
    if (machine.maintenance) return { text: trans('In maintenance'), tone: 'text-[#f5a833]' };
    if (machine.connection === 'offline') return { text: trans('Daemon offline'), tone: 'text-[#f0695a]' };
    if (machine.connection === 'degraded') return { text: trans('Daemon delayed'), tone: 'text-[#f5a833]' };
    if (machine.connection === 'connecting') return { text: trans('Connecting daemon…'), tone: 'text-fg-faint' };

    return { text: machine.ip, tone: 'text-fg-faint' };
}

function logosOf(machine: Machine) {
    return (machine.inventory?.services ?? [])
        .filter((service) => !service.hidden)
        .map((service) => ({
            key: service.key,
            name: [service.label, service.app, service.name, service.found].filter(Boolean).join(' '),
            // What someone called it, the app, what was found, then the unit.
            title: service.label || service.app || service.found || service.name,
            src: service.icon,
        }));
}

/** The selected machines among those on screen. Selection is by id, since names can repeat. */
export function selectedOnScreen(visible: Machine[], selected: number[]): Machine[] {
    return visible.filter((machine) => !!machine.id && selected.includes(machine.id));
}

/** Date.now() out of render's sight: only timers and handlers call it. */
function clockNow(): number {
    return Date.now();
}

// Only the age label and backup indicators need to render on each tick.
const LastTick = createContext<number | null>(null);

function MachineClock({ updatedAt, children }: { updatedAt: number | null; children: ReactNode }) {
    const [tick, setTick] = useState<number | null>(null);
    useEffect(() => {
        const clock = setInterval(() => setTick(clockNow()), 1000);
        return () => clearInterval(clock);
    }, []);

    return <LastTick value={tick ?? updatedAt}>{children}</LastTick>;
}

function LiveLabel({ updatedAt }: { updatedAt: number | null }) {
    const ago = updatedAgo(updatedAt, useContext(LastTick));

    return <span suppressHydrationWarning>{trans('Live · updated :ago ago', { ago })}</span>;
}

function BackupStatus({ machine, showTitle }: { machine: Machine; showTitle: boolean }) {
    const stale = staleBackup(machine.lastBackupAt, useContext(LastTick));
    return (
        <>
            <span className={cn('size-1.5 shrink-0 rounded-full', stale ? 'bg-[#f5a833]' : 'bg-status-live')} />
            <span className={stale ? 'text-[#f5a833]' : ''} title={showTitle && machine.lastBackupAt ? new Date(machine.lastBackupAt).toLocaleString() : undefined}>
                {machine.lastBackup}
            </span>
        </>
    );
}

export default function Machines({ workspace, machines, tags, savedViews, activeView, fleetStatus }: Props) {
    const page = usePage<{ workspaceAccess: WorkspaceAccess | null }>();
    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;
    const mounted = useMounted();

    const slug = workspace.slug;

    function machineUrl(machine: Machine, tab = ''): string {
        const base = onWorkspace(machinesRoutes.show({ workspace: slug, machine: machine.id! })).url;

        return tab ? `${base}/${tab}` : base;
    }

    const statusPageUrl = onWorkspace(settingsRoutes.statusPage(slug)).url;

    const tagScopes = [...new Set(machines.flatMap((machine) => tagsOf(machine).map((tag) => tag.scope).filter((scope): scope is string => !!scope)))].sort((a, b) => a.localeCompare(b));
    const tagIds = new Set(tags.map((tag) => String(tag.id)));
    const availableViews = savedViews.map(({ filters, ...view }) => ({
        ...view,
        filters: {
            ...filters,
            tags: filters.tags.filter((id) => tagIds.has(id)),
            group: filters.group?.startsWith('scope:') && !tagScopes.includes(filters.group.slice(6)) ? null : filters.group,
        },
    }));
    const [initial] = useState(() => initialSavedViewFilters(availableViews, activeView, defaults));
    const [search, setSearch] = useState(initial.filters.q ?? '');
    const [environment, setEnvironment] = useState(initial.filters.env);
    const [detailFilters, setDetailFilters] = useState(() => detailsOf(initial.filters));
    const [sort, setSort] = useState(initial.filters.sort);
    const [selected, setSelected] = useState<number[]>([]);
    const [groupBy, setGroupBy] = useState(initial.filters.group ?? 'none');

    // ?tags=1,2&match=all: read after hydration (the server has no address bar), then kept by the page.
    const urlSearch = useSyncExternalStore(
        noSubscription,
        () => window.location.search,
        () => '',
    );
    const initialTags = useMemo<{ tags: number[]; match: TagMatch }>(() => (urlSearch ? tagFilterFromUrl(tags) : { tags: [], match: 'any' }), [urlSearch, tags]);
    const [pickedTags, setPickedTags] = useState<number[] | null>(() => initial.fromView ? initial.filters.tags.map(Number) : null);
    const [pickedMatch, setPickedMatch] = useState<TagMatch | null>(initial.fromView ? initial.filters.match : null);
    const tagFilter = pickedTags ?? initialTags.tags;
    const tagMatch = pickedMatch ?? initialTags.match;

    const searchWell = useRef<SearchWellHandle>(null);
    const connectButton = useRef<ConnectMachineButtonHandle>(null);
    const firstConnectButton = useRef<ConnectMachineButtonHandle>(null);

    const tabs = [
        {
            value: 'all' as const,
            label: trans('All machines'),
            count: machines.length,
        },
        ...(Object.keys(environmentLabels) as Environment[]).map((value) => ({
            value,
            label: environmentLabels[value],
            count: machines.filter((machine) => machine.environment === value).length,
        })),
    ];

    const detailFields = details
        .map((field) => ({
            field,
            values: [...new Set(machines.map((machine) => detailValue(machine, field)).concat(detailFilters[field] ?? null).filter((value): value is string => value !== null))].sort((a, b) =>
                a.localeCompare(b, undefined, { numeric: true }),
            ),
        }))
        .filter((entry) => entry.values.length > 0);

    const tagCounts: Record<number, number> = {};
    for (const machine of machines) for (const tag of tagsOf(machine)) tagCounts[tag.id] = (tagCounts[tag.id] ?? 0) + 1;

    useWatch(tagScopes.join('\n'), () => {
        if (groupBy.startsWith('scope:') && !tagScopes.includes(groupBy.slice(6))) setGroupBy('none');
    });

    const views = useSavedViews<MachineView>({
        page: 'machines',
        workspace: slug,
        views: availableViews,
        active: activeView,
        defaults,
        current: {
            ...defaults, q: search.trim() || null, env: environment, ...detailFilters,
            tags: tagFilter.map(String), match: tagMatch, group: groupBy === 'none' ? null : groupBy, sort,
        },
        apply: (filters) => {
            setSearch(filters.q ?? '');
            setEnvironment(filters.env);
            setDetailFilters(detailsOf(filters));
            setPickedTags(filters.tags.map(Number));
            setPickedMatch(filters.match);
            setGroupBy(filters.group ?? 'none');
            setSort(filters.sort);
        },
    });

    useWatch(`${tagFilter.join(',')}|${tagMatch}|${views.active?.id ?? ''}`, () => tagFilterToUrl(views.active ? [] : tagFilter, tagMatch));

    function toggleFilter(field: string, value: string): void {
        setDetailFilters((current) => {
            const next = { ...current };
            if (next[field] === value) delete next[field];
            else next[field] = value;

            return next;
        });
    }

    const filterCount = Object.keys(detailFilters).length;
    const filterLabel = (() => {
        const active = Object.values(detailFilters);
        if (active.length === 0) return trans('Filter');
        if (active.length === 1) return active[0] === 'Other' ? trans('Other') : active[0];

        return trans(':count filters', { count: String(active.length) });
    })();

    const groupByLabel = groupBy === 'none' ? trans('Group') : groupBy.startsWith('scope:') ? groupBy.slice(6) : fieldLabel(groupBy);

    const sortOptions: { value: SortKey; label: string }[] = [
        { value: 'cpu', label: trans('CPU usage') },
        { value: 'memory', label: trans('Memory') },
        { value: 'name', label: trans('Name') },
    ];

    const sortLabel = sortOptions.find((option) => option.value === sort)?.label;
    const names = tags.filter((tag) => tagFilter.includes(tag.id)).map((tag) => tag.name);
    const viewSummary: SavedViewSummaryRow[] = [
        { icon: environmentIcons[environment], label: trans('Environment'), value: environment === 'all' ? trans('All') : environmentLabels[environment], empty: environment === 'all' },
        { icon: 'search-fill', label: trans('Search'), value: search.trim() || trans('None'), empty: !search.trim() },
        ...Object.entries(detailFilters).map(([field, value]) => ({ icon: 'filter-fill' as const, label: fieldLabel(field), value: value === 'Other' ? trans('Other') : value })),
        { icon: 'tag-fill', label: trans('Tags'), value: names.length > 1 && tagMatch === 'all' ? trans('All of :tags', { tags: names.join(', ') }) : names.join(', ') || trans('Any'), empty: !names.length },
        { icon: 'folder-fill', label: trans('Group by'), value: groupBy === 'none' ? trans('None') : groupByLabel, empty: groupBy === 'none' },
        { icon: 'sort-fill', label: trans('Sort'), value: sortLabel ?? trans('CPU usage'), empty: sort === 'cpu' },
    ];
    const viewName = viewSummary.filter((row) => !row.empty).map((row) => row.value).join(', ').slice(0, 60) || trans('New view');

    const query = search.trim().toLowerCase();
    const visibleMachines = machines
        .filter((machine) => environment === 'all' || machine.environment === environment)
        .filter((machine) => Object.entries(detailFilters).every(([field, value]) => detailValue(machine, field) === value))
        .filter((machine) =>
            matchesTags(
                tagsOf(machine).map((tag) => tag.id),
                tagFilter,
                tagMatch,
            ),
        )
        .filter(
            (machine) =>
                query === '' ||
                [machine.name, machine.ip, machine.provider, machine.region ?? '', machine.tier ?? '', ...tagsOf(machine).map((tag) => tag.name)].some((value) =>
                    value.toLowerCase().includes(query),
                ),
        )
        .toSorted((a, b) => sortKey(a) - sortKey(b) || comparators[sort](a, b));

    const filtering = search.trim() !== '' || environment !== 'all' || filterCount > 0 || tagFilter.length > 0;

    // Open sections are remembered on this browser; read after hydration.
    const storedOpen = useSyncExternalStore(
        noSubscription,
        () => localStorage.getItem(storageKey) ?? '[]',
        () => '[]',
    );
    const [toggledGroups, setToggledGroups] = useState<Set<number> | null>(null);
    const openGroups = useMemo(() => toggledGroups ?? (storedOpen === '[]' ? new Set<number>() : readOpen()), [toggledGroups, storedOpen]);

    function toggleGroup(id: number): void {
        const next = new Set(openGroups);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setToggledGroups(next);
        try {
            localStorage.setItem(storageKey, JSON.stringify([...next]));
        } catch {}
    }

    const totals = summarize(visibleMachines);

    const rows: (GroupRow | MachineRowEntry)[] = (() => {
        const list = visibleMachines;
        const key = groupBy;
        const sections: {
            name: string;
            tag: Tag | null;
            machines: Machine[];
        }[] = [];

        if (key.startsWith('scope:')) {
            const scope = key.slice(6);
            const byTag = new Map<number, { tag: Tag; machines: Machine[] }>();
            for (const machine of list) {
                const tag = scopedTag(machine, scope);
                if (!tag) continue;
                const entry = byTag.get(tag.id) ?? { tag, machines: [] };
                entry.machines.push(machine);
                byTag.set(tag.id, entry);
            }
            for (const { tag, machines: inTag } of [...byTag.values()].sort((a, b) =>
                a.tag.name.localeCompare(b.tag.name, undefined, {
                    numeric: true,
                }),
            ))
                sections.push({ name: tag.name, tag, machines: inTag });
        } else if (key !== 'none') {
            const values = [...new Set(list.map((m) => detailValue(m, key)).filter((v): v is string => v !== null))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
            for (const name of values)
                sections.push({
                    name,
                    tag: null,
                    machines: list.filter((m) => detailValue(m, key) === name),
                });
        }

        const groups = sections.map((section) => ({
            ...section,
            id: -(hash(`${key}|${section.name}`) + 1),
        }));
        const grouped = new Set(groups.flatMap((g) => g.machines));
        const out: (GroupRow | MachineRowEntry)[] = [];

        for (const group of groups) {
            const open = openGroups.has(group.id) || (filtering && group.machines.length > 0);
            out.push({
                kind: 'group',
                key: `group-${group.id}`,
                ...group,
                open,
                summary: summarize(group.machines),
            });
            if (open) {
                for (const machine of group.machines) {
                    out.push({
                        kind: 'machine',
                        key: `m-${machine.id ?? machine.name}`,
                        machine,
                        nested: true,
                    });
                }
            }
        }

        for (const machine of list) {
            if (grouped.has(machine)) continue;
            out.push({
                kind: 'machine',
                key: `m-${machine.id ?? machine.name}`,
                machine,
                nested: false,
            });
        }

        return out;
    })();

    // Pages only when the list isn't grouped: groups already fold it up.
    const {
        page: tablePage,
        setPage: setTablePage,
        pageSize,
        setPageSize,
        pages,
        paged: pagedRows,
        total: rowCount,
    } = usePagination(rows, 'machines', [search, environment, detailFilters, tagFilter, tagMatch, sort, groupBy]);
    const shownRows = groupBy === 'none' ? pagedRows : rows;

    const selectable = visibleMachines.filter((m) => m.id);
    const selectedMachines = selectedOnScreen(visibleMachines, selected);
    const allSelected = selectable.length > 0 && selectedMachines.length === selectable.length;
    const someSelected = selectedMachines.length > 0 && !allSelected;

    function setAllSelected(value: boolean): void {
        setSelected(value ? selectable.map((m) => m.id!) : []);
    }

    function isSelected(machine: Machine): boolean {
        return !!machine.id && selected.includes(machine.id);
    }

    function setMachineSelected(machine: Machine, value: boolean): void {
        const id = machine.id;
        if (!id) return;
        setSelected((current) => (value ? [...new Set([...current, id])] : current.filter((other) => other !== id)));
    }

    function open(machine: Machine, event?: MouseEvent): void {
        if (!machine.id) return;
        if (event && (event.metaKey || event.ctrlKey)) {
            window.open(machineUrl(machine), '_blank');

            return;
        }
        router.visit(machineUrl(machine));
    }

    const setupLabels = {
        connecting: trans('Connecting'),
        discovering: trans('Discovering'),
        securing: trans('Securing'),
    };

    const [updatedAt, setUpdatedAt] = useState<number | null>(null);

    async function copyIp(machine: Machine): Promise<void> {
        try {
            await navigator.clipboard.writeText(machine.ip);
            toast.success(trans('IP address copied'));
        } catch {
            toast.error(trans('Couldn’t copy the IP address'));
        }
    }

    const [deleting, setDeleting] = useState<Machine | null>(null);
    const [confirmingDelete, setConfirmingDelete] = useState(false);
    const [deleteProcessing, setDeleteProcessing] = useState(false);

    function askDelete(machine: Machine): void {
        setDeleting(machine);
        setConfirmingDelete(true);
    }

    function deleteMachine(): void {
        const machine = deleting;
        if (!machine?.id || deleteProcessing) return;

        router.delete(
            onWorkspace(
                machinesRoutes.destroy({
                    workspace: slug,
                    machine: machine.id,
                }),
            ).url,
            {
                preserveScroll: true,
                onStart: () => setDeleteProcessing(true),
                onFinish: () => setDeleteProcessing(false),
                onSuccess: () => {
                    setConfirmingDelete(false);
                    setSelected((current) => current.filter((id) => id !== machine.id));
                },
            },
        );
    }

    const [detailId, setDetailId] = useState<number | null>(null);
    const [detailOpen, setDetailOpen] = useState(false);
    const detail = machines.find((machine) => machine.id === detailId) ?? null;

    function showDetails(machine: Machine): void {
        setDetailId(machine.id ?? null);
        setDetailOpen(true);
    }

    const [clearOpen, setClearOpen] = useState(false);
    const clearTargets = selectedMachines.map((machine) => ({ id: machine.id!, name: machine.name }));

    const [detailsOpen, setDetailsOpen] = useState(false);
    const [detailsSaving, setDetailsSaving] = useState(false);
    const [detailsErrors, setDetailsErrors] = useState<Record<string, string>>({});
    const [detailsForm, setDetailsForm] = useState({
        provider: '',
        region: '',
        tier: '',
    });

    function editDetails(): void {
        setDetailsForm({
            provider: '',
            region: '',
            tier: '',
        });
        setDetailsErrors({});
        setDetailsOpen(true);
    }

    function saveDetails(): void {
        const form = detailsForm;
        const filled = (value: string) => (value.trim() === '' ? {} : null);
        const payload = {
            machines: clearTargets.map((machine) => machine.id),
            ...(filled(form.provider) ?? { provider: form.provider.trim() }),
            ...(filled(form.region) ?? { region: form.region.trim() }),
            ...(filled(form.tier) ?? { tier: form.tier.trim() }),
        };
        router.post(onWorkspace(metadataRoutes.bulk(slug)).url, payload, {
            preserveScroll: true,
            preserveState: true,
            onStart: () => setDetailsSaving(true),
            onFinish: () => setDetailsSaving(false),
            onError: (bag) => setDetailsErrors(bag as Record<string, string>),
            onSuccess: () => {
                setDetailsOpen(false);
                setSelected([]);
            },
        });
    }

    const [tagOpen, setTagOpen] = useState(false);
    const [tagSaving, setTagSaving] = useState(false);
    const [tagErrors, setTagErrors] = useState<Record<string, string>>({});
    const [tagAdd, setTagAdd] = useState<string[]>([]);
    const [tagRemove, setTagRemove] = useState<number[]>([]);

    /** Tags on the selected machines, with how many of them have each. */
    const selectedTags = (() => {
        const found = new Map<number, { tag: Tag; count: number }>();
        for (const machine of selectedMachines) {
            for (const tag of tagsOf(machine)) {
                const entry = found.get(tag.id) ?? { tag, count: 0 };
                entry.count++;
                found.set(tag.id, entry);
            }
        }

        return [...found.values()].sort((a, b) => a.tag.name.localeCompare(b.tag.name));
    })();

    function editTags(): void {
        setTagAdd([]);
        setTagRemove([]);
        setTagErrors({});
        setTagOpen(true);
    }

    function toggleRemove(id: number): void {
        setTagRemove((current) => (current.includes(id) ? current.filter((other) => other !== id) : [...current, id]));
    }

    function saveTags(): void {
        if (tagAdd.length === 0 && tagRemove.length === 0) {
            setTagOpen(false);

            return;
        }
        router.post(
            onWorkspace(tagRoutes.assign(slug)).url,
            {
                type: 'machine',
                ids: clearTargets.map((machine) => machine.id),
                add: tagAdd,
                remove: tagRemove,
            },
            {
                preserveScroll: true,
                preserveState: true,
                onStart: () => setTagSaving(true),
                onFinish: () => setTagSaving(false),
                onError: (bag) => setTagErrors(bag as Record<string, string>),
                onSuccess: () => {
                    setTagOpen(false);
                    setSelected([]);
                },
            },
        );
    }

    const whenVisible = useWhenVisible();
    const machinesNow = useRef(machines);
    useEffect(() => {
        machinesNow.current = machines;
    });

    // ?connect=1 opens the dialog once its button is on screen (the header's
    // actions render through a portal, a render after the page mounts).
    const connectPending = useRef(false);
    useEffect(() => {
        if (!connectPending.current) return;
        const button = connectButton.current ?? firstConnectButton.current;
        if (!button) return;
        connectPending.current = false;
        void button.connect();
    });

    useEffect(() => {
        function onKeydown(event: KeyboardEvent): void {
            const target = event.target as HTMLElement | null;
            const typing = target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '');

            if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                searchWell.current?.focus();
            }
        }

        let stopped = false;
        let setupTimer: ReturnType<typeof setTimeout> | undefined;

        function markUpdated(): void {
            setUpdatedAt(clockNow());
        }

        function pollSetup(): void {
            clearTimeout(setupTimer);
            if (stopped) return;
            const busy = machinesNow.current.some((m) => m.setup || m.connection === 'connecting');
            setupTimer = setTimeout(
                () =>
                    whenVisible(() =>
                        router.reload({
                            only: ['machines'],
                            onSuccess: markUpdated,
                            onFinish: pollSetup,
                        }),
                    ),
                busy ? 3000 : 15000,
            );
        }

        markUpdated();
        window.addEventListener('keydown', onKeydown);
        pollSetup();

        const url = new URL(window.location.href);
        if (url.searchParams.get('connect') === '1') {
            url.searchParams.delete('connect');
            window.history.replaceState(window.history.state, '', url);
            connectPending.current = true;
            const button = connectButton.current ?? firstConnectButton.current;
            if (button) {
                connectPending.current = false;
                void button.connect();
            }
        }

        return () => {
            stopped = true;
            window.removeEventListener('keydown', onKeydown);
            clearTimeout(setupTimer);
        };
    }, [whenVisible]);

    const groupHeight = 51.5;

    return (
        <MachineClock updatedAt={updatedAt}>
            <Head title={trans('Machines')} />

            <DashHeader
                crumbs={[{ label: trans('Machines') }]}
                actions={
                    machines.length ? (
                        <>
                            <DashButton
                                icon="monitors-fill"
                                label={trans('Status page')}
                                href={statusPageUrl}
                                title={fleetStatus.live ? trans('Status page for every machine: live') : trans('Status page for every machine: not set up yet')}
                            />
                            <ConnectMachineButton ref={connectButton} />
                        </>
                    ) : undefined
                }
            />

            {machines.length || views.views.length ? (
                <DashTabs after={<SavedViewCreate views={views} name={viewName} summary={viewSummary} />}>
                    {tabs.map((tab) => (
                        <DashTab
                            key={tab.value}
                            label={tab.label}
                            icon={environmentIcons[tab.value]}
                            active={!views.active && environment === tab.value}
                            onClick={() => { views.leave(); setEnvironment(tab.value); }}
                            suffix={<span className="ml-0.5 text-fg-faint tabular-nums">{tab.count}</span>}
                        />
                    ))}
                    {views.views.map((view) => <SavedViewTab key={view.id} view={view} views={views} />)}
                </DashTabs>
            ) : null}
            {machines.length === 0 ? (
                <div className="flex min-h-full flex-col items-center justify-center px-6 py-16 text-center">
                    <EmptyArt kind="drop" />
                    <h2 className="mt-6 text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('No machines yet')}</h2>
                    <p className="mt-1 max-w-sm text-[13px]/5 text-pretty text-fg-tertiary">
                        {trans('Connect a server from any provider. One that already has things running is fine, nothing on it changes.')}
                    </p>
                    <ConnectMachineButton ref={firstConnectButton} className="mt-5" />
                    <ExtensionSlot name="workspace/Machines/empty" parts={slotParts} />
                </div>
            ) : (
                <>
                    <div className="flex min-h-14 flex-wrap items-center gap-2 px-5 py-3">
                        <SearchWell ref={searchWell} value={search} onValueChange={setSearch} placeholder={trans('Search machines')} width={260} shortcut="/" className="max-sm:w-full!" />

                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <ToolbarButton icon="filter-fill" label={filterLabel} active={filterCount > 0} />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal max-h-[60svh] min-w-48 overflow-y-auto font-ui" align="start">
                                <DropdownMenuItem disabled={filterCount === 0} onSelect={() => setDetailFilters({})}>
                                    {trans('All machines')}
                                    {filterCount === 0 ? <Check className="ml-auto size-3.5" /> : null}
                                </DropdownMenuItem>
                                {detailFields.map((entry) => (
                                    <Fragment key={entry.field}>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuLabel className="text-[11.5px]/4 font-medium text-fg-muted">{fieldLabel(entry.field)}</DropdownMenuLabel>
                                        {entry.values.map((value) => (
                                            <DropdownMenuItem
                                                key={value}
                                                onSelect={(event) => {
                                                    event.preventDefault();
                                                    toggleFilter(entry.field, value);
                                                }}
                                            >
                                                {value === 'Other' ? trans('Other') : value}
                                                {detailFilters[entry.field] === value ? <Check className="ml-auto size-3.5" /> : null}
                                            </DropdownMenuItem>
                                        ))}
                                    </Fragment>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>

                        <TagFilter value={tagFilter} onValueChange={setPickedTags} match={tagMatch} onMatchChange={setPickedMatch} tags={tags} counts={tagCounts} />

                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <ToolbarButton icon="folder-fill" label={groupByLabel} active={groupBy !== 'none'} />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal max-h-[60svh] min-w-44 overflow-y-auto font-ui" align="start">
                                <DropdownMenuLabel className="text-[11.5px]/4 font-medium text-fg-muted">{trans('Group by')}</DropdownMenuLabel>
                                <DropdownMenuItem onSelect={() => setGroupBy('none')}>
                                    {trans('None')}
                                    {groupBy === 'none' ? <Check className="ml-auto size-3.5" /> : null}
                                </DropdownMenuItem>
                                {tagScopes.length ? (
                                    <>
                                        <DropdownMenuSeparator />
                                        {tagScopes.map((scope) => (
                                            <DropdownMenuItem key={scope} onSelect={() => setGroupBy(`scope:${scope}`)}>
                                                <FilledIcon name="tag-fill" className="text-fg-muted" />
                                                {scope}
                                                {groupBy === `scope:${scope}` ? <Check className="ml-auto size-3.5" /> : null}
                                            </DropdownMenuItem>
                                        ))}
                                    </>
                                ) : null}
                                {detailFields.length ? <DropdownMenuSeparator /> : null}
                                {detailFields.map((entry) => (
                                    <DropdownMenuItem key={entry.field} onSelect={() => setGroupBy(entry.field)}>
                                        {fieldLabel(entry.field)}
                                        {groupBy === entry.field ? <Check className="ml-auto size-3.5" /> : null}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>

                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <ToolbarButton icon="sort-fill" label={sortLabel} />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal min-w-40 font-ui" align="start">
                                <DropdownMenuLabel className="text-[11.5px]/4 font-medium text-fg-muted">{trans('Sort by')}</DropdownMenuLabel>
                                {sortOptions.map((option) => (
                                    <DropdownMenuItem key={option.value} onSelect={() => setSort(option.value)}>
                                        {option.label}
                                        {sort === option.value ? <Check className="ml-auto size-3.5" /> : null}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>

                        {canManage && clearTargets.length ? (
                            <div className="flex items-center gap-2 pl-2">
                                <span className="text-[12px]/4 text-fg-muted tabular-nums">
                                    {trans(':count selected', {
                                        count: String(clearTargets.length),
                                    })}
                                </span>
                                <ToolbarButton icon="tag-fill" label={trans('Tag')} onClick={editTags} />
                                <ToolbarButton icon="sliders" label={trans('Edit details')} onClick={editDetails} />
                                <ToolbarButton icon="archive" label={trans('Clear data')} onClick={() => setClearOpen(true)} />
                                <button
                                    type="button"
                                    className="flex size-7 cursor-pointer items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                    aria-label={trans('Clear selection')}
                                    onClick={() => setSelected([])}
                                >
                                    <X className="size-3.5" strokeWidth={1.75} />
                                </button>
                            </div>
                        ) : null}

                        <span className="grow" />
                        <span className="flex items-center gap-2 text-[12px]/4 whitespace-nowrap text-fg-muted max-md:hidden">
                            <span className="size-1.5 rounded-full bg-status-live" aria-hidden="true" />
                            <LiveLabel updatedAt={updatedAt} />
                        </span>
                    </div>

                    <DashTable
                        className="border-t-[0.5px] border-edge-tabs"
                        head={
                            <>
                                <DashTh
                                    width={180}
                                    first
                                    lead={
                                        <span className="-mr-1 flex items-center gap-2">
                                            <DashCheckbox value={allSelected} onValueChange={setAllSelected} indeterminate={someSelected} label={trans('Select all')} />
                                            <FilledIcon name="machines-fill" className="text-fg-muted" />
                                        </span>
                                    }
                                >
                                    {trans('Machine')}
                                </DashTh>
                                <DashTh icon="branch-fill" width={132}>
                                    {trans('Environment')}
                                </DashTh>
                                <DashTh icon="tag-fill" width={200}>
                                    {trans('Tags')}
                                </DashTh>
                                <DashTh icon="globe-fill" width={140}>
                                    {trans('Provider')}
                                </DashTh>
                                <DashTh icon="monitors-fill" width={104}>
                                    {trans('CPU')}
                                </DashTh>
                                <DashTh icon="package-fill" width={150}>
                                    {trans('Memory')}
                                </DashTh>
                                <DashTh icon="database-fill" width={158}>
                                    {trans('Disk')}
                                </DashTh>
                                <DashTh icon="layers-fill" width={104}>
                                    {trans('Services')}
                                </DashTh>
                                <DashTh icon="upload-fill" width={126}>
                                    {trans('Last backup')}
                                </DashTh>
                                <DashTh fill className="border-r-0!">
                                    <span className="sr-only">{trans('Actions')}</span>
                                </DashTh>
                            </>
                        }
                    >
                        {shownRows.map((row) =>
                            row.kind === 'group' ? (
                                <DashTr key={row.key} clickable aria-expanded={row.open} onClick={() => toggleGroup(row.id)}>
                                    <DashTd first height={groupHeight}>
                                        <span className="flex min-w-0 items-center gap-2">
                                            <FilledIcon name={row.open ? 'chevron-down' : 'chevron-right'} size={14} className="text-fg-muted" />
                                            <FilledIcon name={row.tag ? 'tag-fill' : 'folder-fill'} className="text-fg-muted" />
                                            <span className="flex min-w-0 flex-col items-start">
                                                {row.tag ? (
                                                    <TagChip name={row.name} color={row.tag.color} size="sm" />
                                                ) : (
                                                    <span className="truncate font-medium tracking-[-0.01em] text-fg-primary">{row.name}</span>
                                                )}
                                                <span className="text-[11.5px]/4 text-fg-faint">
                                                    {row.machines.length === 1
                                                        ? trans('1 machine')
                                                        : trans(':count machines', {
                                                              count: String(row.machines.length),
                                                          })}
                                                </span>
                                            </span>
                                        </span>
                                    </DashTd>
                                    <DashTd height={groupHeight}>
                                        <span
                                            className={cn(
                                                'size-1.5 shrink-0 rounded-full',
                                                row.summary.count === 0
                                                    ? 'bg-fg-faint'
                                                    : row.summary.online === row.summary.count
                                                      ? 'bg-status-live'
                                                      : row.summary.online === 0
                                                        ? 'bg-status-down'
                                                        : 'bg-[#f5a833]',
                                            )}
                                        />
                                        {row.summary.count === 0
                                            ? trans('Empty')
                                            : row.summary.online === row.summary.count
                                              ? trans('All online')
                                              : trans(':online of :total online', {
                                                    online: String(row.summary.online),
                                                    total: String(row.summary.count),
                                                })}
                                    </DashTd>
                                    <DashTd height={groupHeight} />
                                    <DashTd height={groupHeight}>
                                        <span className="text-fg-muted">
                                            {row.summary.providers === 1
                                                ? trans('1 provider')
                                                : trans(':count providers', {
                                                      count: String(row.summary.providers),
                                                  })}
                                        </span>
                                    </DashTd>
                                    <DashTd height={groupHeight}>
                                        {row.summary.cpu !== null ? (
                                            <UsageMeter percent={row.summary.cpu} quiet>
                                                {row.summary.cpu}%
                                            </UsageMeter>
                                        ) : (
                                            <span className="text-fg-faint">–</span>
                                        )}
                                    </DashTd>
                                    <DashTd height={groupHeight}>
                                        {row.summary.memory ? (
                                            <UsageMeter percent={row.summary.memory.percent} quiet>
                                                {pair(row.summary.memory).used}
                                                <span className="text-fg-faint"> / {pair(row.summary.memory).total}</span>
                                            </UsageMeter>
                                        ) : (
                                            <span className="text-fg-faint">–</span>
                                        )}
                                    </DashTd>
                                    <DashTd height={groupHeight}>
                                        {row.summary.disk ? (
                                            <UsageMeter percent={row.summary.disk.percent} quiet>
                                                {pair(row.summary.disk).used}
                                                <span className="text-fg-faint"> / {pair(row.summary.disk).total}</span>
                                            </UsageMeter>
                                        ) : (
                                            <span className="text-fg-faint">–</span>
                                        )}
                                    </DashTd>
                                    <DashTd height={groupHeight}>
                                        <span className="text-fg-muted tabular-nums">{row.summary.services}</span>
                                    </DashTd>
                                    <DashTd height={groupHeight}>
                                        {row.summary.never ? (
                                            <span className="text-[#f5a833]">
                                                {trans(':count never', {
                                                    count: String(row.summary.never),
                                                })}
                                            </span>
                                        ) : (
                                            <span className="text-fg-muted">{row.summary.count ? trans('All backed up') : '–'}</span>
                                        )}
                                    </DashTd>
                                    <DashTd height={groupHeight} className="border-r-0!" />
                                </DashTr>
                            ) : (
                                <MachineRow
                                    key={row.key}
                                    row={row}
                                    selected={isSelected(row.machine)}
                                    onSelectedChange={(value) => setMachineSelected(row.machine, value)}
                                    href={row.machine.id ? machineUrl(row.machine) : null}
                                    canManage={canManage}
                                    showTitle={mounted}
                                    setupLabels={setupLabels}
                                    onOpen={(event) => open(row.machine, event)}
                                    onDetails={() => showDetails(row.machine)}
                                    onTerminal={() => router.visit(machineUrl(row.machine, 'terminal'))}
                                    onCopyIp={() => void copyIp(row.machine)}
                                    onDelete={() => askDelete(row.machine)}
                                />
                            ),
                        )}

                        {visibleMachines.length === 0 ? (
                            <tr>
                                <td colSpan={10} className="h-26 border-b-[0.5px] border-b-edge text-center text-[13px]/5 text-fg-muted">
                                    {trans('No machines match your filters.')}
                                </td>
                            </tr>
                        ) : (
                            <tr className="bg-surface-card-footer">
                                <DashTd first height={43.5}>
                                    <span className="font-medium tracking-[-0.01em]">
                                        {totals.count === 1
                                            ? trans('1 machine')
                                            : trans(':count machines', {
                                                  count: String(totals.count),
                                              })}
                                    </span>
                                </DashTd>
                                <DashTd height={43.5} />
                                <DashTd height={43.5} />
                                <DashTd height={43.5}>
                                    <span className="text-fg-muted">
                                        {totals.providers === 1
                                            ? trans('1 provider')
                                            : trans(':count providers', {
                                                  count: String(totals.providers),
                                              })}
                                    </span>
                                </DashTd>
                                <DashTd height={43.5}>
                                    {totals.cpu !== null ? (
                                        <UsageMeter percent={totals.cpu} quiet>
                                            {totals.cpu}%
                                        </UsageMeter>
                                    ) : null}
                                </DashTd>
                                <DashTd height={43.5}>
                                    {totals.memory ? (
                                        <UsageMeter percent={totals.memory.percent} quiet>
                                            {pair(totals.memory).used}
                                            <span className="text-fg-faint"> / {pair(totals.memory).total}</span>
                                        </UsageMeter>
                                    ) : null}
                                </DashTd>
                                <DashTd height={43.5}>
                                    {totals.disk ? (
                                        <UsageMeter percent={totals.disk.percent} quiet>
                                            {pair(totals.disk).used}
                                            <span className="text-fg-faint"> / {pair(totals.disk).total}</span>
                                        </UsageMeter>
                                    ) : null}
                                </DashTd>
                                <DashTd height={43.5}>
                                    <span className="text-fg-muted tabular-nums">{totals.services}</span>
                                </DashTd>
                                <DashTd height={43.5}>
                                    {totals.never ? (
                                        <span className="text-[#f5a833]">{trans(':count never', { count: String(totals.never) })}</span>
                                    ) : (
                                        <span className="text-fg-muted">{trans('All backed up')}</span>
                                    )}
                                </DashTd>
                                <DashTd height={43.5} className="border-r-0!" />
                            </tr>
                        )}
                    </DashTable>
                    {groupBy === 'none' ? <TablePagination page={tablePage} onPageChange={setTablePage} pageSize={pageSize} onPageSizeChange={setPageSize} total={rowCount} pages={pages} /> : null}
                </>
            )}

            <Dialog open={tagOpen} onOpenChange={setTagOpen}>
                <DialogContent className="workspace-panel ds-modal gap-0 overflow-hidden p-0 font-ui text-foreground sm:max-w-md">
                    <form
                        className="flex min-w-0 flex-col"
                        onSubmit={(event) => {
                            event.preventDefault();
                            saveTags();
                        }}
                    >
                        <div className="flex flex-col gap-1 px-5 pt-5">
                            <DialogTitle className="text-base/6 font-semibold">
                                {clearTargets.length === 1
                                    ? trans('Tag 1 machine')
                                    : trans('Tag :count machines', {
                                          count: String(clearTargets.length),
                                      })}
                            </DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                {trans('Tags you add go on every one of them. A tag like team:web takes the place of their other team tag.')}
                            </DialogDescription>
                        </div>
                        <div className="flex flex-col gap-4 p-5">
                            <div className="flex flex-col gap-2">
                                <label htmlFor="bulk-tag-add" className="text-[13px]/5 font-medium text-(--ds-text-muted)">
                                    {trans('Add')}
                                </label>
                                <TagPicker id="bulk-tag-add" value={tagAdd} onValueChange={setTagAdd} tags={tags} />
                                <InputError message={tagErrors.add} />
                            </div>
                            {selectedTags.length ? (
                                <div className="flex flex-col gap-2">
                                    <span className="text-[13px]/5 font-medium text-(--ds-text-muted)">{trans('Take off')}</span>
                                    <div className="flex flex-col">
                                        {selectedTags.map((entry) => (
                                            <button
                                                key={entry.tag.id}
                                                type="button"
                                                role="checkbox"
                                                aria-checked={tagRemove.includes(entry.tag.id)}
                                                className="flex h-8 cursor-pointer items-center gap-2 rounded-[7px] px-2 text-left text-[13px]/4 transition-colors hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)"
                                                onClick={() => toggleRemove(entry.tag.id)}
                                            >
                                                <TagChip name={entry.tag.name} color={entry.tag.color} size="sm" className={tagRemove.includes(entry.tag.id) ? 'line-through opacity-60' : ''} />
                                                <span className="text-[12px]/4 text-(--ds-text-faint) tabular-nums">
                                                    {trans(':count of :total', {
                                                        count: String(entry.count),
                                                        total: String(clearTargets.length),
                                                    })}
                                                </span>
                                                <span className={cn('ml-auto text-[12px]/4', tagRemove.includes(entry.tag.id) ? 'text-(--ds-red)' : 'text-(--ds-text-muted)')}>
                                                    {tagRemove.includes(entry.tag.id) ? trans('Taking off') : trans('Keep')}
                                                </span>
                                            </button>
                                        ))}
                                    </div>
                                    <InputError message={tagErrors.remove} />
                                </div>
                            ) : null}
                            {!tagErrors.add && !tagErrors.remove ? <InputError message={Object.values(tagErrors)[0]} /> : null}
                        </div>
                        <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                            <AppButton size="sm" variant="quiet" onClick={() => setTagOpen(false)}>
                                {trans('Cancel')}
                            </AppButton>
                            <SubmitButton label={trans('Save')} busyLabel={trans('Saving…')} processing={tagSaving} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={detailsOpen} onOpenChange={setDetailsOpen}>
                <DialogContent className="workspace-panel ds-modal gap-0 overflow-hidden p-0 font-ui text-foreground sm:max-w-lg">
                    <form
                        className="flex min-w-0 flex-col"
                        onSubmit={(event) => {
                            event.preventDefault();
                            saveDetails();
                        }}
                    >
                        <div className="flex flex-col gap-1 px-5 pt-5">
                            <DialogTitle className="text-base/6 font-semibold">
                                {clearTargets.length === 1
                                    ? trans('Details of 1 machine')
                                    : trans('Details of :count machines', {
                                          count: String(clearTargets.length),
                                      })}
                            </DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                {trans('What you fill in is set on every one of them. What you leave empty stays as each has it.')}
                            </DialogDescription>
                        </div>
                        <div className="flex flex-col gap-4 p-5">
                            <div className="grid gap-2 sm:grid-cols-3">
                                <label className="flex flex-col gap-1">
                                    <span className="text-[12px]/4 text-(--ds-text-muted)">{trans('Provider')}</span>
                                    <Input
                                        value={detailsForm.provider}
                                        onChange={(event) => setDetailsForm((form) => ({ ...form, provider: event.target.value }))}
                                        maxLength={60}
                                        placeholder={trans('OVH')}
                                    />
                                </label>
                                <label className="flex flex-col gap-1">
                                    <span className="text-[12px]/4 text-(--ds-text-muted)">{trans('Region')}</span>
                                    <Input
                                        value={detailsForm.region}
                                        onChange={(event) => setDetailsForm((form) => ({ ...form, region: event.target.value }))}
                                        maxLength={60}
                                        placeholder={trans('lon1')}
                                    />
                                </label>
                                <label className="flex flex-col gap-1">
                                    <span className="text-[12px]/4 text-(--ds-text-muted)">{trans('Tier')}</span>
                                    <Input
                                        value={detailsForm.tier}
                                        onChange={(event) => setDetailsForm((form) => ({ ...form, tier: event.target.value }))}
                                        maxLength={60}
                                        placeholder={trans('performance')}
                                    />
                                </label>
                            </div>
                            <InputError message={Object.values(detailsErrors)[0]} />
                        </div>
                        <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                            <AppButton size="sm" variant="quiet" onClick={() => setDetailsOpen(false)}>
                                {trans('Cancel')}
                            </AppButton>
                            <SubmitButton label={trans('Save')} busyLabel={trans('Saving…')} processing={detailsSaving} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <ClearDataDialog open={clearOpen} onOpenChange={setClearOpen} machines={clearTargets} kinds={[]} onDone={() => setSelected([])} />

            <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{trans('Delete :name?', { name: String(deleting?.name ?? '') })}</DialogTitle>
                        <DialogDescription>
                            {trans('It disappears from ServerOS along with its deploy history. Nothing on the machine itself is touched, so you can connect it again later.')}
                        </DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex justify-end gap-2"
                        onSubmit={(event) => {
                            event.preventDefault();
                            deleteMachine();
                        }}
                    >
                        <AppButton size="sm" onClick={() => setConfirmingDelete(false)}>
                            {trans('Cancel')}
                        </AppButton>
                        <DangerButton label={trans('Delete machine')} processing={deleteProcessing} />
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
                {detail ? (
                    <DialogContent className="workspace-panel ds-form ds-modal max-h-[85vh] overflow-y-auto font-ui text-foreground sm:max-w-2xl">
                        <DialogHeader>
                            <DialogTitle>{detail.name}</DialogTitle>
                            <DialogDescription>
                                {trans('Daemon :connection', {
                                    connection: String(detail.connection ?? ''),
                                })}
                                {detail.daemonVersion ? <span> · {detail.daemonVersion}</span> : null}
                                {detail.lastSeen ? (
                                    <span>
                                        {' ' +
                                            trans('· last seen :lastSeen', {
                                                lastSeen: detail.lastSeen,
                                            })}
                                    </span>
                                ) : null}
                            </DialogDescription>
                        </DialogHeader>
                        {detail.facts ? (
                            <section className="space-y-3 text-sm">
                                <h3 className="font-medium text-(--ds-text)">{trans('VPS details')}</h3>
                                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg border border-(--ds-border-strong) p-3 sm:grid-cols-3">
                                    <div>
                                        <dt className="text-(--ds-text-muted)">{trans('Provider')}</dt>
                                        <dd>{detail.facts.hosting?.provider ?? trans('Unknown')}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-(--ds-text-muted)">{trans('Region')}</dt>
                                        <dd>{detail.facts.hosting?.region ?? trans('Unknown')}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-(--ds-text-muted)">{trans('Zone / datacenter')}</dt>
                                        <dd>{detail.facts.hosting?.zone ?? trans('Unknown')}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-(--ds-text-muted)">{trans('VPS plan')}</dt>
                                        <dd>{detail.facts.hosting?.instance_type ?? trans('Unknown')}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-(--ds-text-muted)">{trans('Operating system')}</dt>
                                        <dd>
                                            {detail.facts.os || trans('Unknown')} {detail.facts.os_version}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="text-(--ds-text-muted)">{trans('Kernel')}</dt>
                                        <dd>{detail.facts.kernel || trans('Unknown')}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-(--ds-text-muted)">{trans('Architecture')}</dt>
                                        <dd>{detail.facts.arch || trans('Unknown')}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-(--ds-text-muted)">{trans('CPU')}</dt>
                                        <dd>
                                            {trans(':valueValue vCPU · :value2', {
                                                valueValue: String(detail.facts.cpu_cores ?? trans('Unknown')),
                                                value2: detail.facts.cpu_model || trans('Unknown model'),
                                            })}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt className="text-(--ds-text-muted)">{trans('Memory')}</dt>
                                        <dd>{formatBytes(detail.facts.memory_bytes)}</dd>
                                    </div>
                                </dl>
                                {detail.facts.disks?.length ? (
                                    <div>
                                        <h4 className="mb-2 text-(--ds-text-muted)">{trans('Disks')}</h4>
                                        {detail.facts.disks.map((disk) => (
                                            <div key={`${disk.device}-${disk.mount}`} className="flex justify-between gap-3 border-b border-(--ds-border-strong) py-1">
                                                <span className="truncate">
                                                    {disk.mount} · {disk.device} · {disk.fs_type}
                                                </span>
                                                <span className="shrink-0">{formatBytes(disk.total_bytes)}</span>
                                            </div>
                                        ))}
                                    </div>
                                ) : null}
                                {detail.facts.interfaces?.length ? (
                                    <div>
                                        <h4 className="mb-2 text-(--ds-text-muted)">{trans('Network interfaces')}</h4>
                                        {detail.facts.interfaces.map((network) => (
                                            <div key={network.name} className="border-b border-(--ds-border-strong) py-1">
                                                {network.name} · {network.addresses.join(', ') || trans('No address')}
                                            </div>
                                        ))}
                                    </div>
                                ) : null}
                                {!detail.facts.hosting?.provider ? (
                                    <p className="text-xs text-(--ds-text-muted)">
                                        {trans('This VPS did not expose provider metadata to the daemon. Region and datacenter cannot be verified from its timezone.')}
                                    </p>
                                ) : null}
                            </section>
                        ) : null}
                        {detail.inventory ? (
                            <div className="space-y-5 text-sm">
                                {!detail.inventory.complete ? <p className="text-(--ds-amber)">{trans('The last discovery scan was incomplete.')}</p> : null}
                                <section>
                                    <h3 className="mb-2 font-medium text-(--ds-text)">
                                        {trans('Discovered services (:length)', {
                                            length: String(detail.inventory.services.length ?? ''),
                                        })}
                                    </h3>
                                    {detail.inventory.services.length ? (
                                        <div className="divide-y divide-(--ds-border-strong) rounded-lg border border-(--ds-border-strong)">
                                            {detail.inventory.services.map((service) => (
                                                <div key={service.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                                                    <div className="flex items-center gap-2.5">
                                                        <ServiceLogo name={service.name} kind={service.kind} serviceKey={service.key} iconUrl={service.icon} />
                                                        <div>
                                                            <span className="text-(--ds-text)">{service.label ?? service.app ?? service.name}</span>
                                                            <span className="ml-2 text-xs text-(--ds-text-muted)">
                                                                {service.kind} · {service.manager} · {service.status}
                                                            </span>
                                                        </div>
                                                    </div>
                                                    <span className="font-ui-mono text-xs text-(--ds-text-secondary)">
                                                        {service.ports.length ? service.ports.map((port) => `:${port}`).join(', ') : trans('No port')}
                                                    </span>
                                                </div>
                                            ))}
                                        </div>
                                    ) : (
                                        <p className="text-(--ds-text-muted)">{trans('No named services found.')}</p>
                                    )}
                                </section>
                                <section>
                                    <h3 className="mb-2 font-medium text-(--ds-text)">
                                        {trans('Listening ports (:length)', {
                                            length: String(detail.inventory.listeners.length ?? ''),
                                        })}
                                    </h3>
                                    {detail.inventory.listeners.length ? (
                                        <div className="divide-y divide-(--ds-border-strong) rounded-lg border border-(--ds-border-strong)">
                                            {detail.inventory.listeners.map((listener, index) => (
                                                <div key={`${listener.proto}-${listener.address}-${listener.port}-${index}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                                                    <span className="font-ui-mono text-xs text-(--ds-text)">
                                                        {listener.address}:{listener.port}/{listener.proto}
                                                    </span>
                                                    <span className="max-w-full truncate text-xs text-(--ds-text-muted)">
                                                        {listener.exe ?? trans('Unknown process')}
                                                        {listener.pid ? (
                                                            <span>
                                                                {' ' +
                                                                    trans('· PID :pid', {
                                                                        pid: String(listener.pid ?? ''),
                                                                    })}
                                                            </span>
                                                        ) : null}
                                                    </span>
                                                </div>
                                            ))}
                                        </div>
                                    ) : (
                                        <p className="text-(--ds-text-muted)">{trans('No listening ports found.')}</p>
                                    )}
                                </section>
                                {(detail.inventory.warnings ?? []).map((warning) => (
                                    <p key={warning} className="text-xs text-(--ds-amber)">
                                        {warning}
                                    </p>
                                ))}
                            </div>
                        ) : (
                            <p className="text-sm text-(--ds-text-muted)">{trans("Waiting for the daemon's first read-only discovery scan.")}</p>
                        )}
                    </DialogContent>
                ) : null}
            </Dialog>
        </MachineClock>
    );
}

/** One machine's row (the v-else branch of the Vue page's row loop). */
function MachineRow({
    row,
    selected,
    onSelectedChange,
    href,
    canManage,
    showTitle,
    setupLabels,
    onOpen,
    onDetails,
    onTerminal,
    onCopyIp,
    onDelete,
}: {
    row: MachineRowEntry;
    selected: boolean;
    onSelectedChange: (value: boolean) => void;
    href: string | null;
    canManage: boolean;
    showTitle: boolean;
    setupLabels: Record<'connecting' | 'discovering' | 'securing', string>;
    onOpen: (event?: MouseEvent) => void;
    onDetails: () => void;
    onTerminal: () => void;
    onCopyIp: () => void;
    onDelete: () => void;
}) {
    const machine = row.machine;
    const line = connectionLine(machine);
    const machineTags = tagsOf(machine);
    const live = reporting(machine) && !machine.setup;
    const memory = memoryOf(machine);
    const disk = diskOf(machine);
    const logos = logosOf(machine);

    return (
        <DashTr selected={selected} clickable={!!machine.id} onClick={(event) => onOpen(event)}>
            <DashTd
                first
                height={51.5}
                lead={
                    <>
                        {row.nested ? <span className="-mr-1 w-3" aria-hidden="true" /> : null}
                        <DashCheckbox value={selected} label={trans('Select :name', { name: machine.name })} className="-mr-1" onValueChange={onSelectedChange} />
                    </>
                }
            >
                <span className="flex min-w-0 flex-col gap-px">
                    {href ? (
                        <Link
                            href={href}
                            className={cn(
                                'truncate font-medium tracking-[-0.01em] focus-visible:underline focus-visible:outline-none',
                                machine.connection === 'offline' ? 'text-fg-tertiary' : 'text-fg-primary',
                            )}
                            onClick={(event: MouseEvent) => event.stopPropagation()}
                        >
                            {machine.name}
                        </Link>
                    ) : (
                        <span className="truncate font-medium text-fg-primary">{machine.name}</span>
                    )}
                    <span className={cn('font-ui-mono text-[11.5px]/4', line.tone)}>{line.text}</span>
                </span>
            </DashTd>
            <DashTd height={51.5}>
                {machine.setup ? (
                    <StatusBadge status="deploying" label={setupLabels[machine.setup]} />
                ) : machine.setupFindings ? (
                    <StatusBadge
                        status="pending"
                        label={
                            machine.setupFindings === 1
                                ? trans('1 to check')
                                : trans(':count to check', {
                                      count: String(machine.setupFindings),
                                  })
                        }
                    />
                ) : (
                    <>
                        <span className={cn('size-1.5 shrink-0 rounded-full', environmentDots[machine.environment])} />
                        {environmentLabels[machine.environment]}
                    </>
                )}
            </DashTd>
            <DashTd height={51.5}>
                {machineTags.length ? (
                    <span className="flex min-w-0 items-center gap-1 overflow-hidden">
                        {machineTags.slice(0, 2).map((tag) => (
                            <TagChip key={tag.id} name={tag.name} color={tag.color} size="sm" className="max-w-32! min-w-0 shrink!" />
                        ))}
                        {machineTags.length > 2 ? (
                            <span
                                className="shrink-0 text-[11.5px]/4 text-fg-muted tabular-nums"
                                title={machineTags
                                    .slice(2)
                                    .map((tag) => tag.name)
                                    .join(', ')}
                            >
                                +{machineTags.length - 2}
                            </span>
                        ) : null}
                    </span>
                ) : (
                    <span className="text-fg-faint">–</span>
                )}
            </DashTd>
            <DashTd height={51.5}>
                <BrandLogo name={machine.provider} />
                <span className="truncate">{machine.provider === 'Other' ? trans('Other') : machine.provider}</span>
            </DashTd>
            <DashTd height={51.5}>
                {live && machine.cpu !== null ? <UsageMeter percent={machine.cpu}>{machine.cpu}%</UsageMeter> : <span className="text-fg-faint">–</span>}
            </DashTd>
            <DashTd height={51.5}>
                {live && memory ? (
                    <UsageMeter percent={memory.percent}>
                        {pair(memory).used}
                        <span className="text-fg-faint"> / {pair(memory).total}</span>
                    </UsageMeter>
                ) : live && machine.memoryMb ? (
                    <span className="tabular-nums">{machine.memory}</span>
                ) : (
                    <span className="text-fg-faint">–</span>
                )}
            </DashTd>
            <DashTd height={51.5}>
                {live && disk ? (
                    <UsageMeter percent={disk.percent}>
                        {pair(disk).used}
                        <span className="text-fg-faint"> / {pair(disk).total}</span>
                    </UsageMeter>
                ) : live && typeof machine.diskPercent === 'number' ? (
                    <UsageMeter percent={machine.diskPercent}>{machine.diskPercent}%</UsageMeter>
                ) : (
                    <span className="text-fg-faint">–</span>
                )}
            </DashTd>
            <DashTd height={51.5}>
                {machine.setup ? (
                    <span className="text-fg-faint">–</span>
                ) : logos.length ? (
                    <MachineLogoStack logos={logos} />
                ) : (
                    <span className={machine.services ? 'tabular-nums' : 'text-fg-faint'}>{machine.services || '–'}</span>
                )}
            </DashTd>
            <DashTd height={51.5}>
                {machine.setup ? <span className="text-fg-faint">–</span> : <BackupStatus machine={machine} showTitle={showTitle} />}
            </DashTd>
            <DashTd height={51.5} className="border-r-0!">
                <span className="ml-auto flex items-center gap-0.5">
                    {machine.id ? (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button
                                    type="button"
                                    className="flex size-7 cursor-pointer items-center justify-center rounded-md text-fg-muted opacity-0 group-hover/row:opacity-100 hover:bg-surface-raised hover:text-fg-primary focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:opacity-100"
                                    aria-label={trans('Actions for :name', { name: machine.name })}
                                    onClick={(event) => event.stopPropagation()}
                                >
                                    <Ellipsis className="size-4" />
                                </button>
                            </DropdownMenuTrigger>
                            {/* React events bubble through portals: keep the menu's clicks off the row. */}
                            <DropdownMenuContent className="ds-modal min-w-48 font-ui" align="end" onClick={(event) => event.stopPropagation()}>
                                <DropdownMenuItem onSelect={() => onOpen()}>
                                    <FilledIcon name="open-fill" />
                                    {trans('Open machine')}
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={onDetails}>
                                    <FilledIcon name="search-fill" />
                                    {trans('Discovery details')}
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={onTerminal}>
                                    <FilledIcon name="terminal-fill" />
                                    {trans('Terminal')}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={onCopyIp}>
                                    <FilledIcon name="copy" />
                                    {trans('Copy IP address')}
                                </DropdownMenuItem>
                                {canManage ? (
                                    <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem className="text-(--ds-red) focus:bg-(--ds-red)/10 focus:text-(--ds-red)" onSelect={onDelete}>
                                            {trans('Delete machine')}
                                        </DropdownMenuItem>
                                    </>
                                ) : null}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    ) : null}
                    <FilledIcon name="chevron-right" size={14} className="text-fg-secondary opacity-0 group-hover/row:opacity-100" />
                </span>
            </DashTd>
        </DashTr>
    );
}
