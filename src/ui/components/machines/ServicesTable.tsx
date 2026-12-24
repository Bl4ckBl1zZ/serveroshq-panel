/** resources/js/components/machines/ServicesTable.vue */
import { Check, ChevronDown, Search } from 'lucide-react';
import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import BuildingServiceRow from '@/ui/components/machines/BuildingServiceRow';
import type { BuildingService } from '@/ui/components/machines/buildingServices';
import CpuBar from '@/ui/components/machines/CpuBar';
import { bytes, passes, processColumns, serviceColumns } from '@/ui/components/machines/serviceFormat';
import type { OtherProcesses, Service, ServiceFilter, ServiceStat } from '@/ui/components/machines/serviceFormat';
import ServiceGroupRow from '@/ui/components/machines/ServiceGroupRow';
import ServiceRow from '@/ui/components/machines/ServiceRow';
import { serviceSortOptions } from '@/ui/components/machines/serviceFilters';
import { groupValue, naturalDir, nextSort, serviceValue, sortRows } from '@/ui/components/machines/serviceSort';
import type { ServiceSortKey, SortDir, SortState } from '@/ui/components/machines/serviceSort';
import SortHeader from '@/ui/components/machines/SortHeader';
import InputError from '@/ui/components/InputError';
import { memberKey, serviceGroupItems, serviceRef } from '@/ui/components/services/groupDialogItems';
import { descendants, groupParents, groupPath } from '@/ui/components/services/groupTree';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { SelectMenu } from '@/ui/components/ui/select';
import GroupDialog from '@/ui/components/workspace/GroupDialog';
import ImageUploadField from '@/ui/components/workspace/ImageUploadField';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { SolarEye as Eye, SolarEyeOff as EyeOff, SolarFolderPlus as FolderPlus } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { hide as hideServices } from '@/ui/routes/workspace/machines/services';
import serviceGroupsRoutes from '@/ui/routes/workspace/service-groups';
import { update as updateGroupIcon } from '@/ui/routes/workspace/service-groups/icon';

export type { Service, ServiceStat } from '@/ui/components/machines/serviceFormat';

export type ServiceGroup = {
    id: number;
    name: string;
    services: string[];
    /** The ids of the groups directly inside this one. */
    groups?: number[];
    iconUrl?: string | null;
};

export type ServicesTableHandle = {
    startNew: (name?: string, keys?: string[], parent?: number | null) => void;
};

type StatusFilter = ServiceFilter;

type Entry = {
    id: string;
    kind: 'group' | 'stack';
    name: string;
    group: ServiceGroup | null;
    /** Every service in it, the groups inside it included. */
    services: Service[];
    /** The services directly in it. */
    direct: Service[];
    children: Entry[];
};

const EMPTY_GROUPS: ServiceGroup[] = [];
const EMPTY_BUILDING: BuildingService[] = [];

/** Uptime sorts by start time, so any moment after every start gives the same order; render stays free of the clock. */
const SORT_NOW = Number.MAX_SAFE_INTEGER;

/** The service's own name as its row shows it (label, then app, found, name). */
function shownName(service: Service): string {
    return service.label ?? service.app ?? service.found ?? service.name;
}

/** The group just created: the newest one with that name that wasn't there before. */
export function createdGroup<T extends { id: number; name: string }>(groups: T[], created: { name: string; before: number[] }): T | null {
    return groups
        .filter((g) => g.name === created.name && !created.before.includes(g.id))
        .reduce<T | null>((newest, g) => (newest && newest.id > g.id ? newest : g), null);
}

export default function ServicesTable({
    services: allServices,
    stats,
    machineId,
    groups = EMPTY_GROUPS,
    canManage = false,
    building = EMPTY_BUILDING,
    other = null,
    onOpenLog,
    ref,
}: {
    services: Service[];
    stats: Record<string, ServiceStat>;
    machineId: number;
    groups?: ServiceGroup[];
    canManage?: boolean;
    building?: BuildingService[];
    other?: OtherProcesses | null;
    onOpenLog?: (jobId: string) => void;
    ref?: Ref<ServicesTableHandle>;
}) {
    const page = usePage<{ workspace: { slug: string } }>();

    const [filter, setFilter] = useState<StatusFilter>('all');
    const [search, setSearch] = useState('');
    const [sort, setSort] = useState<SortState>({ key: 'cpu', dir: 'desc' });

    const [showHidden, setShowHidden] = useState(false);
    const hiddenCount = allServices.filter((service) => service.hidden).length;
    const services = showHidden ? allServices : allServices.filter((service) => !service.hidden);

    useWatch(hiddenCount, (count) => {
        if (count === 0) setShowHidden(false);
    });

    const [selected, setSelected] = useState<string[]>([]);
    const selectedServices = allServices.filter((service) => selected.includes(service.key));
    const [hiding, setHiding] = useState(false);

    function toggleSelected(service: Service): void {
        setSelected((current) => (current.includes(service.key) ? current.filter((key) => key !== service.key) : [...current, service.key]));
    }

    function setHidden(hidden: boolean): void {
        const keys = selectedServices.filter((service) => !!service.hidden !== hidden).map((service) => service.key);
        if (keys.length === 0) return;

        router.put(
            onWorkspace(
                hideServices({
                    workspace: page.props.workspace.slug,
                    machine: machineId,
                }),
            ).url,
            { services: keys, hidden },
            {
                preserveScroll: true,
                preserveState: true,
                onStart: () => setHiding(true),
                onFinish: () => setHiding(false),
                onSuccess: () => setSelected([]),
            },
        );
    }

    function statFor(service: Service): ServiceStat | null {
        return stats[service.key] ?? null;
    }

    const tabs = (
        [
            ['all', trans('All')],
            ['managed', trans('Managed')],
            ['running', trans('Running')],
            ['stopped', trans('Stopped')],
            ['problems', trans('Problems')],
        ] as const
    ).map(([value, label]) => ({
        value,
        label,
        count: services.filter((s) => passes(s, value)).length,
    }));

    const sortLabel = serviceSortOptions.find((o) => o.value === sort.key)?.label ?? '';

    /** Clicking a column header sorts by it, or flips the direction when it already is. */
    function toggleSort(key: ServiceSortKey): void {
        setSort((current) => nextSort(current, key));
    }

    function sortDirOf(key: ServiceSortKey): SortDir | null {
        return sort.key === key ? sort.dir : null;
    }

    function sortedServices(list: Service[]): Service[] {
        return sortRows(list, (service) => serviceValue({ ...service, name: shownName(service) }, statFor(service), sort.key, false, SORT_NOW), shownName, sort);
    }

    function sortedGroups(entries: Entry[]): Entry[] {
        return sortRows(
            entries,
            (entry) => (sort.key === 'name' ? entry.name.toLocaleLowerCase() : groupValue(entry.services, entry.services.map(statFor), sort.key, false, SORT_NOW)),
            (entry) => entry.name,
            sort,
        );
    }

    const needle = search.trim().toLowerCase();

    const [showOther, setShowOther] = useState(false);
    const otherRows = (other?.top ?? []).filter((group) => !needle || `${group.kernel ? trans('Kernel') : group.name} ${group.user}`.toLowerCase().includes(needle));

    useWatch(other === null, (gone) => {
        if (gone) setShowOther(false);
    });

    function matches(service: Service): boolean {
        return (
            passes(service, filter) &&
            (!needle ||
                `${service.label ?? ''} ${service.app ?? ''} ${service.found ?? ''} ${service.name} ${service.manager} ${service.kind} ${service.ports.join(' ')}`.toLowerCase().includes(needle))
        );
    }

    const byKey = new Map<string, Service>();
    for (const service of services) {
        byKey.set(service.key, service);
        byKey.set(memberKey(service), service);
    }

    const parents = groupParents(groups);

    const grouping = (() => {
        const direct = new Map<number, Service[]>();
        const taken = new Set<string>();

        for (const group of groups) {
            const inside = group.services.map((key) => byKey.get(key)).filter((service): service is Service => !!service);

            inside.forEach((service) => taken.add(service.key));
            direct.set(group.id, inside);
        }

        const stacks = new Map<string, Service[]>();
        for (const service of services) {
            const project = service.details?.compose_project;
            if (project && !taken.has(service.key)) {
                stacks.set(project, [...(stacks.get(project) ?? []), service]);
            }
        }
        const stackEntries: Omit<Entry, 'services' | 'direct' | 'children'>[] = [];
        const stackMembers = new Map<string, Service[]>();
        for (const [project, inside] of stacks) {
            if (inside.length < 2) continue;

            const id = `s:${project}`;
            inside.forEach((service) => taken.add(service.key));
            stackEntries.push({ id, kind: 'stack', name: project.replace(/^serveros-/, ''), group: null });
            stackMembers.set(id, inside);
        }

        return { direct, stackEntries, stackMembers, taken };
    })();

    // A group shows what matches, and everything when its name (or an outer group's) does.
    function groupEntry(group: ServiceGroup, shown: boolean): Entry {
        const all = grouping.direct.get(group.id) ?? [];
        const hit = shown || (!!needle && group.name.toLowerCase().includes(needle));
        const children = sortedGroups(
            groups
                .filter((child) => parents.get(child.id) === group.id)
                .map((child) => groupEntry(child, hit))
                .filter(visibleEntry),
        );
        const direct = sortedServices(hit ? all.filter((s) => passes(s, filter)) : all.filter(matches));

        return {
            id: `g:${group.id}`,
            kind: 'group',
            name: group.name,
            group,
            direct,
            children,
            services: [...children.flatMap((child) => child.services), ...direct],
        };
    }

    function visibleEntry(entry: Entry): boolean {
        return entry.services.length > 0 || (entry.kind === 'group' && !needle && filter === 'all');
    }

    const groupRows = sortedGroups(
        [
            ...groups.filter((group) => !parents.has(group.id)).map((group) => groupEntry(group, false)),
            ...grouping.stackEntries.map((entry): Entry => {
                const all = grouping.stackMembers.get(entry.id) ?? [];
                const nameHit = !!needle && entry.name.toLowerCase().includes(needle);
                const direct = sortedServices(nameHit ? all.filter((s) => passes(s, filter)) : all.filter(matches));

                return { ...entry, direct, children: [], services: direct };
            }),
        ].filter(visibleEntry),
    );

    const loose = sortedServices(services.filter((service) => !grouping.taken.has(service.key)).filter(matches));

    const empty = groupRows.length === 0 && loose.length === 0 && building.length === 0;

    const storageKey = `serveros:open-groups:${machineId}`;

    // Read after mount (the server has no localStorage), then save on each change.
    const [open, setOpenState] = useState<Set<string>>(() => new Set());
    const loadedKey = useRef<string | null>(null);

    useEffect(() => {
        if (loadedKey.current === storageKey) return;
        loadedKey.current = storageKey;
        try {
            // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only state, read once after hydration
            setOpenState(new Set(JSON.parse(localStorage.getItem(storageKey) ?? '[]')));
        } catch {
            setOpenState(new Set());
        }
    }, [storageKey]);

    function setOpen(value: Set<string>): void {
        setOpenState(value);
        try {
            localStorage.setItem(storageKey, JSON.stringify([...value]));
        } catch {}
    }

    function isOpen(entry: Entry): boolean {
        return open.has(entry.id) || (!!needle && entry.services.length > 0);
    }

    function toggle(entry: Entry): void {
        const next = new Set(open);

        if (next.has(entry.id)) {
            next.delete(entry.id);
        } else {
            next.add(entry.id);
        }

        setOpen(next);
    }

    const [dialogOpen, setDialogOpen] = useState(false);
    const [editing, setEditing] = useState<ServiceGroup | null>(null);
    const editingNow = groups.find((group) => group.id === editing?.id) ?? editing;
    const [initialName, setInitialName] = useState('');
    const [initialSelected, setInitialSelected] = useState<string[]>([]);
    const [parent, setParent] = useState<number | null>(null);
    const [saving, setSaving] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});
    // The new group's name, and the ids of the groups that were there before it.
    const [justCreated, setJustCreated] = useState<{ name: string; before: number[] } | null>(null);

    useEffect(() => {
        if (justCreated === null) return;
        const created = createdGroup(groups, justCreated);
        if (!created) return;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- once, when the created group arrives in the props
        setJustCreated(null);
        setOpen(new Set(open).add(`g:${created.id}`));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [justCreated, groups]);

    const dialogItems = serviceGroupItems(allServices, groups, editing?.id ?? null);

    function startNew(name = '', keys: string[] = [], inside: number | null = null): void {
        setEditing(null);
        setInitialName(name);
        setInitialSelected(keys);
        setParent(inside);
        setErrors({});
        setDialogOpen(true);
    }

    useImperativeHandle(ref, () => ({ startNew }));

    function startEdit(group: ServiceGroup): void {
        setEditing(group);
        setInitialName(group.name);
        setParent(parents.get(group.id) ?? null);
        setInitialSelected(
            group.services.map((key) => {
                const service = byKey.get(key);
                return service ? memberKey(service) : key;
            }),
        );
        setErrors({});
        setDialogOpen(true);
    }

    function groupArgs(group: number) {
        return {
            workspace: page.props.workspace.slug,
            group,
        };
    }

    function groupIconUrl(group: number): string {
        return onWorkspace(updateGroupIcon(groupArgs(group))).url;
    }

    function save({ name, ids }: { name: string; ids: string[] }): void {
        const group = editing;
        // Groups belong to the workspace; from here they change only what they hold on this machine.
        const payload = { name, services: ids.map((key) => serviceRef(machineId, key)), parent, machine: machineId };
        const options = {
            preserveScroll: true,
            preserveState: true,
            onStart: () => setSaving(true),
            onFinish: () => setSaving(false),
            onError: (bag: Record<string, string>) => setErrors(bag),
            onSuccess: () => {
                setDialogOpen(false);
                // The new group reaches the props on the next render; open it then.
                if (!group) setJustCreated({ name, before: groups.map((g) => g.id) });
            },
        };

        if (group) {
            router.put(onWorkspace(serviceGroupsRoutes.update(groupArgs(group.id))).url, payload, options);
        } else {
            router.post(
                onWorkspace(
                    serviceGroupsRoutes.store({
                        workspace: page.props.workspace.slug,
                    }),
                ).url,
                payload,
                options,
            );
        }
    }

    function remove(group: ServiceGroup): void {
        router.delete(onWorkspace(serviceGroupsRoutes.destroy(groupArgs(group.id))).url, {
            preserveScroll: true,
            preserveState: true,
            onSuccess: () => setDialogOpen(false),
        });
    }

    // A group can go inside any other, but not inside itself or a group already inside it.
    const parentOptions = (() => {
        const blocked = editing ? new Set([editing.id, ...descendants(parents, editing.id)]) : new Set<number>();

        return [
            { value: 0, label: trans('Top level') },
            ...groups
                .filter((group) => !blocked.has(group.id))
                .map((group) => ({ value: group.id, label: groupPath(groups, parents, group.id) }))
                .sort((a, b) => a.label.localeCompare(b.label)),
        ];
    })();

    function keepStack(entry: Entry): void {
        startNew(entry.name, grouping.stackMembers.get(entry.id)?.map(memberKey) ?? []);
    }

    function renderEntry(entry: Entry, depth: number): ReactNode {
        const expanded = isOpen(entry);

        return (
            <>
                <ServiceGroupRow
                    name={entry.name}
                    kind={entry.kind}
                    services={entry.services}
                    stats={stats}
                    expanded={expanded}
                    canManage={canManage}
                    iconUrl={entry.group?.iconUrl}
                    groups={entry.children.length}
                    depth={depth}
                    onToggle={() => toggle(entry)}
                    onEdit={() => entry.group && startEdit(entry.group)}
                    onDelete={() => entry.group && remove(entry.group)}
                    onAddInside={() => entry.group && startNew('', [], entry.group.id)}
                    onKeep={() => keepStack(entry)}
                />
                {expanded ? (
                    <div id={`group-${entry.kind}-${entry.name.replace(/\W+/g, '-')}`} className="border-t border-(--ds-divider) bg-(--ds-subtle)/40">
                        {entry.children.map((child) => (
                            <div key={child.id} className="border-b border-(--ds-divider)">
                                {renderEntry(child, depth + 1)}
                            </div>
                        ))}
                        {entry.direct.map((service) => (
                            <ServiceRow
                                key={service.key}
                                service={service}
                                stat={statFor(service)}
                                machineId={machineId}
                                selectable={canManage}
                                selected={selected.includes(service.key)}
                                depth={depth + 1}
                                onToggle={() => toggleSelected(service)}
                                className="border-b border-(--ds-divider) last:border-b-0"
                            />
                        ))}
                        {entry.services.length === 0 && entry.children.length === 0 ? (
                            <p className="py-3 pr-4 text-[13px]/5 text-(--ds-text-muted)" style={{ paddingLeft: 44 + 22 * depth }}>
                                {' ' + trans('Nothing in this group is running on the machine right now.')}
                                {canManage && entry.group ? (
                                    <button
                                        type="button"
                                        className="cursor-pointer font-medium text-(--ds-blue) hover:underline hover:underline-offset-4"
                                        onClick={() => entry.group && startEdit(entry.group)}
                                    >
                                        {' ' + trans('Edit group') + ' '}
                                    </button>
                                ) : null}
                            </p>
                        ) : null}
                    </div>
                ) : null}
            </>
        );
    }

    return (
        <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
                <div className="max-w-full overflow-x-auto">
                    <div className="ds-segments" role="group" aria-label={trans('Filter by status')}>
                        {tabs.map((option) => (
                            <button
                                key={option.value}
                                type="button"
                                className="cursor-pointer gap-1.5"
                                aria-pressed={!showOther && filter === option.value}
                                onClick={() => {
                                    setFilter(option.value);
                                    setShowOther(false);
                                }}
                            >
                                {option.label}
                                <span className={cn('text-xs/4 tabular-nums', !showOther && filter === option.value ? 'text-(--ds-text-muted)' : 'text-(--ds-text-faint)')}>{option.count}</span>
                            </button>
                        ))}
                        {other ? (
                            <button
                                type="button"
                                className="cursor-pointer gap-1.5"
                                aria-pressed={showOther}
                                title={trans('Not services: started from a login session, cron or the kernel')}
                                onClick={() => setShowOther(true)}
                            >
                                {trans('Other processes')}
                                <span className={cn('text-xs/4 tabular-nums', showOther ? 'text-(--ds-text-muted)' : 'text-(--ds-text-faint)')}>{other.top.length}</span>
                            </button>
                        ) : null}
                    </div>
                </div>

                <div className="ml-auto flex flex-wrap items-center gap-2">
                    <label className="ds-raised-button w-full cursor-text focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-(--ds-ring) sm:w-60">
                        <Search className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.6} />
                        <span className="sr-only">{showOther ? trans('Search processes') : trans('Search services')}</span>
                        <input
                            value={search}
                            onChange={(event) => setSearch(event.target.value)}
                            type="search"
                            placeholder={showOther ? trans('Search processes') : trans('Search services')}
                            className="h-full min-w-0 grow bg-transparent text-[13px]/4 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) [&::-webkit-search-cancel-button]:hidden"
                        />
                    </label>

                    {!showOther && canManage && selected.length ? (
                        <>
                            {selectedServices.some((s) => !s.hidden) ? (
                                <button type="button" className="ds-raised-button cursor-pointer text-[13px]!" disabled={hiding} onClick={() => setHidden(true)}>
                                    <EyeOff className="size-3.5 text-(--ds-text-muted)" strokeWidth={1.75} />
                                    {trans('Hide')}
                                    <span className="font-medium tabular-nums">{selectedServices.filter((s) => !s.hidden).length}</span>
                                </button>
                            ) : null}
                            {selectedServices.some((s) => s.hidden) ? (
                                <button type="button" className="ds-raised-button cursor-pointer text-[13px]!" disabled={hiding} onClick={() => setHidden(false)}>
                                    <Eye className="size-3.5 text-(--ds-text-muted)" strokeWidth={1.75} />
                                    {trans('Unhide')}
                                    <span className="font-medium tabular-nums">{selectedServices.filter((s) => s.hidden).length}</span>
                                </button>
                            ) : null}
                            <button type="button" className="ds-raised-button cursor-pointer text-[13px]!" onClick={() => setSelected([])}>
                                {' ' + trans('Clear') + ' '}
                            </button>
                        </>
                    ) : null}

                    {!showOther && hiddenCount > 0 ? (
                        <button type="button" className="ds-raised-button cursor-pointer text-[13px]!" aria-pressed={showHidden} onClick={() => setShowHidden(!showHidden)}>
                            {showHidden ? <EyeOff className="size-3.5 text-(--ds-text-muted)" strokeWidth={1.75} /> : <Eye className="size-3.5 text-(--ds-text-muted)" strokeWidth={1.75} />}
                            {showHidden ? trans('Leave out hidden') : trans('Show hidden')}
                            <span className="text-(--ds-text-muted) tabular-nums">{hiddenCount}</span>
                        </button>
                    ) : null}

                    {!showOther && canManage ? (
                        <button type="button" className="ds-raised-button cursor-pointer text-[13px]!" onClick={() => startNew()}>
                            <FolderPlus className="size-3.5 text-(--ds-text-muted)" strokeWidth={1.75} />
                            {trans('New group') + ' '}
                        </button>
                    ) : null}

                    {!showOther ? (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <button type="button" className="ds-raised-button cursor-pointer text-[13px]!">
                                    <span className="text-(--ds-text-muted)">{trans('Sort')}</span>
                                    <span className="font-medium">{sortLabel}</span>
                                    <ChevronDown className="size-2.5 text-(--ds-text-muted)" strokeWidth={2} />
                                </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal min-w-40 font-ui" align="end">
                                {serviceSortOptions.map((option) => (
                                    <DropdownMenuItem key={option.value} onSelect={() => setSort({ key: option.value, dir: naturalDir(option.value) })}>
                                        {option.label}
                                        {sort.key === option.value ? <Check className="ml-auto size-3.5" /> : null}
                                    </DropdownMenuItem>
                                ))}
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onSelect={() => toggleSort(sort.key)}>{sort.dir === 'asc' ? trans('Descending') : trans('Ascending')}</DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    ) : null}
                </div>
            </div>

            {showOther && other ? (
                <div className="ds-tile overflow-x-auto" role="table" aria-label={trans('Other processes')}>
                    <div className={cn(processColumns, 'ds-tile-head hidden h-9.5 border-b border-(--ds-divider) px-4 text-xs/4 font-medium text-(--ds-text-muted) md:grid')} role="row">
                        <span role="columnheader">{trans('Process')}</span>
                        <span role="columnheader">{trans('User')}</span>
                        <span role="columnheader">{trans('CPU')}</span>
                        <span role="columnheader">{trans('Memory')}</span>
                        <span role="columnheader">{trans('Processes')}</span>
                    </div>

                    {otherRows.map((group) => (
                        <div key={`${group.user}-${group.name}-${group.kernel}`} className={cn('border-b border-(--ds-divider) px-4 py-2.5 text-[13px]/4', processColumns)} role="row">
                            <span className="flex min-w-0 flex-col gap-0.5" role="cell">
                                {group.kernel ? (
                                    <span className="truncate font-medium">{trans('Kernel')}</span>
                                ) : (
                                    <span className="truncate font-ui-mono text-[12.5px]/4 font-medium" title={group.name}>
                                        {group.name}
                                    </span>
                                )}
                                <span className="truncate text-xs text-(--ds-text-muted) md:hidden">
                                    {group.user} · {bytes(group.memUsed)}
                                </span>
                            </span>
                            <span className="hidden truncate text-(--ds-text-secondary) md:block" role="cell">
                                {group.user || '–'}
                            </span>
                            <span className="flex min-w-0 items-center gap-2" role="cell">
                                <CpuBar cpu={Math.round(group.cpu)} themed className="min-w-0 grow" />
                            </span>
                            <span className="hidden tabular-nums md:block" role="cell">
                                {group.kernel ? '–' : bytes(group.memUsed)}
                            </span>
                            <span className="hidden tabular-nums md:block" role="cell">
                                {group.processes}
                            </span>
                        </div>
                    ))}

                    {otherRows.length === 0 ? (
                        <p className="border-b border-(--ds-divider) px-4 py-8 text-center text-[13px]/5 text-(--ds-text-muted)">
                            {other.top.length ? trans('No processes match this search.') : trans('Nothing outside your services is using much right now.')}
                        </p>
                    ) : null}

                    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-xs/4 text-(--ds-text-muted)">
                        <span>{trans('Not services: started from a login session, cron or the kernel')}</span>
                        <span className="ml-auto tabular-nums">
                            {trans(':cpu% CPU and :memory in total', {
                                cpu: String(Math.round(other.cpu)),
                                memory: bytes(other.memUsed),
                            })}
                        </span>
                    </p>
                </div>
            ) : (
                <div className="ds-tile overflow-x-auto" role="table" aria-label={trans('Services')}>
                    <div className={cn(serviceColumns, 'ds-tile-head hidden h-9.5 border-b border-(--ds-divider) px-4 text-xs/4 font-medium text-(--ds-text-muted) md:grid')} role="row">
                        <SortHeader label={trans('Service')} dir={sortDirOf('name')} onSort={() => toggleSort('name')} />
                        <SortHeader label={trans('Status')} dir={sortDirOf('status')} onSort={() => toggleSort('status')} />
                        <SortHeader label={trans('CPU')} dir={sortDirOf('cpu')} onSort={() => toggleSort('cpu')} />
                        <SortHeader label={trans('Memory')} dir={sortDirOf('memory')} onSort={() => toggleSort('memory')} />
                        <SortHeader label={trans('Uptime')} dir={sortDirOf('uptime')} onSort={() => toggleSort('uptime')} />
                        <SortHeader label={trans('Ports')} dir={sortDirOf('ports')} onSort={() => toggleSort('ports')} />
                        <span role="columnheader">
                            <span className="sr-only">{trans('Details')}</span>
                        </span>
                    </div>

                    {building.map((entry) => (
                        <div key={`building-${entry.jobId}`} className="border-b border-(--ds-divider) last:border-b-0" role="rowgroup">
                            <BuildingServiceRow entry={entry} canManage={canManage} onOpen={() => onOpenLog?.(entry.jobId)} />
                        </div>
                    ))}

                    {groupRows.map((entry) => (
                        <div key={entry.id} className="border-b border-(--ds-divider) last:border-b-0" role="rowgroup">
                            {renderEntry(entry, 0)}
                        </div>
                    ))}

                    {loose.map((service) => (
                        <div key={service.key} className="border-b border-(--ds-divider) last:border-b-0" role="rowgroup">
                            <ServiceRow
                                service={service}
                                stat={statFor(service)}
                                machineId={machineId}
                                selectable={canManage}
                                selected={selected.includes(service.key)}
                                onToggle={() => toggleSelected(service)}
                            />
                        </div>
                    ))}

                    {empty ? <p className="px-4 py-8 text-center text-[13px]/5 text-(--ds-text-muted)">{' ' + trans('No services match these filters.') + ' '}</p> : null}
                </div>
            )}

            <GroupDialog<string>
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                noun="service"
                items={dialogItems}
                editing={!!editing}
                initialName={initialName}
                initialSelected={initialSelected}
                processing={saving}
                errors={errors}
                onSave={save}
                onDelete={() => editing && remove(editing)}
                extra={
                    <>
                        {groups.length > (editing ? 1 : 0) ? (
                            <div className="flex flex-col gap-1.5">
                                <span className="text-[13px]/5 font-medium text-(--ds-text-muted)">{trans('Inside')}</span>
                                <SelectMenu<number>
                                    value={parent ?? 0}
                                    options={parentOptions}
                                    className="ds-raised-button h-9 w-full text-[13px]"
                                    aria-label={trans('Inside')}
                                    onValueChange={(value) => setParent(value || null)}
                                />
                                <InputError message={errors.parent} />
                            </div>
                        ) : null}
                        {editingNow ? (
                            <ImageUploadField
                                field="icon"
                                maxSize="2 MB"
                                label={trans('Icon')}
                                imageUrl={editingNow.iconUrl ?? null}
                                fallback={editingNow.name.charAt(0).toUpperCase()}
                                uploadUrl={groupIconUrl(editingNow.id)}
                                removeUrl={groupIconUrl(editingNow.id)}
                            />
                        ) : null}
                    </>
                }
            />
        </div>
    );
}
