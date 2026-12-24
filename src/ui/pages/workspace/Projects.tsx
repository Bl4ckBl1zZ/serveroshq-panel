/** resources/js/pages/workspace/Projects.vue */
import { Check, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashAvatar from '@/ui/components/dash/DashAvatar';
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
import LogoStack from '@/ui/components/dash/LogoStack';
import SearchWell from '@/ui/components/dash/SearchWell';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import ToolbarButton from '@/ui/components/dash/ToolbarButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import ImportDialog from '@/ui/components/imports/ImportDialog';
import type { ImportPlatform, ImportSetup } from '@/ui/components/imports/types';
import { ago, logoName, stackLabel } from '@/ui/components/projects/format';
import type { DashStatus, Summary } from '@/ui/components/projects/types';
import SavedViewCreate from '@/ui/components/saved-views/SavedViewCreate';
import SavedViewTab from '@/ui/components/saved-views/SavedViewTab';
import TagChip from '@/ui/components/tags/TagChip';
import TagFilter from '@/ui/components/tags/TagFilter';
import TagPicker from '@/ui/components/tags/TagPicker';
import { matchesTags, sameTag, tagFilterFromUrl, tagFilterToUrl } from '@/ui/components/tags/tags';
import type { Tag, TagMatch } from '@/ui/components/tags/tags';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { Input } from '@/ui/components/ui/input';
import { initialSavedViewFilters, useSavedViews } from '@/ui/composables/useSavedViews';
import type { SavedView, SavedViewSummaryRow } from '@/ui/composables/useSavedViews';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machineRoutes from '@/ui/routes/workspace/machines';
import projectRoutes from '@/ui/routes/workspace/projects';
import tagRoutes from '@/ui/routes/workspace/tags';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

type EnvironmentRow = Summary & {
    id: number | null;
    name: string;
    preview: boolean;
};
type ProjectRow = {
    id: number;
    uid: string;
    name: string;
    network: 'none' | 'pending' | 'up' | 'failed';
    createdAt: string | null;
    environments: EnvironmentRow[];
    tags: Tag[];
};
type Row = { project: ProjectRow; env: EnvironmentRow };
type SortKey = 'newest' | 'updated' | 'name' | 'status';
type ProjectView = {
    q: string | null;
    status: string[];
    machines: string[];
    sort: SortKey;
    env: string | null;
    tags: string[];
    match: TagMatch;
};

type Props = {
    workspace: Workspace;
    projects: ProjectRow[];
    tags: Tag[];
    savedViews: SavedView<ProjectView>[];
    activeView: number | null;
    importSetup?: ImportSetup | null;
};

const statusOptions: { value: DashStatus; label: string }[] = [
    { value: 'live', label: 'Live' },
    { value: 'deploying', label: 'Deploying' },
    { value: 'pending', label: 'Pending' },
    { value: 'down', label: 'Down' },
    { value: 'stopped', label: 'Stopped' },
];
const sortOptions: { value: SortKey; label: string }[] = [
    { value: 'newest', label: 'Newest first' },
    { value: 'updated', label: 'Last deployed' },
    { value: 'name', label: 'Name' },
    { value: 'status', label: 'Status' },
];
const statusOrder: DashStatus[] = ['down', 'deploying', 'pending', 'stopped', 'live'];

const defaults: ProjectView = {
    q: null,
    status: [],
    machines: [],
    sort: 'newest',
    env: null,
    tags: [],
    match: 'any',
};

type FilterState = {
    query: string;
    statuses: DashStatus[];
    machineFilter: string[];
    sort: SortKey;
    tab: string | null;
    tagFilter: number[];
    tagMatch: TagMatch;
};

/** The view's filters as the page's state (the Vue `apply`). */
function fromView(filters: ProjectView, tags: Tag[]): FilterState {
    return {
        query: filters.q ?? '',
        statuses: statusOptions.map((option) => option.value).filter((value) => filters.status.includes(value)),
        machineFilter: [...filters.machines],
        sort: sortOptions.some((option) => option.value === filters.sort) ? filters.sort : 'newest',
        tab: filters.env,
        tagFilter: (filters.tags ?? []).map(Number).filter((id) => tags.some((tag) => tag.id === id)),
        tagMatch: filters.match === 'all' ? 'all' : 'any',
    };
}

/** Picked project uids that are on screen, so bulk actions never reach projects the filters hide. */
export function pickedOnScreen(picked: Record<string, boolean>, rows: { project: { uid: string } }[]): string[] {
    return Object.entries(picked)
        .filter(([uid, on]) => on && rows.some((r) => r.project.uid === uid))
        .map(([uid]) => uid);
}

function toggle<T>(list: T[], value: T): T[] {
    return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

const noSubscription = () => () => {};

export default function Projects({ workspace, projects, tags, savedViews, activeView, importSetup }: Props) {
    const page = usePage<{ workspaceAccess: WorkspaceAccess | null }>();
    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;
    const canImport = page.props.workspaceAccess?.permissions.includes('manage-settings') ?? false;
    const [importing, setImporting] = useState(false);
    const [importMachine, setImportMachine] = useState<number | null>(null);
    const [importPlatform, setImportPlatform] = useState<ImportPlatform | null>(null);

    function openImport(machine: number | null = null, platform: ImportPlatform | null = null): void {
        setImportMachine(machine);
        setImportPlatform(platform);
        setImporting(true);
        router.reload({ only: ['importSetup'] });
    }

    const connectUrl = onWorkspace(machineRoutes.index(workspace.slug, { query: { connect: 1 } })).url;

    function projectUrl(row: Row): string {
        const first = row.project.environments[0];

        return onWorkspace(
            projectRoutes.show({ workspace: workspace.slug, project: row.project.uid }, row.env.id !== null && row.env.id !== first?.id ? { query: { env: row.env.id } } : undefined),
        ).url;
    }

    const tabs: string[] = [];
    for (const project of projects) {
        for (const env of project.environments) {
            if (!env.preview && !tabs.includes(env.name)) tabs.push(env.name);
        }
    }

    const [initial] = useState(() => {
        const start = initialSavedViewFilters(savedViews, activeView, defaults);
        return { state: fromView(start.filters, tags), fromView: start.fromView };
    });
    const [tab, setTab] = useState<string | null>(initial.state.tab);
    const [query, setQuery] = useState(initial.state.query);
    const [statuses, setStatuses] = useState<DashStatus[]>(initial.state.statuses);
    const [machineFilter, setMachineFilter] = useState<string[]>(initial.state.machineFilter);
    const [sort, setSort] = useState<SortKey>(initial.state.sort);
    // ?tags=1,2&match=all: read after hydration (the server has no address bar)
    // when no view is active, then kept by the page.
    const urlSearch = useSyncExternalStore(
        noSubscription,
        () => window.location.search,
        () => '',
    );
    const urlTags = useMemo<{ tags: number[]; match: TagMatch }>(() => (urlSearch ? tagFilterFromUrl(tags) : { tags: [], match: 'any' }), [urlSearch, tags]);
    const [pickedTags, setPickedTags] = useState<number[] | null>(initial.fromView ? initial.state.tagFilter : null);
    const [pickedMatch, setPickedMatch] = useState<TagMatch | null>(initial.fromView ? initial.state.tagMatch : null);
    const tagFilter = pickedTags ?? urlTags.tags;
    const tagMatch = pickedMatch ?? urlTags.match;

    const current: ProjectView = {
        q: query.trim() || null,
        status: [...statuses],
        machines: [...machineFilter],
        sort,
        env: tab,
        tags: tagFilter.map(String),
        match: tagMatch,
    };

    const views = useSavedViews<ProjectView>({
        page: 'projects',
        workspace: workspace.slug,
        views: savedViews,
        active: activeView,
        defaults,
        current,
        apply: (filters) => {
            const state = fromView(filters, tags);
            setQuery(state.query);
            setStatuses(state.statuses);
            setMachineFilter(state.machineFilter);
            setSort(state.sort);
            setTab(state.tab);
            setPickedTags(state.tagFilter);
            setPickedMatch(state.tagMatch);
        },
    });

    useWatch(`${tagFilter.join(',')}|${tagMatch}|${views.active?.id ?? ''}`, () => tagFilterToUrl(views.active ? [] : tagFilter, tagMatch));

    const tagCounts: Record<number, number> = {};
    for (const project of projects) {
        for (const tag of project.tags) {
            tagCounts[tag.id] = (tagCounts[tag.id] ?? 0) + 1;
        }
    }

    function pickTab(env: string | null): void {
        views.leave();
        setTab(env);
    }

    const tabRows: Row[] = projects.flatMap((project) => {
        const env = tab === null ? project.environments[0] : project.environments.find((e) => e.name === tab);

        return env ? [{ project, env }] : [];
    });

    const machineOptions = [...new Set([...tabRows.flatMap((r) => (r.env.machine ? [r.env.machine.name] : [])), ...machineFilter])].sort();

    const needle = query.trim().toLowerCase();
    const shown = tabRows.filter(({ project, env }) => {
        if (
            needle &&
            ![project.name, env.domain, env.machine?.name, env.kind?.name, ...project.tags.map((tag) => tag.name)]
                .filter(Boolean)
                .some((text) => String(text).toLowerCase().includes(needle))
        ) {
            return false;
        }
        if (statuses.length && !(env.state && statuses.includes(env.state))) {
            return false;
        }

        if (
            !matchesTags(
                project.tags.map((tag) => tag.id),
                tagFilter,
                tagMatch,
            )
        ) {
            return false;
        }

        return !(machineFilter.length && !(env.machine && machineFilter.includes(env.machine.name)));
    });
    const rows: Row[] =
        sort === 'newest'
            ? shown
            : [...shown].sort((a, b) => {
                  if (sort === 'name') {
                      return a.project.name.localeCompare(b.project.name);
                  }
                  if (sort === 'status') {
                      return statusOrder.indexOf(a.env.state ?? 'pending') - statusOrder.indexOf(b.env.state ?? 'pending') || a.project.name.localeCompare(b.project.name);
                  }

                  return new Date(b.env.at ?? b.project.createdAt ?? 0).getTime() - new Date(a.env.at ?? a.project.createdAt ?? 0).getTime();
              });

    const filtering = statuses.length + machineFilter.length;

    const [pickedRaw, setPicked] = useState<Record<string, boolean>>({});
    // Projects that went away drop out of the selection (the Vue watch on props.projects).
    const picked = Object.fromEntries(Object.entries(pickedRaw).filter(([uid]) => projects.some((p) => p.uid === uid)));
    const pickedUids = pickedOnScreen(picked, rows);
    const allPicked = rows.length > 0 && rows.every((r) => picked[r.project.uid]);
    function setAllPicked(on: boolean): void {
        setPicked(on ? Object.fromEntries(rows.map((r) => [r.project.uid, true])) : {});
    }
    const somePicked = pickedUids.length > 0 && !allPicked;

    const [creating, setCreating] = useState(false);
    const [name, setName] = useState('');
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        const timer = setTimeout(() => {
            const search = new URLSearchParams(window.location.search);
            if (search.has('new') && canManage) {
                setCreating(true);
            }
            const from = search.get('import');
            if ((from === 'dokploy' || from === 'coolify') && canImport) {
                openImport(Number(search.get('machine')) || null, from);
            }
        });
        return () => clearTimeout(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    function create(): void {
        if (!name.trim()) return;
        setSaving(true);
        router.post(
            onWorkspace(projectRoutes.store(workspace.slug)).url,
            { name },
            {
                onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('Couldn’t create it.')),
                onFinish: () => setSaving(false),
            },
        );
    }

    const [removing, setRemoving] = useState(false);
    const [removingBusy, setRemovingBusy] = useState(false);

    function removePicked(): void {
        const queue = [...pickedUids];
        setRemovingBusy(true);
        const next = (): void => {
            const uid = queue.shift();
            if (!uid) {
                setRemovingBusy(false);
                setRemoving(false);
                setPicked({});

                return;
            }
            router.delete(onWorkspace(projectRoutes.destroy({ workspace: workspace.slug, project: uid })).url, {
                preserveScroll: true,
                onError: (errors) => {
                    queue.length = 0;
                    toast.error(Object.values(errors)[0] ?? trans('That didn’t work.'));
                },
                onFinish: next,
            });
        };
        next();
    }

    const [tagging, setTagging] = useState(false);
    const [taggingBusy, setTaggingBusy] = useState(false);
    const [tagsToAdd, setTagsToAdd] = useState<string[]>([]);
    const [tagsToRemove, setTagsToRemove] = useState<number[]>([]);

    const pickedProjects = projects.filter((project) => pickedUids.includes(project.uid));
    const seenTags = new Map<number, Tag>();
    for (const project of pickedProjects) {
        for (const tag of project.tags) seenTags.set(tag.id, tag);
    }
    const pickedTagList = [...seenTags.values()].sort((a, b) => a.name.localeCompare(b.name));

    function openTagging(): void {
        setTagsToAdd([]);
        setTagsToRemove([]);
        setTagging(true);
    }

    function tagName(id: number): string {
        return tags.find((tag) => tag.id === id)?.name ?? '';
    }

    function applyTags(): void {
        const add = tagsToAdd;
        const remove = tagsToRemove.filter((id) => !add.some((n) => sameTag(n, tagName(id))));
        if (!add.length && !remove.length) {
            setTagging(false);

            return;
        }
        setTaggingBusy(true);
        router.post(
            onWorkspace(tagRoutes.assign(workspace.slug)).url,
            {
                type: 'project',
                ids: pickedProjects.map((project) => project.id),
                add,
                remove,
            },
            {
                preserveScroll: true,
                preserveState: true,
                onSuccess: () => setTagging(false),
                onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('That didn’t work.')),
                onFinish: () => setTaggingBusy(false),
            },
        );
    }

    function stackText(env: EnvironmentRow): string {
        const labels = env.stack.map(stackLabel);
        const unique = [...new Set(labels)];
        if (unique.length <= 2) return unique.join(', ');

        return trans(':items +:more', {
            items: unique.slice(0, 2).join(', '),
            more: String(unique.length - 2),
        });
    }

    function stackLogos(env: EnvironmentRow): string[] {
        return env.stack.map((item) => logoName(null, item.template, item.image, `${item.label ?? ''} ${item.name}`.trim()));
    }

    function projectLogo(row: Row): string {
        const env = row.env.kind || row.env.image ? row.env : row.project.environments[0];

        return logoName(env?.kind ?? null, null, env?.image ?? null);
    }

    function either(items: string[], many: string): string {
        if (items.length > 2) return many;
        if (items.length === 2) {
            return trans(':first or :second', {
                first: items[0],
                second: items[1],
            });
        }

        return items[0] ?? '';
    }

    const pickedStatuses = statusOptions.filter((option) => statuses.includes(option.value)).map((option) => trans(option.label));
    const sortLabel = trans(sortOptions.find((option) => option.value === sort)?.label ?? 'Newest first');

    const pickedTagNames = tags.filter((tag) => tagFilter.includes(tag.id)).map((tag) => tag.name);

    const viewName = (() => {
        const parts: string[] = [];
        if (pickedStatuses.length) {
            parts.push(
                either(
                    pickedStatuses.map((label, i) => (i === 0 ? label : label.toLowerCase())),
                    trans(':count statuses', {
                        count: String(pickedStatuses.length),
                    }),
                ),
            );
        }
        if (pickedTagNames.length) {
            const names = pickedTagNames;
            parts.push(
                names.length > 2
                    ? trans('tagged with :count tags', {
                          count: String(names.length),
                      })
                    : names.length === 2 && tagMatch === 'all'
                      ? trans('tagged :first and :second', {
                            first: names[0],
                            second: names[1],
                        })
                      : trans('tagged :tags', { tags: either(names, '') }),
            );
        }
        if (machineFilter.length) {
            const machines = [...machineFilter].sort();
            parts.push(
                machines.length > 2
                    ? trans('on :count machines', {
                          count: String(machines.length),
                      })
                    : trans('on :machine', { machine: either(machines, '') }),
            );
        }
        if (tab) parts.push(trans('in :env', { env: tab }));
        const text = query.trim();
        if (text) {
            parts.push(
                trans('matching “:text”', {
                    text: text.length > 20 ? `${text.slice(0, 20)}…` : text,
                }),
            );
        }
        if (!parts.length && sort !== 'newest') {
            parts.push(trans('Sorted by :sort', { sort: sortLabel.toLowerCase() }));
        }
        const joined = parts.join(' ');

        return joined ? (joined.charAt(0).toUpperCase() + joined.slice(1)).slice(0, 60) : trans('New view');
    })();

    const searchText = query.trim();
    const viewSummary: SavedViewSummaryRow[] = [
        {
            icon: 'branch-fill',
            label: trans('Environment'),
            value: tab ?? trans('All'),
        },
        {
            icon: 'search-fill',
            label: trans('Search'),
            value: searchText ? `“${searchText}”` : trans('None'),
            empty: !searchText,
        },
        {
            icon: 'monitors-fill',
            label: trans('Status'),
            value: pickedStatuses.join(', ') || trans('Any'),
            empty: !pickedStatuses.length,
        },
        {
            icon: 'tag-fill',
            label: trans('Tags'),
            value: pickedTagNames.length
                ? pickedTagNames.length > 1 && tagMatch === 'all'
                    ? trans('All of :tags', {
                          tags: pickedTagNames.join(', '),
                      })
                    : pickedTagNames.join(', ')
                : trans('Any'),
            empty: !pickedTagNames.length,
        },
        {
            icon: 'machines-fill',
            label: trans('Machine'),
            value: [...machineFilter].sort().join(', ') || trans('Any'),
            empty: !machineFilter.length,
        },
        { icon: 'sort-fill', label: trans('Sort'), value: sortLabel },
    ];

    const countLabel = rows.length === 1 ? trans('1 project') : trans(':count projects', { count: String(rows.length) });

    return (
        <>
            <Head title={trans('Projects')} />

            <DashHeader
                crumbs={[{ label: trans('Projects') }]}
                actions={
                    canManage || canImport ? (
                        <>
                            {canImport ? <DashButton icon="download" label={trans('Import projects')} onClick={() => openImport()} /> : null}
                            {canManage ? <DashButton icon="plug" label={trans('Connect machine')} href={connectUrl} /> : null}
                            {canManage ? <DashButton variant="primary" icon={Plus} label={trans('New project')} onClick={() => setCreating(true)} /> : null}
                        </>
                    ) : undefined
                }
            />

            <div className="flex min-h-full flex-col">
                <DashTabs after={<SavedViewCreate views={views} name={viewName} summary={viewSummary} />}>
                    <DashTab label={trans('All projects')} icon="table-fill" active={!views.active && tab === null} onClick={() => pickTab(null)} />
                    {tabs.map((env) => (
                        <DashTab key={env} label={env} icon="branch-fill" active={!views.active && tab === env} onClick={() => pickTab(env)} />
                    ))}
                    {views.views.map((view) => (
                        <SavedViewTab key={view.id} view={view} views={views} />
                    ))}
                </DashTabs>

                {projects.length ? (
                    <div className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 px-5 py-3">
                        <SearchWell value={query} onValueChange={setQuery} className="w-full max-w-[300px] max-sm:max-w-none" placeholder={trans('Search by name, domain…')} />
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <ToolbarButton
                                    icon="filter-fill"
                                    active={filtering > 0}
                                    label={
                                        filtering
                                            ? trans('Filter · :count', {
                                                  count: String(filtering),
                                              })
                                            : trans('Filter')
                                    }
                                />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal min-w-52 font-ui" align="start">
                                <DropdownMenuLabel className="text-xs font-normal text-fg-muted">{trans('Status')}</DropdownMenuLabel>
                                {statusOptions.map((option) => (
                                    <DropdownMenuItem
                                        key={option.value}
                                        role="menuitemcheckbox"
                                        aria-checked={statuses.includes(option.value)}
                                        onSelect={(e) => {
                                            e.preventDefault();
                                            setStatuses(toggle(statuses, option.value));
                                        }}
                                    >
                                        <Check className={cn('size-4', statuses.includes(option.value) ? 'opacity-100' : 'opacity-0')} />
                                        {trans(option.label)}
                                    </DropdownMenuItem>
                                ))}
                                {machineOptions.length ? (
                                    <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuLabel className="text-xs font-normal text-fg-muted">{trans('Machine')}</DropdownMenuLabel>
                                        {machineOptions.map((machine) => (
                                            <DropdownMenuItem
                                                key={machine}
                                                role="menuitemcheckbox"
                                                aria-checked={machineFilter.includes(machine)}
                                                onSelect={(e) => {
                                                    e.preventDefault();
                                                    setMachineFilter(toggle(machineFilter, machine));
                                                }}
                                            >
                                                <Check className={cn('size-4', machineFilter.includes(machine) ? 'opacity-100' : 'opacity-0')} />
                                                {machine}
                                            </DropdownMenuItem>
                                        ))}
                                    </>
                                ) : null}
                                {filtering ? (
                                    <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                            onSelect={() => {
                                                setStatuses([]);
                                                setMachineFilter([]);
                                            }}
                                        >
                                            {trans('Clear filters')}
                                        </DropdownMenuItem>
                                    </>
                                ) : null}
                            </DropdownMenuContent>
                        </DropdownMenu>
                        {tags.length ? <TagFilter value={tagFilter} onValueChange={setPickedTags} match={tagMatch} onMatchChange={setPickedMatch} tags={tags} counts={tagCounts} /> : null}
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <ToolbarButton icon="sort-fill" active={sort !== 'newest'} label={trans('Sort by')} />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal min-w-44 font-ui" align="start">
                                {sortOptions.map((option) => (
                                    <DropdownMenuItem key={option.value} role="menuitemradio" aria-checked={sort === option.value} onSelect={() => setSort(option.value)}>
                                        <Check className={cn('size-4', sort === option.value ? 'opacity-100' : 'opacity-0')} />
                                        {trans(option.label)}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <span className="grow" />
                        {pickedUids.length && canManage ? (
                            <>
                                <span className="text-[12px]/4 whitespace-nowrap text-fg-muted">
                                    {pickedUids.length === 1
                                        ? trans('1 selected')
                                        : trans(':count selected', {
                                              count: String(pickedUids.length),
                                          })}
                                </span>
                                <DashButton size="sm" icon="tag-fill" label={trans('Tag')} onClick={openTagging} />
                                <DashButton size="sm" icon={Trash2} label={trans('Delete')} onClick={() => setRemoving(true)} />
                            </>
                        ) : (
                            <span className="hidden text-[12px]/4 whitespace-nowrap text-fg-muted sm:block">{countLabel}</span>
                        )}
                    </div>
                ) : null}

                {!projects.length ? (
                    <div className="flex grow flex-col items-center justify-center border-t-[0.5px] border-edge-tabs px-6 pt-10 pb-16 text-center">
                        <EmptyArt kind="project-graph" />
                        <h2 className="mt-6 text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Put an app and its services together')}</h2>
                        <p className="mt-1 max-w-md text-[13px]/5 text-pretty text-fg-tertiary">
                            {trans('Add an app you’ve deployed, then a database, a cache or storage. They can sit on different machines and still reach each other privately.')}
                        </p>
                        {canManage ? <DashButton className="mt-5" icon={Plus} label={trans('New project')} onClick={() => setCreating(true)} /> : null}
                    </div>
                ) : (
                    <div className="border-t-[0.5px] border-edge-tabs">
                        <DashTable
                            head={
                                <>
                                    <DashTh
                                        icon="projects-fill"
                                        width={224}
                                        first
                                        lead={canManage ? <DashCheckbox value={allPicked} onValueChange={setAllPicked} indeterminate={somePicked} label={trans('Select all')} /> : undefined}
                                        trail={
                                            canManage ? (
                                                <button type="button" className="flex cursor-pointer text-fg-muted transition-colors hover:text-fg-secondary" aria-label={trans('New project')} onClick={() => setCreating(true)}>
                                                    <FilledIcon name="plus-fill" />
                                                </button>
                                            ) : undefined
                                        }
                                    >
                                        {trans('Project')}
                                    </DashTh>
                                    <DashTh icon="tag-fill" width={184}>
                                        {trans('Tags')}
                                    </DashTh>
                                    <DashTh icon="layers-fill" width={216}>
                                        {trans('Stack')}
                                    </DashTh>
                                    <DashTh icon="machines-fill" width={176}>
                                        {trans('Machine')}
                                    </DashTh>
                                    <DashTh icon="globe-fill" width={168}>
                                        {trans('Domain')}
                                    </DashTh>
                                    <DashTh icon="monitors-fill" width={132}>
                                        {trans('Status')}
                                    </DashTh>
                                    <DashTh icon="user-fill" width={160}>
                                        {trans('Deployed by')}
                                    </DashTh>
                                    <DashTh icon="activity-fill" fill>
                                        {trans('Updated')}
                                    </DashTh>
                                </>
                            }
                        >
                            {rows.map((row) => (
                                <DashTr key={`${row.project.uid}-${row.env.id}`} clickable selected={!!picked[row.project.uid]} onClick={() => router.visit(projectUrl(row))}>
                                    <DashTd
                                        first
                                        lead={
                                            canManage ? (
                                                <span className="flex" onClick={(e) => e.stopPropagation()}>
                                                    <DashCheckbox
                                                        value={!!picked[row.project.uid]}
                                                        onValueChange={(on) => setPicked({ ...picked, [row.project.uid]: on })}
                                                        label={trans('Select :name', {
                                                            name: row.project.name,
                                                        })}
                                                    />
                                                </span>
                                            ) : undefined
                                        }
                                    >
                                        <span className="flex min-w-0 items-center gap-2">
                                            <BrandLogo name={projectLogo(row)} src={row.env.icon} />
                                            <a
                                                href={projectUrl(row)}
                                                className="truncate font-medium tracking-[-0.01em] text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                                onClick={(e) => e.preventDefault()}
                                            >
                                                {row.project.name}
                                            </a>
                                        </span>
                                    </DashTd>
                                    <DashTd>
                                        {row.project.tags.length ? (
                                            <span className="flex min-w-0 items-center gap-1 overflow-hidden" title={row.project.tags.map((tag) => tag.name).join(', ')}>
                                                {row.project.tags.slice(0, 2).map((tag) => (
                                                    <TagChip key={tag.id} name={tag.name} color={tag.color} size="sm" />
                                                ))}
                                                {row.project.tags.length > 2 ? <span className="shrink-0 text-[11.5px]/4 text-fg-muted tabular-nums">+{row.project.tags.length - 2}</span> : null}
                                            </span>
                                        ) : (
                                            <span className="text-fg-faint">–</span>
                                        )}
                                    </DashTd>
                                    <DashTd>
                                        {row.env.stack.length ? (
                                            <>
                                                <LogoStack names={stackLogos(row.env)} icons={row.env.stack.map((item) => item.icon)} titles={row.env.stack.map((item) => item.label || item.name)} />
                                                <span className="truncate font-medium tracking-[-0.01em]">{stackText(row.env)}</span>
                                            </>
                                        ) : (
                                            <span className="text-fg-faint">–</span>
                                        )}
                                    </DashTd>
                                    <DashTd>
                                        {row.env.machine ? (
                                            <>
                                                <BrandLogo name={row.env.machine.provider} fallback={false} />
                                                <span className="truncate font-medium tracking-[-0.01em]">{row.env.machine.name}</span>
                                                {row.env.machine.provider ? <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{row.env.machine.provider}</span> : null}
                                            </>
                                        ) : (
                                            <span className="text-fg-faint">–</span>
                                        )}
                                    </DashTd>
                                    <DashTd>{row.env.domain ? <span className="truncate">{row.env.domain}</span> : <span className="text-fg-faint">–</span>}</DashTd>
                                    <DashTd>{row.env.state ? <StatusBadge status={row.env.state} /> : <span className="text-fg-faint">–</span>}</DashTd>
                                    <DashTd>
                                        {row.env.by ? (
                                            <>
                                                <DashAvatar src={row.env.by.avatar} name={row.env.by.name} />
                                                <span className="truncate font-medium tracking-[-0.01em]">{row.env.by.name}</span>
                                            </>
                                        ) : (
                                            <span className="text-fg-faint">–</span>
                                        )}
                                    </DashTd>
                                    <DashTd>
                                        <span className="text-fg-muted" suppressHydrationWarning>
                                            {ago(row.env.at ?? row.project.createdAt)}
                                        </span>
                                    </DashTd>
                                </DashTr>
                            ))}

                            {!rows.length ? (
                                <tr>
                                    <td colSpan={8} className="px-5 py-10 text-center">
                                        <p className="text-[13px]/5 text-fg-tertiary">
                                            {tab && !tabRows.length
                                                ? trans('No project has :name yet.', {
                                                      name: tab,
                                                  })
                                                : trans('No projects match.')}
                                        </p>
                                    </td>
                                </tr>
                            ) : null}
                        </DashTable>
                    </div>
                )}

                {canImport ? (
                    <ImportDialog
                        open={importing}
                        onOpenChange={setImporting}
                        workspaceSlug={workspace.slug}
                        setup={importSetup ?? null}
                        machine={importMachine}
                        platform={importPlatform}
                    />
                ) : null}

                <Dialog open={creating} onOpenChange={setCreating}>
                    <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                        <form
                            className="flex flex-col gap-4 p-5"
                            onSubmit={(e) => {
                                e.preventDefault();
                                create();
                            }}
                        >
                            <div className="flex flex-col gap-1">
                                <DialogTitle className="text-base/6 font-semibold">{trans('New project')}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">{trans('Name it after the app, like Shop or Shop staging. You add what’s in it next.')}</DialogDescription>
                            </div>
                            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required autoFocus placeholder={trans('Shop')} aria-label={trans('Project name')} />
                            <div className="flex justify-end gap-2">
                                <DashButton label={trans('Cancel')} onClick={() => setCreating(false)} />
                                <DashButton type="submit" variant="primary" label={trans('Create project')} disabled={saving || !name.trim()} />
                            </div>
                        </form>
                    </DialogContent>
                </Dialog>

                <Dialog open={tagging} onOpenChange={setTagging}>
                    <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                        <form
                            className="flex flex-col gap-4 p-5"
                            onSubmit={(e) => {
                                e.preventDefault();
                                applyTags();
                            }}
                        >
                            <div className="flex flex-col gap-1">
                                <DialogTitle className="text-base/6 font-semibold">
                                    {pickedUids.length === 1
                                        ? trans('Tag 1 project')
                                        : trans('Tag :count projects', {
                                              count: String(pickedUids.length),
                                          })}
                                </DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">{trans('Add tags to all of them, or take tags off. Their other tags stay.')}</DialogDescription>
                            </div>
                            <div className="flex flex-col gap-1.5">
                                <span className="text-[13px]/5 font-medium text-(--ds-text-muted)">{trans('Add')}</span>
                                <TagPicker value={tagsToAdd} onValueChange={setTagsToAdd} tags={tags} />
                            </div>
                            {pickedTagList.length ? (
                                <div className="flex flex-col gap-1.5">
                                    <span className="text-[13px]/5 font-medium text-(--ds-text-muted)">{trans('On them now')}</span>
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        {pickedTagList
                                            .filter((tag) => !tagsToRemove.includes(tag.id))
                                            .map((tag) => (
                                                <TagChip key={tag.id} name={tag.name} color={tag.color} removable onRemove={() => setTagsToRemove([...tagsToRemove, tag.id])} />
                                            ))}
                                    </div>
                                    {tagsToRemove.length ? (
                                        <p className="flex flex-wrap items-center gap-1.5 text-[12.5px]/5 text-(--ds-text-muted)">
                                            {trans('Taking off:')}
                                            {tagsToRemove.map((id) => (
                                                <span key={id} className="line-through">
                                                    {tagName(id)}
                                                </span>
                                            ))}
                                            <button type="button" className="cursor-pointer underline-offset-2 hover:text-(--ds-text) hover:underline" onClick={() => setTagsToRemove([])}>
                                                {trans('Undo')}
                                            </button>
                                        </p>
                                    ) : null}
                                </div>
                            ) : null}
                            <div className="flex justify-end gap-2">
                                <DashButton label={trans('Cancel')} onClick={() => setTagging(false)} />
                                <DashButton type="submit" variant="primary" label={trans('Save tags')} loading={taggingBusy} disabled={!tagsToAdd.length && !tagsToRemove.length} />
                            </div>
                        </form>
                    </DialogContent>
                </Dialog>

                <Dialog open={removing} onOpenChange={setRemoving}>
                    <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                        <div className="flex flex-col gap-4 p-5">
                            <div className="flex flex-col gap-1">
                                <DialogTitle className="text-base/6 font-semibold">
                                    {pickedUids.length === 1
                                        ? trans('Delete 1 project?')
                                        : trans('Delete :count projects?', {
                                              count: String(pickedUids.length),
                                          })}
                                </DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                                    {trans(
                                        'Everything in them keeps running, and apps keep the settings they were given. Their private networks are taken down, so apps on other machines lose the way to reach those services.',
                                    )}
                                </DialogDescription>
                            </div>
                            <div className="flex justify-end gap-2">
                                <DashButton label={trans('Cancel')} onClick={() => setRemoving(false)} />
                                <DashButton variant="danger" label={trans('Delete')} loading={removingBusy} onClick={removePicked} />
                            </div>
                        </div>
                    </DialogContent>
                </Dialog>
            </div>
        </>
    );
}
