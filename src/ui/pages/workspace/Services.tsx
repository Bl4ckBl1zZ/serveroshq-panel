/** resources/js/pages/workspace/Services.vue */
import { Check, Plus } from 'lucide-react';
import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTable from '@/ui/components/dash/DashTable';
import DashTh from '@/ui/components/dash/DashTh';
import EmptyArt from '@/ui/components/dash/EmptyArt';
import SearchWell from '@/ui/components/dash/SearchWell';
import type { SearchWellHandle } from '@/ui/components/dash/SearchWell';
import TablePagination from '@/ui/components/dash/TablePagination';
import ToolbarButton from '@/ui/components/dash/ToolbarButton';
import ExternalServiceDialog from '@/ui/components/externalServices/ExternalServiceDialog';
import ExternalServiceListRow from '@/ui/components/externalServices/ExternalServiceListRow';
import ExternalServiceRows from '@/ui/components/externalServices/ExternalServiceRows';
import { kindLabel } from '@/ui/components/externalServices/externalServices';
import type { ExternalServiceRow } from '@/ui/components/externalServices/externalServices';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { buildingServices } from '@/ui/components/machines/buildingServices';
import type { DeployJob } from '@/ui/components/machines/buildingServices';
import { serviceSortOptions, statusTabs } from '@/ui/components/machines/serviceFilters';
import type { StatusFilter, WorkspaceService } from '@/ui/components/machines/serviceFilters';
import { isManaged, passes } from '@/ui/components/machines/serviceFormat';
import { groupValue, naturalDir, nextSort, serviceValue, sortRows } from '@/ui/components/machines/serviceSort';
import type { ServiceSortKey, SortDir, SortState } from '@/ui/components/machines/serviceSort';
import type { ServiceGroup } from '@/ui/components/machines/ServicesTable';
import { postAction, stackServices } from '@/ui/components/services/composeStack';
import { groupTree } from '@/ui/components/services/groupTree';
import RemoveStackDialog from '@/ui/components/services/RemoveStackDialog';
import ServiceGroupDialog from '@/ui/components/services/ServiceGroupDialog';
import ServiceListBuildingRow from '@/ui/components/services/ServiceListBuildingRow';
import ServiceListGroupRow from '@/ui/components/services/ServiceListGroupRow';
import type { StackAction } from '@/ui/components/services/ServiceListGroupRow';
import ServiceListRow from '@/ui/components/services/ServiceListRow';
import { displayName, imageLabel } from '@/ui/components/services/serviceList';
import type { AdoptJob, ListMachine } from '@/ui/components/services/serviceList';
import StatusTab from '@/ui/components/services/StatusTab';
import type { StatusTabIcon } from '@/ui/components/services/StatusTab';
import type { Guide } from '@/ui/components/services/TreeGuide';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import IconTip from '@/ui/components/workspace/IconTip';
import ConnectMachineButton from '@/ui/components/workspace/ConnectMachineButton';
import type { ServiceTemplate } from '@/ui/components/workspace/DeployServiceDialog';
import { usePagination } from '@/ui/composables/usePagination';
import { useWhenVisible } from '@/ui/composables/useWhenVisible';
import { describe, errorMessage, jobReason } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import servicesRoutes from '@/ui/routes/workspace/machines/services';
import serviceGroupsRoutes from '@/ui/routes/workspace/service-groups';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

const loadDeployDialog = () => import('@/ui/components/workspace/DeployServiceDialog');
const DeployServiceDialog = lazy(loadDeployDialog);

type Props = {
    workspace: Workspace;
    services: WorkspaceService[];
    groups: ServiceGroup[];
    machines: ListMachine[];
    templates: ServiceTemplate[];
    deployEnabled: boolean;
    deploys: (DeployJob & { machineId: number })[];
    adopts: AdoptJob[];
    externals: ExternalServiceRow[];
};

type GroupRow = {
    type: 'group';
    id: string;
    kind: 'group' | 'stack';
    /** The saved group, or null for a Compose stack. */
    group: ServiceGroup | null;
    name: string;
    iconUrl: string | null;
    /** Every service in the group, the groups inside it included. */
    services: WorkspaceService[];
    /** Every external service in it, the groups inside it included. */
    externals: ExternalServiceRow[];
    /** What sits directly inside, in list order: groups, services, then external services. */
    items: Row[];
};

type Row = { type: 'service'; id: string; service: WorkspaceService } | { type: 'external'; id: string; external: ExternalServiceRow } | GroupRow;

type PendingAdopt = { jobId: string; toast: string | number; name: string; seen: boolean; since: number };

// An adopt job never seen in `adopts` by then is taken as gone.
const ADOPT_UNSEEN_MS = 60_000;

/** A pending adopt missing from `adopts`: the server only lists recent ones, so one that dropped out is done. */
export function adoptGone(pending: Pick<PendingAdopt, 'seen' | 'since'>, now: number): boolean {
    return pending.seen || now - pending.since > ADOPT_UNSEEN_MS;
}

const tabIcons: Record<StatusFilter, StatusTabIcon> = {
    all: 'layers-fill',
    managed: 'managed-fill',
    running: 'running-fill',
    stopped: 'activity-fill',
    problems: 'info-fill',
};

const closedKey = 'serveros:services:closed-groups';
const reloadOnly = ['services', 'groups', 'machines', 'deploys', 'adopts', 'externals'];

/** Which status tab an external service counts under: only what a monitor says is up or down. */
function externalPasses(service: ExternalServiceRow, filter: StatusFilter): boolean {
    switch (filter) {
        case 'all':
            return true;
        case 'running':
            return service.status === 'up';
        case 'stopped':
            return service.status === 'paused';
        case 'problems':
            return service.status === 'down';
        default:
            return false;
    }
}
const moving = ['queued', 'accepted', 'running'];

function noSubscription(): () => void {
    return () => {};
}

function readClosed(): Set<string> {
    try {
        return new Set(JSON.parse(localStorage.getItem(closedKey) ?? '[]'));
    } catch {
        return new Set();
    }
}

function isOnline(machine: ListMachine): boolean {
    return ['online', 'degraded'].includes(machine.connection);
}

function adoptKey(machineId: number, key: string): string {
    return `${machineId}:${key}`;
}

/** A service's value for the sorted column, as its row shows it; null is an empty cell, sorted last. */
function sortValueOf(service: WorkspaceService, name: string, key: ServiceSortKey, machineById: Map<number, ListMachine>, now: number): number | string | null {
    return serviceValue({ ...service, name }, service.stat, key, machineById.get(service.machine.id)?.connection === 'offline', now);
}

/** Services in the order of the sorted column. Inside a group or stack (`nested`) a row can show a shorter name. */
function sortServices(services: WorkspaceService[], sort: SortState, machineById: Map<number, ListMachine>, now: number, nested = false): WorkspaceService[] {
    return sortRows(
        services,
        (service) => sortValueOf(service, displayName(service, nested), sort.key, machineById, now),
        (service) => displayName(service, nested),
        sort,
    );
}

function rowName(row: Row): string {
    return row.type === 'service' ? displayName(row.service) : row.type === 'external' ? row.external.name : row.name;
}

/** Rows in the order of the sorted column: a group by what it holds, as its row shows it. */
function sortListRows<T extends Row>(rows: T[], sort: SortState, machineById: Map<number, ListMachine>, now: number): T[] {
    const value = (row: Row): number | string | null => {
        if (row.type === 'service') return sortValueOf(row.service, displayName(row.service), sort.key, machineById, now);
        if (sort.key === 'name') return rowName(row).toLocaleLowerCase();
        if (row.type === 'external') return null;
        // Like its row, a group reads Offline only when everything in it is on one machine.
        const machineIds = new Set(row.services.map((service) => service.machine.id));
        const offline = machineIds.size === 1 && machineById.get([...machineIds][0])?.connection === 'offline';

        return groupValue(
            row.services,
            row.services.map((service) => service.stat),
            sort.key,
            offline,
            now,
        );
    };

    return sortRows(rows, value, rowName, sort);
}

function clockNow(): number {
    return Date.now();
}

export default function Services({ workspace, services, groups, machines, templates, deployEnabled, deploys, adopts, externals = [] }: Props) {
    const page = usePage<{ workspaceAccess: WorkspaceAccess | null }>();
    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;

    const machineById = useMemo(() => new Map(machines.map((machine) => [machine.id, machine])), [machines]);

    const deployTargets = canManage && deployEnabled ? machines.filter(isOnline) : [];

    // Why Deploy service is off, so hovering it says what to do instead of nothing.
    const deployBlocked = ((): { label: string; hint: string } | null => {
        if (deployTargets.length) return null;
        if (!canManage) return { label: trans('Your role can’t deploy here'), hint: trans('Ask an owner or admin of the workspace.') };
        if (!deployEnabled) return { label: trans('Deploying isn’t set up on this panel yet'), hint: trans('The panel needs its daemon gateway to send commands.') };

        return {
            label: trans('Deploying needs a machine that is online'),
            hint: machines.length === 1 ? trans(':name is offline', { name: machines[0].name }) : trans(':count are offline', { count: String(machines.length) }),
        };
    })();

    const waitingForScan = machines.some((m) => !m.scanned);

    const [aboutOpen, setAboutOpen] = useState(false);
    const [deployOpen, setDeployOpen] = useState(false);
    const [deployMachine, setDeployMachine] = useState<number | null>(null);
    const [addExternalOpen, setAddExternalOpen] = useState(false);
    const [groupDialog, setGroupDialog] = useState<{ open: boolean; editing: ServiceGroup | null; parent: number | null }>({ open: false, editing: null, parent: null });

    function openGroupDialog(editing: ServiceGroup | null, parent: number | null = null): void {
        setGroupDialog({ open: true, editing, parent });
    }

    function deleteGroup(group: ServiceGroup): void {
        router.delete(onWorkspace(serviceGroupsRoutes.destroy({ workspace: workspace.slug, group: group.id })).url, {
            preserveScroll: true,
            preserveState: true,
            onSuccess: () => toast.success(trans('Deleted the :name group. What it held stays.', { name: group.name })),
        });
    }

    function deployTo(id: number): void {
        setDeployMachine(id);
        setDeployOpen(true);
    }

    const [filter, setFilter] = useState<StatusFilter>('all');
    const [search, setSearch] = useState('');
    const [sort, setSort] = useState<SortState>({ key: 'cpu', dir: 'desc' });
    /** A machine's id, 'external' for the services that aren't on one, or null for all. */
    const [machineFilter, setMachineFilter] = useState<number | 'external' | null>(null);
    const [grouping, setGrouping] = useState<'groups' | 'none'>('groups');
    const searchWell = useRef<SearchWellHandle>(null);

    const [showHidden, setShowHidden] = useState(false);
    const hiddenCount = services.filter((service) => service.hidden).length;

    useWatch(hiddenCount, (count) => {
        if (count === 0) setShowHidden(false);
    });

    const shown = useMemo(() => (showHidden ? services : services.filter((service) => !service.hidden)), [showHidden, services]);

    const tabs = statusTabs(shown).map((tab) => ({ ...tab, count: tab.count + externals.filter((service) => externalPasses(service, tab.value)).length }));

    const sortLabel = serviceSortOptions.find((o) => o.value === sort.key)?.label ?? '';

    /** Clicking a column header sorts by it, or flips the direction when it already is. */
    function toggleSort(key: ServiceSortKey): void {
        setSort((current) => nextSort(current, key));
    }

    function sortDirOf(key: ServiceSortKey): SortDir | null {
        return sort.key === key ? sort.dir : null;
    }

    const machineOptions = machines.filter((m) => services.some((s) => s.machine.id === m.id));

    const filterLabel = machineFilter === 'external' ? trans('External') : (machines.find((m) => m.id === machineFilter)?.name ?? trans('Filter'));

    const groupingLabels = {
        groups: trans('Groups'),
        none: trans('No groups'),
    };

    const needle = search.trim().toLowerCase();

    const [sortNow, setSortNow] = useState(0);

    const visible = useMemo(() => {
        const matching = shown
            .filter((s) => passes(s, filter))
            .filter((s) => machineFilter === null || s.machine.id === machineFilter)
            .filter(
                (s) =>
                    !needle ||
                    [displayName(s), s.name, s.manager, s.kind, imageLabel(s.details?.image) ?? '', s.ports.join(' '), s.machine.name]
                        .join(' ')
                        .toLowerCase()
                        .includes(needle),
            );

        return sortServices(matching, sort, machineById, sortNow / 1000);
    }, [shown, filter, machineFilter, needle, sort, machineById, sortNow]);

    const visibleExternals = useMemo(
        () => {
            const matching = externals
                .filter((service) => externalPasses(service, filter))
                .filter(() => machineFilter === null || machineFilter === 'external')
                .filter(
                    (service) =>
                        !needle ||
                        [service.name, service.provider ?? '', service.kind, kindLabel(service.kind), service.url ?? '', service.host ?? '', service.railway?.project ?? '', service.railway?.environment ?? '']
                            .join(' ')
                            .toLowerCase()
                            .includes(needle),
                );

            // Only the name column reorders external services; under the others they stay by name.
            return sortRows(
                matching,
                (service) => (sort.key === 'name' ? service.name.toLocaleLowerCase() : null),
                (service) => service.name,
                sort,
            );
        },
        [externals, filter, machineFilter, needle, sort],
    );

    const building = useMemo(
        () =>
            machines
                .filter((m) => machineFilter === null || m.id === machineFilter)
                .flatMap((machine) =>
                    buildingServices(
                        deploys.filter((job) => job.machineId === machine.id),
                        services.filter((s) => s.machine.id === machine.id),
                        machine.scannedAt,
                    ).map((entry) => ({ ...entry, machine })),
                )
                .filter((entry) => !needle || `${entry.name} ${entry.machine.name}`.toLowerCase().includes(needle)),
        [machines, machineFilter, deploys, services, needle],
    );

    function openDeployLog(machineId: number, jobId: string): void {
        router.visit(onWorkspace(machinesRoutes.show({ workspace: workspace.slug, machine: machineId }, { query: { job: jobId } })).url);
    }

    const rows = useMemo<Row[]>(() => {
        if (grouping === 'none') {
            return visible.map((service) => ({
                type: 'service' as const,
                id: `${service.machine.id}:${service.key}`,
                service,
            }));
        }

        const now = sortNow / 1000;
        const tree = groupTree(groups, visible, visibleExternals);
        const showEmpty = !needle && filter === 'all' && machineFilter === null;
        const serviceRow = (service: WorkspaceService): Row => ({ type: 'service', id: `${service.machine.id}:${service.key}`, service });
        const externalRow = (external: ExternalServiceRow): Row => ({ type: 'external', id: `external:${external.id}`, external });

        const groupRow = (id: number): GroupRow | null => {
            const group = tree.byId.get(id)!;
            const children = sortListRows(
                (tree.children.get(id) ?? []).map(groupRow).filter((row): row is GroupRow => row !== null),
                sort,
                machineById,
                now,
            );
            const direct = sortServices(tree.services.get(id) ?? [], sort, machineById, now, true);
            const outside = tree.externals.get(id) ?? [];
            const services = [...children.flatMap((child) => child.services), ...direct];
            const externals = [...children.flatMap((child) => child.externals), ...outside];
            if (!showEmpty && services.length === 0 && externals.length === 0) return null;

            return {
                type: 'group',
                id: `g:${id}`,
                kind: 'group',
                group,
                name: group.name,
                iconUrl: group.iconUrl ?? null,
                services,
                externals,
                items: [...children, ...direct.map(serviceRow), ...outside.map(externalRow)],
            };
        };

        const top = new Map<WorkspaceService, string>();
        const found = new Map<string, Row>();
        for (const id of tree.top) {
            const row = groupRow(id);
            if (row === null) continue;
            found.set(row.id, row);
            row.services.forEach((service) => top.set(service, row.id));
        }

        const stacks = new Map<string, WorkspaceService[]>();
        for (const s of visible) {
            const project = s.details?.compose_project;
            if (!project || tree.owner.has(s)) continue;
            const id = `${s.machine.id}:s:${project}`;
            stacks.set(id, [...(stacks.get(id) ?? []), s]);
        }
        for (const [id, list] of stacks) {
            if (list.length < 2) continue;
            list.forEach((s) => top.set(s, id));
            found.set(id, {
                type: 'group',
                id,
                kind: 'stack',
                group: null,
                name: String(list[0].details?.compose_project).replace(/^serveros-/, ''),
                iconUrl: null,
                services: list,
                externals: [],
                items: sortServices(list, sort, machineById, now, true).map(serviceRow),
            });
        }

        // Then the top level, groups by their aggregate; ones with none (only external services, or empty) come last.
        const result: Row[] = [];
        const placed = new Set<string>();
        for (const service of visible) {
            const id = top.get(service);
            if (id === undefined) {
                result.push(serviceRow(service));
            } else if (!placed.has(id)) {
                placed.add(id);
                result.push(found.get(id)!);
            }
        }
        for (const [id, row] of found) {
            if (!placed.has(id)) result.push(row);
        }

        return sortListRows(result, sort, machineById, now);
    }, [grouping, visible, visibleExternals, groups, needle, filter, machineFilter, sort, machineById, sortNow]);

    // External services in a group show there, not in the External section.
    const looseExternals = useMemo(() => {
        if (grouping === 'none') return visibleExternals;
        const held = groupTree(groups, [], visibleExternals).heldExternals;

        return visibleExternals.filter((external) => !held.has(external));
    }, [grouping, groups, visibleExternals]);

    // A group is one row here, so a page never splits one.
    const {
        page: tablePage,
        setPage: setTablePage,
        pageSize,
        setPageSize,
        pages,
        paged: pagedRows,
        total: rowCount,
    } = usePagination(rows, 'services', [search, filter, sort, machineFilter, grouping]);

    // Closed groups are remembered on this browser; read after hydration.
    const storedClosed = useSyncExternalStore(
        noSubscription,
        () => localStorage.getItem(closedKey) ?? '[]',
        () => '[]',
    );
    const [toggledClosed, setToggledClosed] = useState<Set<string> | null>(null);
    const closed = useMemo(() => toggledClosed ?? (storedClosed === '[]' ? new Set<string>() : readClosed()), [toggledClosed, storedClosed]);

    function isOpen(id: string): boolean {
        return !closed.has(id) || needle !== '';
    }

    function toggle(id: string): void {
        const next = new Set(closed);
        if (!next.delete(id)) next.add(id);
        setToggledClosed(next);
        try {
            localStorage.setItem(closedKey, JSON.stringify([...next]));
        } catch {}
    }

    function serviceArgs(service: WorkspaceService) {
        return {
            workspace: workspace.slug,
            machine: service.machine.id,
            service: service.app ? `app:${service.app}` : service.key,
        };
    }

    function serviceUrl(service: WorkspaceService): string {
        return onWorkspace(servicesRoutes.show(serviceArgs(service))).url;
    }

    function open(service: WorkspaceService, event: MouseEvent): void {
        if (event.metaKey || event.ctrlKey) {
            window.open(serviceUrl(service), '_blank');

            return;
        }
        router.visit(serviceUrl(service));
    }

    function openExternal(service: ExternalServiceRow, event: MouseEvent): void {
        if (event.metaKey || event.ctrlKey) {
            window.open(service.href, '_blank');

            return;
        }
        router.visit(service.href);
    }

    const updatedAt = useRef(0);
    const [ago, setAgo] = useState(0);
    const updatedLabel = trans('Live · updated :ago ago', {
        ago: ago < 60 ? `${ago}s` : `${Math.round(ago / 60)}m`,
    });

    function markUpdated(): void {
        updatedAt.current = clockNow();
        setAgo(0);
        setSortNow(updatedAt.current);
    }

    function refresh(): void {
        router.reload({
            only: reloadOnly,
            onSuccess: markUpdated,
        });
    }

    function setHidden(service: WorkspaceService, hidden: boolean): void {
        const name = displayName(service);
        router.put(
            onWorkspace(
                servicesRoutes.hide({
                    workspace: workspace.slug,
                    machine: service.machine.id,
                }),
            ).url,
            { services: [service.key], hidden },
            {
                preserveScroll: true,
                preserveState: true,
                onSuccess: () =>
                    toast.success(
                        hidden
                            ? trans(':displayName is hidden from the lists. It still runs as before.', { displayName: name })
                            : trans(':displayName shows in the lists again.', {
                                  displayName: name,
                              }),
                    ),
            },
        );
    }

    /* A Compose stack's menu: start, stop or restart all of it, or remove it. */
    const stackBusy = useRef(false);
    const [removingStack, setRemovingStack] = useState<GroupRow | null>(null);

    async function stackAction(row: GroupRow, action: StackAction): Promise<void> {
        if (action === 'remove') {
            setRemovingStack(row);

            return;
        }
        if (stackBusy.current) return;
        const managed = stackServices(row.services, services).filter(isManaged);
        if (!managed.length) {
            toast.error(trans('Adopt these services first so ServerOS can control them.'));

            return;
        }

        stackBusy.current = true;
        const results = await Promise.all(managed.map((service) => postAction(workspace.slug, service, { action })));
        stackBusy.current = false;

        const failed = results.find((result) => !result.ok);
        if (failed) toast.error(failed.error);
        if (results.some((result) => result.ok)) {
            const started = {
                start: trans('Starting :name…', { name: row.name }),
                stop: trans('Stopping :name…', { name: row.name }),
                restart: trans('Restarting :name…', { name: row.name }),
            };
            toast.success(started[action]);
            refresh();
        }
    }

    const [pendingAdopts, setPendingAdopts] = useState<Record<string, PendingAdopt>>({});
    const [sending, setSending] = useState<string | null>(null);

    function isAdopting(service: WorkspaceService): boolean {
        const key = adoptKey(service.machine.id, service.key);

        return sending === key || key in pendingAdopts || adopts.some((job) => job.machineId === service.machine.id && job.service === service.key && moving.includes(job.state));
    }

    // The poll reads the latest values through this ref.
    const live = useRef({ waitingForScan, pendingAdopts, adopts, building });
    useEffect(() => {
        live.current = { waitingForScan, pendingAdopts, adopts, building };
    });

    const whenVisible = useWhenVisible();
    const pollRef = useRef<() => void>(() => {});

    async function adopt(service: WorkspaceService): Promise<void> {
        const key = adoptKey(service.machine.id, service.key);
        if (isAdopting(service)) return;
        const name = displayName(service);
        setSending(key);

        try {
            const response = await fetch(
                onWorkspace(
                    servicesRoutes.action({
                        workspace: workspace.slug,
                        machine: service.machine.id,
                        service: service.key,
                    }),
                ).url,
                {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
                    },
                    body: JSON.stringify({ action: 'adopt' }),
                },
            );
            const body = await response.json().catch(() => ({}));

            if (!response.ok) {
                toast.error(describe(response.status, body));

                return;
            }

            const pending = {
                ...live.current.pendingAdopts,
                [key]: {
                    jobId: String(body.jobId ?? ''),
                    toast: toast.loading(
                        trans(':verb :name…', {
                            verb: trans('Adopting'),
                            name,
                        }),
                    ),
                    name,
                    seen: false,
                    since: clockNow(),
                },
            };
            live.current.pendingAdopts = pending;
            setPendingAdopts(pending);
            refresh();
            pollRef.current();
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setSending(null);
        }
    }

    useWatch(adopts, (jobs) => {
        const next = { ...live.current.pendingAdopts };
        for (const [key, pending] of Object.entries(next)) {
            const job = jobs.find((j) => j.id === pending.jobId);
            if (!job) {
                if (adoptGone(pending, clockNow())) {
                    toast.dismiss(pending.toast);
                    delete next[key];
                }
                continue;
            }
            if (moving.includes(job.state)) {
                if (!pending.seen) next[key] = { ...pending, seen: true };
                continue;
            }

            if (job.state === 'succeeded') {
                toast.success(
                    trans(':verb :name.', {
                        verb: trans('Adopted'),
                        name: pending.name,
                    }),
                    { id: pending.toast },
                );
            } else {
                toast.error(
                    jobReason(
                        job.error,
                        trans('Couldn’t :action :displayName.', {
                            action: trans('adopt'),
                            displayName: pending.name,
                        }),
                    ),
                    { id: pending.toast },
                );
            }
            delete next[key];
        }
        live.current.pendingAdopts = next;
        setPendingAdopts(next);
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
        let timer: ReturnType<typeof setTimeout> | undefined;

        function poll(): void {
            clearTimeout(timer);
            if (stopped) return;
            const state = live.current;
            const busy = state.waitingForScan || Object.keys(state.pendingAdopts).length > 0 || state.adopts.some((job) => moving.includes(job.state)) || state.building.some((entry) => entry.state !== 'failed');
            timer = setTimeout(
                () =>
                    whenVisible(() =>
                        router.reload({
                            only: reloadOnly,
                            onSuccess: () => {
                                updatedAt.current = clockNow();
                                setAgo(0);
                                setSortNow(updatedAt.current);
                            },
                            onFinish: poll,
                        }),
                    ),
                busy ? 5000 : 15000,
            );
        }

        pollRef.current = poll;
        updatedAt.current = clockNow();
        const start = setTimeout(() => setSortNow(updatedAt.current), 0);
        window.addEventListener('keydown', onKeydown);
        poll();
        const clock = setInterval(() => setAgo(Math.max(0, Math.round((clockNow() - updatedAt.current) / 1000))), 1000);
        void loadDeployDialog();

        return () => {
            stopped = true;
            pollRef.current = () => {};
            window.removeEventListener('keydown', onKeydown);
            clearTimeout(timer);
            clearTimeout(start);
            clearInterval(clock);
        };
    }, [whenVisible]);

    function renderService(service: WorkspaceService, guides: Guide[]): ReactNode {
        return (
            <ServiceListRow
                key={`${service.machine.id}:${service.key}`}
                service={service}
                machine={machineById.get(service.machine.id)}
                href={serviceUrl(service)}
                guides={guides}
                canManage={canManage}
                adopting={isAdopting(service)}
                onOpen={(event) => open(service, event)}
                onAdopt={() => void adopt(service)}
                onHide={(hidden) => setHidden(service, hidden)}
            />
        );
    }

    function renderExternal(external: ExternalServiceRow, guides: Guide[]): ReactNode {
        return <ExternalServiceListRow key={`external-${external.id}`} service={external} guides={guides} onOpen={(event) => openExternal(external, event)} />;
    }

    // `guides` are the group row's own tree lines; `trail` carries the outer groups' lines down past what it holds.
    function renderGroup(row: GroupRow, guides: Guide[], trail: Guide[]): ReactNode {
        const expanded = isOpen(row.id);
        const machineIds = [...new Set(row.services.map((service) => service.machine.id))];
        const group = row.group;
        const editable = canManage && group !== null;

        return (
            <Fragment key={row.id}>
                <ServiceListGroupRow
                    name={row.name}
                    kind={row.kind}
                    iconUrl={row.iconUrl}
                    services={row.services}
                    externals={row.externals.length}
                    groups={row.items.filter((item) => item.type === 'group').length}
                    machine={machineIds.length === 1 ? machineById.get(machineIds[0]) : undefined}
                    machines={machineIds.length}
                    open={expanded}
                    guides={guides}
                    onToggle={() => toggle(row.id)}
                    onEdit={editable ? () => openGroupDialog(group) : undefined}
                    onAddInside={editable ? () => openGroupDialog(null, group.id) : undefined}
                    onDelete={editable ? () => deleteGroup(group) : undefined}
                    whole={row.kind === 'stack' ? stackServices(row.services, services) : undefined}
                    onAction={canManage && row.kind === 'stack' ? (action) => void stackAction(row, action) : undefined}
                />
                {expanded
                    ? row.items.map((item, index) => {
                          const last = index === row.items.length - 1;
                          const own: Guide[] = [...trail, last ? 'last' : 'middle'];

                          if (item.type === 'service') return renderService(item.service, own);
                          if (item.type === 'external') return renderExternal(item.external, own);

                          return renderGroup(item, own, [...trail, last ? 'none' : 'pass']);
                      })
                    : null}
            </Fragment>
        );
    }

    const learnMore = (
        <button
            type="button"
            className="cursor-pointer font-medium text-dash-blue hover:underline hover:underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
            onClick={() => setAboutOpen(true)}
        >
            {trans('Learn more')}
        </button>
    );

    return (
        <>
            <Head title={trans('Services')} />

            <DashHeader
                crumbs={[{ label: trans('Services') }]}
                actions={
                    machines.length || canManage ? (
                        <>
                            {canManage ? <DashButton icon="globe-fill" label={trans('Add external service')} onClick={() => setAddExternalOpen(true)} /> : null}
                            {!machines.length ? null : deployTargets.length > 1 ? (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <DashButton variant="primary" icon={Plus} label={trans('Deploy service')} />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-48 font-ui" align="end">
                                    <DropdownMenuLabel className="text-[11.5px]/4 font-medium text-fg-muted">{trans('Deploy to')}</DropdownMenuLabel>
                                    {deployTargets.map((machine) => (
                                        <DropdownMenuItem key={machine.id} onSelect={() => deployTo(machine.id)}>
                                            <span className="truncate">{machine.name}</span>
                                        </DropdownMenuItem>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        ) : deployBlocked ? (
                            <IconTip label={deployBlocked.label} hint={deployBlocked.hint} align="end">
                                <span
                                    tabIndex={0}
                                    className="inline-flex cursor-not-allowed rounded-[8px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                                    aria-label={`${trans('Deploy service')}: ${deployBlocked.label}`}
                                >
                                    <DashButton variant="primary" icon={Plus} label={trans('Deploy service')} className="pointer-events-none" disabled tabIndex={-1} />
                                </span>
                            </IconTip>
                        ) : (
                            <DashButton
                                variant="primary"
                                icon={Plus}
                                label={trans('Deploy service')}
                                onClick={() => {
                                    if (deployTargets[0]) deployTo(deployTargets[0].id);
                                }}
                            />
                            )}
                        </>
                    ) : undefined
                }
            />

            {machines.length === 0 && externals.length === 0 ? (
                <div className="flex min-h-full flex-col items-center justify-center px-6 py-16 text-center">
                    <EmptyArt kind="drop" />
                    <h2 className="mt-6 text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('No services yet')}</h2>
                    <p className="mt-1 max-w-sm text-[13px]/5 text-pretty text-fg-tertiary">
                        {trans('Connect a machine and everything already running on it shows up here: apps, sites, databases, workers.')} {learnMore}
                    </p>
                    <ConnectMachineButton className="mt-5" />
                </div>
            ) : services.length === 0 && building.length === 0 && externals.length === 0 ? (
                <div className="flex min-h-full flex-col items-center justify-center px-6 py-16 text-center">
                    <EmptyArt kind="drop" />
                    <h2 className="mt-6 text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{waitingForScan ? trans('Looking for services') : trans('Nothing running yet')}</h2>
                    <p className="mt-1 max-w-sm text-[13px]/5 text-pretty text-fg-tertiary">
                        {waitingForScan
                            ? trans('The daemon is scanning for what already runs. Services appear here as soon as it reports back.')
                            : trans('Deploy an app, a site or a database from the library, and it shows up here.')}{' '}
                        {learnMore}
                    </p>
                    {!waitingForScan && deployTargets.length ? (
                        <DashButton variant="primary" className="mt-5" icon={Plus} label={trans('Deploy service')} onClick={() => deployTo(deployTargets[0].id)} />
                    ) : null}
                </div>
            ) : (
                <>
                    <nav
                        className="flex h-11 shrink-0 [scrollbar-width:none] items-center gap-0.5 overflow-x-auto border-b-[0.5px] border-edge-tabs pl-3.5 [&::-webkit-scrollbar]:hidden"
                        aria-label={trans('Filter by status')}
                    >
                        {tabs.map((tab) => (
                            <StatusTab key={tab.value} label={tab.label} icon={tabIcons[tab.value]} count={tab.count} active={filter === tab.value} onClick={() => setFilter(tab.value)} />
                        ))}
                    </nav>

                    <div className="flex min-h-14 flex-wrap items-center gap-2 px-5 py-3">
                        <SearchWell ref={searchWell} value={search} onValueChange={setSearch} placeholder={trans('Search services')} width={260} shortcut="/" className="max-sm:w-full!" />

                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <ToolbarButton icon="filter-fill" label={filterLabel} active={machineFilter !== null} />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal max-h-[60svh] min-w-48 overflow-y-auto font-ui" align="start">
                                <DropdownMenuLabel className="text-[11.5px]/4 font-medium text-fg-muted">{trans('Machine')}</DropdownMenuLabel>
                                <DropdownMenuItem onSelect={() => setMachineFilter(null)}>
                                    {trans('All machines')}
                                    {machineFilter === null ? <Check className="ml-auto size-3.5" /> : null}
                                </DropdownMenuItem>
                                {externals.length ? (
                                    <DropdownMenuItem onSelect={() => setMachineFilter('external')}>
                                        {trans('External')}
                                        {machineFilter === 'external' ? <Check className="ml-auto size-3.5" /> : null}
                                    </DropdownMenuItem>
                                ) : null}
                                {machineOptions.length ? <DropdownMenuSeparator /> : null}
                                {machineOptions.map((option) => (
                                    <DropdownMenuItem key={option.id} onSelect={() => setMachineFilter(option.id)}>
                                        <span className="truncate">{option.name}</span>
                                        {machineFilter === option.id ? <Check className="ml-auto size-3.5" /> : null}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>

                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <ToolbarButton icon="folder-fill" label={groupingLabels[grouping]} active={grouping !== 'groups'} />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal min-w-52 font-ui" align="start">
                                <DropdownMenuLabel className="text-[11.5px]/4 font-medium text-fg-muted">{trans('Group by')}</DropdownMenuLabel>
                                <DropdownMenuItem onSelect={() => setGrouping('groups')}>
                                    {trans('Groups and Compose stacks')}
                                    {grouping === 'groups' ? <Check className="ml-auto size-3.5" /> : null}
                                </DropdownMenuItem>
                                <DropdownMenuItem onSelect={() => setGrouping('none')}>
                                    {trans('No groups')}
                                    {grouping === 'none' ? <Check className="ml-auto size-3.5" /> : null}
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuLabel className="max-w-60 text-[11.5px]/4 font-normal text-fg-muted">{trans('Compose stacks group themselves.')}</DropdownMenuLabel>
                            </DropdownMenuContent>
                        </DropdownMenu>

                        {canManage ? <ToolbarButton icon="plus" label={trans('New group')} onClick={() => openGroupDialog(null)} /> : null}

                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <ToolbarButton icon="sort-fill" label={sortLabel} />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal min-w-40 font-ui" align="start">
                                <DropdownMenuLabel className="text-[11.5px]/4 font-medium text-fg-muted">{trans('Sort by')}</DropdownMenuLabel>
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

                        <ToolbarButton
                            className="pl-3! disabled:cursor-default disabled:hover:text-fg-secondary"
                            active={showHidden}
                            aria-pressed={showHidden}
                            disabled={hiddenCount === 0}
                            title={hiddenCount === 0 ? trans('Nothing is hidden. Hide a service from its menu.') : undefined}
                            onClick={() => setShowHidden(!showHidden)}
                        >
                            {showHidden ? trans('Leave out hidden') : trans('Show hidden')} <span className="text-fg-faint tabular-nums dark:text-[#6b6b6b]">{hiddenCount}</span>
                        </ToolbarButton>

                        <span className="grow" />
                        <span className="flex items-center gap-2 text-[12px]/4 whitespace-nowrap text-fg-muted max-md:hidden">
                            <span className="size-1.5 rounded-full bg-status-live" aria-hidden="true" />
                            {updatedLabel}
                        </span>
                    </div>

                    <DashTable
                        head={
                            <>
                                <DashTh first fill sortable sortDir={sortDirOf('name')} onSort={() => toggleSort('name')} lead={<FilledIcon name="layers-fill" className="-mr-1 text-fg-muted" />}>
                                    {trans('Service')}
                                </DashTh>
                                <DashTh icon="monitors-fill" width={168} sortable sortDir={sortDirOf('status')} onSort={() => toggleSort('status')}>
                                    {trans('Status')}
                                </DashTh>
                                <DashTh icon="machines-fill" width={124}>
                                    {trans('Machine')}
                                </DashTh>
                                <DashTh icon="monitors-fill" width={112} sortable sortDir={sortDirOf('cpu')} onSort={() => toggleSort('cpu')}>
                                    {trans('CPU')}
                                </DashTh>
                                <DashTh icon="package-fill" width={150} sortable sortDir={sortDirOf('memory')} onSort={() => toggleSort('memory')}>
                                    {trans('Memory')}
                                </DashTh>
                                <DashTh icon="globe-fill" width={128} sortable sortDir={sortDirOf('ports')} onSort={() => toggleSort('ports')}>
                                    {trans('Ports')}
                                </DashTh>
                                <DashTh width={92} className="border-r-0!">
                                    <span className="sr-only">{trans('Actions')}</span>
                                </DashTh>
                            </>
                        }
                    >
                        {building.map((entry) => (
                            <ServiceListBuildingRow key={`building-${entry.jobId}`} entry={entry} machineName={entry.machine.name} onOpen={() => openDeployLog(entry.machine.id, entry.jobId)} />
                        ))}

                        {pagedRows.map((row) => (row.type === 'service' ? renderService(row.service, []) : row.type === 'external' ? renderExternal(row.external, []) : renderGroup(row, [], [])))}

                        {tablePage === pages ? (
                            <ExternalServiceRows services={looseExternals} open={isOpen('external')} onToggle={() => toggle('external')} onOpen={openExternal} />
                        ) : null}
                    </DashTable>
                    <TablePagination page={tablePage} onPageChange={setTablePage} pageSize={pageSize} onPageSizeChange={setPageSize} total={rowCount} pages={pages} />

                    {visible.length === 0 && building.length === 0 && visibleExternals.length === 0 ? <p className="px-5 py-10 text-center text-[13px]/5 text-fg-muted">{trans('No services match these filters.')}</p> : null}
                </>
            )}

            <Dialog open={aboutOpen} onOpenChange={setAboutOpen}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{trans('About services')}</DialogTitle>
                        <DialogDescription>{trans('A service is anything running on a machine: an app, a site, a database, a worker, a cache.')}</DialogDescription>
                    </DialogHeader>
                    <ul className="flex list-disc flex-col gap-2.5 pl-4 text-[13px]/5 text-fg-secondary marker:text-fg-faint">
                        <li>
                            <span className="font-medium text-fg-primary">{trans('Found for you.')}</span>
                            {' ' + trans('The daemon scans each machine for containers, systemd units and processes, every hour and after every deploy. Nothing you already run needs moving.')}
                        </li>
                        <li>
                            <span className="font-medium text-fg-primary">{trans('Adopt to control.')}</span>
                            {' ' + trans('Services you deploy here are managed from the start. Adopt one you set up yourself to start, stop, restart, read its logs and open a console.')}
                        </li>
                        <li>
                            <span className="font-medium text-fg-primary">{trans('Deploy from the library.')}</span>
                            {' ' + trans('Pick an app, a site or a database, choose a machine, and it shows up here once it starts.')}
                        </li>
                        <li>
                            <span className="font-medium text-fg-primary">{trans('Group them.')}</span>
                            {' ' + trans('Use New group to put services from any machine, and external services, in a group. Compose stacks group themselves.')}
                        </li>
                    </ul>
                </DialogContent>
            </Dialog>

            {canManage ? (
                <ServiceGroupDialog
                    open={groupDialog.open}
                    onOpenChange={(open) => setGroupDialog((current) => ({ ...current, open }))}
                    workspaceSlug={workspace.slug}
                    services={services}
                    externals={externals}
                    groups={groups}
                    editing={groupDialog.editing}
                    initialParent={groupDialog.parent}
                />
            ) : null}

            {removingStack ? (
                <RemoveStackDialog
                    workspaceSlug={workspace.slug}
                    name={removingStack.name}
                    services={stackServices(removingStack.services, services)}
                    onClose={() => setRemovingStack(null)}
                    onRemoved={refresh}
                />
            ) : null}

            <ExternalServiceDialog open={addExternalOpen} onOpenChange={setAddExternalOpen} workspaceSlug={workspace.slug} onSaved={refresh} />

            {deployMachine !== null ? (
                <Suspense fallback={null}>
                    <DeployServiceDialog open={deployOpen} onOpenChange={setDeployOpen} templates={templates} machineId={deployMachine} onDeployed={refresh} />
                </Suspense>
            ) : null}
        </>
    );
}
