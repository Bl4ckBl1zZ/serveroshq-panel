/** resources/js/pages/workspace/ProjectShow.vue */
import type { Page, RequestPayload } from '@inertiajs/core';
import { AppWindow, ArrowUpFromLine, ArrowUpRight, Check, ChevronDown, Code, DatabaseBackup, Ellipsis, GitPullRequest, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Fragment, useEffect, useState, useSyncExternalStore } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTab from '@/ui/components/dash/DashTab';
import DashTabs from '@/ui/components/dash/DashTabs';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import AppVariablesDialog from '@/ui/components/machines/AppVariablesDialog';
import { ago, kindLabels, listSentence, logoName, softwareName, stackLabel } from '@/ui/components/projects/format';
import ProjectMap from '@/ui/components/projects/ProjectMap';
import ProjectRail from '@/ui/components/projects/ProjectRail';
import ProjectServices from '@/ui/components/projects/ProjectServices';
import type { Environment, MachineGroup, Member, NodeKind, ProjectLink, ProjectNode, Summary } from '@/ui/components/projects/types';
import TagPicker from '@/ui/components/tags/TagPicker';
import type { Tag } from '@/ui/components/tags/tags';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { Input } from '@/ui/components/ui/input';
import { SelectMenu } from '@/ui/components/ui/select';
import DangerButton from '@/ui/components/workspace/DangerButton';
import TickBox from '@/ui/components/workspace/TickBox';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import codeRoutes from '@/ui/routes/workspace/code';
import githubRoutes from '@/ui/routes/workspace/github';
import projectRoutes from '@/ui/routes/workspace/projects';
import tagRoutes from '@/ui/routes/workspace/tags';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

type Kind = NodeKind;
type PromotionRow = {
    app: string;
    machine: string;
    from: string | null;
    to: string | null;
    repo: boolean;
    missing: string[];
    ready: boolean;
    reason: string | null;
};
type Candidate = {
    name: string;
    kind: Kind;
    template: string | null;
    machine: { id: number; name: string };
};

type Props = {
    workspace: Workspace;
    project: {
        id: number;
        uid: string;
        name: string;
        cidr: string;
        tags: Tag[];
    };
    tags: Tag[];
    environments: Environment[];
    nodes: ProjectNode[];
    overview: Record<string, Summary>;
    links: ProjectLink[];
    members: Member[];
    candidates?: Candidate[];
    machines: { id: number; name: string; provider: string | null }[];
    resourceKinds: { kind: Exclude<Kind, 'app'>; template: string }[];
    copyable: string[];
    notes: string[];
    previews: {
        enabled: boolean;
        repo: string;
        machine: number | null;
        copyData: boolean;
        domain: string | null;
        limit: number;
        open: number;
        max: number;
        github: boolean;
    };
    repos?: string[];
    promotion?: PromotionRow[];
};

const noSubscription = () => () => {};

const refreshOptions = [
    { value: null, label: 'Never' },
    { value: 'daily', label: 'Every night' },
    { value: 'weekly', label: 'Every week' },
] as const;

/** The environment on screen: the picked one if it still exists, else ?env=, else the first. */
export function currentEnvironment<T extends { id: number }>(environments: T[], picked: number | null, asked: number): T | undefined {
    const live = picked !== null && environments.some((e) => e.id === picked) ? picked : null;

    return environments.find((e) => e.id === (live ?? asked)) ?? environments[0];
}

export default function ProjectShow(props: Props) {
    const { workspace, project, tags, environments, nodes, overview, links, members, candidates, machines, resourceKinds, copyable, notes, previews, repos, promotion } = props;
    const page = usePage<{ workspaceAccess: WorkspaceAccess | null }>();
    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;
    const base = onWorkspace(projectRoutes.show({ workspace: workspace.slug, project: project.uid })).url;
    const listUrl = onWorkspace(projectRoutes.index(workspace.slug)).url;
    const codeUrl = onWorkspace(codeRoutes.setup(workspace.slug, { query: { project: project.uid } })).url;
    const githubUrl = onWorkspace(githubRoutes.app(workspace.slug)).url;

    // ?env= is read after hydration (the server has no address bar).
    const urlSearch = useSyncExternalStore(
        noSubscription,
        () => window.location.search,
        () => '',
    );
    const asked = Number(new URLSearchParams(urlSearch).get('env'));
    const [pickedEnv, setPickedEnv] = useState<number | null>(null);
    const env = currentEnvironment(environments, pickedEnv, asked);
    const envId = env?.id ?? 0;
    const sourceEnv = env?.source ? (environments.find((e) => e.id === env?.source) ?? null) : null;
    const isFirst = env?.id === environments[0]?.id;
    const envNodes = nodes.filter((n) => n.environment === env?.id);
    const envNodeIds = new Set(envNodes.map((n) => n.id));
    const envLinks = links.filter((l) => envNodeIds.has(l.app));
    const summary: Summary | null = env ? (overview[String(env.id)] ?? null) : null;
    const production: Summary | null = environments[0] ? (overview[String(environments[0].id)] ?? null) : null;

    function showEnv(id: number): void {
        setPickedEnv(id);
        const url = new URL(window.location.href);
        if (id === environments[0]?.id) url.searchParams.delete('env');
        else url.searchParams.set('env', String(id));
        window.history.replaceState(window.history.state, '', url);
    }

    const groups: MachineGroup[] = (() => {
        const byMachine = new Map<number, MachineGroup>();
        for (const node of envNodes) {
            const group = byMachine.get(node.machine.id) ?? {
                id: node.machine.id,
                name: node.machine.name,
                provider: node.machine.provider,
                nodes: [],
                member: members.find((m) => m.machine === node.machine.id) ?? null,
            };
            group.nodes.push(node);
            byMachine.set(node.machine.id, group);
        }

        return [...byMachine.values()]
            .map((group) => ({
                ...group,
                nodes: [...group.nodes].sort((a, b) => Number(b.kind === 'app') - Number(a.kind === 'app') || a.id - b.id),
            }))
            .sort((a, b) => Math.min(...a.nodes.map((n) => n.id)) - Math.min(...b.nodes.map((n) => n.id)));
    })();

    const mainApp = summary ?? production;
    const mainLogo = logoName(mainApp?.kind ?? null, null, mainApp?.image ?? null);
    const domain = summary?.domain ?? null;

    const description: string | null = (() => {
        const s = summary;
        if (!s || s.app === null) return null;
        const main = envNodes.find((n) => n.id === s.app);
        const what = softwareName(s.kind) ?? null;
        const parts = s.stack.map((item) => (item.kind === 'storage' ? trans('storage') : stackLabel(item)));
        const unique = [...new Set(parts)];
        if (main?.kind !== 'app') {
            return unique.length
                ? trans(':what with :rest', {
                      what: what ?? main?.name ?? '',
                      rest: listSentence(unique),
                  })
                : what;
        }
        if (!unique.length) {
            return what ? trans(':what app', { what }) : null;
        }

        return what ? trans(':what app with :rest', { what, rest: listSentence(unique) }) : trans('An app with :rest', { rest: listSentence(unique) });
    })();

    const network =
        members.length === 0
            ? null
            : members.length === 1
              ? trans('Private network :cidr on 1 machine', {
                    cidr: project.cidr,
                })
              : trans('Private network :cidr across :count machines', {
                    cidr: project.cidr,
                    count: String(members.length),
                });

    const titleParts: { text: string; tone: string }[] = [];
    if (domain) titleParts.push({ text: domain, tone: 'text-fg-secondary' });
    if (description) titleParts.push({ text: description, tone: 'text-fg-tertiary' });
    if (network) titleParts.push({ text: network, tone: 'text-fg-tertiary' });

    const settling =
        members.some((m) => m.state === 'pending') || links.some((l) => l.state === 'pending') || nodes.some((n) => n.state === 'deploying' || n.data?.state === 'waiting' || n.data?.state === 'copying');

    useEffect(() => {
        if (!settling) return;
        const poll = window.setInterval(() => {
            if (document.visibilityState === 'visible') {
                router.reload({
                    only: ['nodes', 'links', 'members', 'environments', 'overview'],
                });
            }
        }, 8000);
        return () => window.clearInterval(poll);
    }, [settling]);

    const notesKey = JSON.stringify(notes);
    useEffect(() => {
        const list = JSON.parse(notesKey) as string[];
        if (list.length) toast.info(list.join(' '));
    }, [notesKey]);

    const [busy, setBusy] = useState(false);

    function send(method: 'post' | 'patch' | 'delete', url: string, data: RequestPayload = {}, done?: (page: Page) => void): void {
        setBusy(true);
        router.visit(url, {
            method,
            data,
            preserveScroll: true,
            onSuccess: (visited) => done?.(visited),
            onError: (errors) => toast.error(Object.values(errors)[0] ?? trans('That didn’t work.')),
            onFinish: () => setBusy(false),
        });
    }

    const [adding, setAdding] = useState(false);
    const [addFilter, setAddFilter] = useState<'app' | 'resource' | null>(null);
    const shownCandidates = (candidates ?? []).filter((c) => (addFilter === null ? true : addFilter === 'app' ? c.kind === 'app' : c.kind !== 'app'));

    function openAdd(filter: 'app' | 'resource' | null): void {
        setAddFilter(filter);
        setAdding(true);
        router.reload({ only: ['candidates'] });
    }

    function addExisting(candidate: Candidate): void {
        send(
            'post',
            `${base}/nodes`,
            {
                machine: candidate.machine.id,
                name: candidate.name,
                environment: envId,
            },
            () => setAdding(false),
        );
    }

    function remove(node: ProjectNode): void {
        send('delete', `${base}/nodes/${node.id}`);
    }

    const [deletingNode, setDeletingNode] = useState<ProjectNode | null>(null);
    const [deleteConfirm, setDeleteConfirm] = useState('');
    const [deleteData, setDeleteData] = useState(false);

    function openDelete(node: ProjectNode): void {
        setDeletingNode(node);
        setDeleteConfirm('');
        setDeleteData(false);
    }

    function confirmDelete(): void {
        const node = deletingNode;
        if (!node) return;
        send(
            'delete',
            `${base}/nodes/${node.id}`,
            {
                delete: true,
                delete_data: deleteData,
                confirm: deleteConfirm,
            },
            () => {
                setDeletingNode(null);
                if (node.href) {
                    toast.success(
                        trans('Deleting :name from :machine.', {
                            name: node.name,
                            machine: node.machine.name,
                        }),
                    );
                }
            },
        );
    }

    function connect(app: ProjectNode, resource: ProjectNode): void {
        send('post', `${base}/links`, { app: app.id, resource: resource.id });
    }

    function disconnect(link: ProjectLink): void {
        send('delete', `${base}/links/${link.id}`);
    }

    const [placing, setPlacing] = useState<Exclude<Kind, 'app'> | null>(null);
    const [placeOn, setPlaceOn] = useState<number | null>(null);

    function addResource(kind: Exclude<Kind, 'app'>): void {
        if (machines.length === 1) {
            send('post', `${base}/resources`, {
                kind,
                machine: machines[0].id,
                environment: envId,
            });

            return;
        }
        setPlaceOn(groups[0]?.id ?? machines[0]?.id ?? null);
        setPlacing(kind);
    }

    function confirmPlace(): void {
        if (!placing || placeOn === null) return;
        send(
            'post',
            `${base}/resources`,
            {
                kind: placing,
                machine: placeOn,
                environment: envId,
            },
            () => setPlacing(null),
        );
    }

    const [tagNames, setTagNames] = useState<string[]>(project.tags.map((tag) => tag.name));

    useWatch(project.tags, (next) => setTagNames(next.map((tag) => tag.name)));

    function saveTags(names: string[]): void {
        setTagNames(names);
        router.post(
            onWorkspace(tagRoutes.assign(workspace.slug)).url,
            { type: 'project', ids: [project.id], set: names },
            {
                preserveScroll: true,
                preserveState: true,
                onError: (errors) => {
                    setTagNames(project.tags.map((tag) => tag.name));
                    toast.error(Object.values(errors)[0] ?? trans('Couldn’t save the tags.'));
                },
            },
        );
    }

    const [renaming, setRenaming] = useState(false);
    const [newName, setNewName] = useState(project.name);
    const [deleting, setDeleting] = useState(false);

    function rename(): void {
        send('patch', base, { name: newName }, () => {
            setRenaming(false);
        });
    }

    function destroy(): void {
        send('delete', base);
    }

    const [making, setMaking] = useState(false);
    const [envName, setEnvName] = useState('');
    const environmentOptions = environments.map((e) => ({ value: e.id, label: e.name }));
    const machineOptions = machines.map((m) => ({ value: m.id, label: m.name }));
    const previewLimitOptions = Array.from({ length: previews.max }, (_, i) => ({
        value: i + 1,
        label: String(i + 1),
    }));
    const [envSource, setEnvSource] = useState<number>(0);
    const [envMachines, setEnvMachines] = useState<Record<number, number>>({});
    const [envCopyData, setEnvCopyData] = useState(true);

    function machinesOf(source: number): { id: number; name: string }[] {
        const seen = new Map<number, string>();
        for (const n of nodes) {
            if (n.environment === source) {
                seen.set(n.machine.id, n.machine.name);
            }
        }

        return [...seen].map(([id, name]) => ({ id, name }));
    }
    const sourceMachines = machinesOf(envSource);
    const sourceHasData = nodes.some((n) => n.environment === envSource && n.template !== null && copyable.includes(n.template));

    /** The Vue watch on [making, envSource]: each machine maps to itself. */
    function pickSource(source: number): void {
        setEnvSource(source);
        setEnvMachines(Object.fromEntries(machinesOf(source).map((m) => [m.id, m.id])));
    }

    function openMake(): void {
        setEnvName(environments.some((e) => e.name === 'Staging') ? '' : 'Staging');
        pickSource(environments[0]?.id ?? 0);
        setEnvCopyData(true);
        setMaking(true);
    }

    function makeEnv(): void {
        if (!envName.trim()) return;
        const name = envName.trim();
        send(
            'post',
            `${base}/environments`,
            {
                name,
                source: envSource,
                machines: envMachines,
                copy_data: envCopyData && sourceHasData,
            },
            (visited) => {
                setMaking(false);
                const made = ((visited.props.environments as Environment[] | undefined) ?? []).find((e) => e.name === name);
                if (made) showEnv(made.id);
            },
        );
    }

    function refreshData(): void {
        if (!env) return;
        send('post', `${base}/environments/${env.id}/refresh`, {}, () => toast.success(trans('Copying its data again.')));
    }

    function setRefresh(refresh: 'daily' | 'weekly' | null): void {
        if (!env) return;
        send('patch', `${base}/environments/${env.id}`, { refresh });
    }

    const [renamingEnv, setRenamingEnv] = useState(false);
    const [newEnvName, setNewEnvName] = useState('');

    function renameEnv(): void {
        if (!env) return;
        send('patch', `${base}/environments/${env.id}`, { name: newEnvName }, () => setRenamingEnv(false));
    }

    const [deletingEnv, setDeletingEnv] = useState(false);
    const [removeServices, setRemoveServices] = useState(true);

    function deleteEnv(): void {
        if (!env) return;
        send('delete', `${base}/environments/${env.id}`, { remove_services: removeServices }, (visited) => {
            setDeletingEnv(false);
            showEnv(((visited.props.environments as Environment[] | undefined) ?? environments)[0]?.id ?? 0);
        });
    }

    const [promoting, setPromoting] = useState(false);
    const [promotionFor, setPromotionFor] = useState<string | null>(null);
    const promotionRows = promotionFor === `${env?.id}>${sourceEnv?.id}` ? (promotion ?? []) : undefined;
    const promotionReady = (promotionRows ?? []).some((row) => row.ready);

    function cleanAddress(): void {
        const url = new URL(window.location.href);
        for (const key of ['from', 'to', 'app']) url.searchParams.delete(key);
        window.history.replaceState(window.history.state, '', url);
    }

    function openPromote(): void {
        if (!env || !sourceEnv) return;
        const key = `${env.id}>${sourceEnv.id}`;
        setPromotionFor(null);
        setPromoting(true);
        router.reload({
            only: ['promotion'],
            data: { from: env.id, to: sourceEnv.id },
            onSuccess: () => setPromotionFor(key),
            onFinish: cleanAddress,
        });
    }

    function promote(): void {
        if (!env || !sourceEnv) return;
        send('post', `${base}/promote`, { from: env.id, to: sourceEnv.id }, () => {
            setPromoting(false);
            toast.success(trans('Deploying the new code.'));
        });
    }

    const [editing, setEditing] = useState<ProjectNode | null>(null);

    function openSettings(node: ProjectNode): void {
        setEditing(node);
    }

    const [previewing, setPreviewing] = useState(false);
    const [previewForm, setPreviewForm] = useState({
        enabled: false,
        repo: '',
        machine: null as number | null,
        copy_data: false,
        domain: '',
        limit: 3,
    });
    const setPreview = <K extends keyof typeof previewForm>(key: K, value: (typeof previewForm)[K]) => setPreviewForm((f) => ({ ...f, [key]: value }));

    function openPreviews(enabled?: boolean): void {
        setPreviewForm({
            enabled: enabled ?? (previews.enabled || !previews.repo),
            repo: previews.repo,
            machine: previews.machine ?? machines[0]?.id ?? null,
            copy_data: previews.copyData,
            domain: previews.domain ?? '',
            limit: previews.limit,
        });
        setPreviewing(true);
        router.reload({
            only: ['repos'],
            onSuccess: (visited) => {
                const listed = visited.props.repos as string[] | undefined;
                setPreviewForm((f) => (!f.repo && listed?.length ? { ...f, repo: listed[0] } : f));
            },
        });
    }

    function savePreviews(): void {
        const f = previewForm;
        send(
            'patch',
            `${base}/previews`,
            {
                enabled: f.enabled,
                repo: f.repo.trim(),
                machine: f.machine,
                copy_data: f.copy_data,
                domain: f.domain.trim(),
                limit: f.limit,
            },
            () => {
                setPreviewing(false);
                toast.success(
                    f.enabled
                        ? trans('Pull requests on :repo get a preview now.', {
                              repo: f.repo.trim(),
                          })
                        : trans('Previews are off.'),
                );
            },
        );
    }

    function togglePreviews(on: boolean): void {
        if (on && (!previews.repo || previews.machine === null)) {
            openPreviews(true);

            return;
        }
        send(
            'patch',
            `${base}/previews`,
            {
                enabled: on,
                repo: previews.repo,
                machine: previews.machine,
                copy_data: previews.copyData,
                domain: previews.domain ?? '',
                limit: previews.limit,
            },
            () =>
                toast.success(
                    on
                        ? trans('Pull requests on :repo get a preview now.', {
                              repo: previews.repo,
                          })
                        : trans('Previews are off.'),
                ),
        );
    }

    const pullRequestUrl = env?.pullRequest && previews.repo ? `https://github.com/${previews.repo}/pull/${env.pullRequest}` : null;

    return (
        <>
            <Head title={project.name} />

            <DashHeader
                crumbs={[
                    { label: trans('Projects'), href: listUrl },
                    { label: project.name, logo: mainLogo || undefined, image: mainApp?.icon },
                ]}
                actions={
                    <>
                        {canManage ? (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <DashButton icon={Ellipsis} aria-label={trans('More')} />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-48 font-ui" align="end">
                                    <DropdownMenuItem onSelect={() => openPreviews()}>
                                        <GitPullRequest className="size-4" strokeWidth={1.75} />
                                        {trans('Pull request previews…')}
                                        {previews.enabled ? <span className="ml-auto text-xs text-status-live">{trans('On')}</span> : null}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => router.visit(codeUrl)}>
                                        <Code className="size-4" strokeWidth={1.75} />
                                        {trans('Manage with code')}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        onSelect={() => {
                                            setNewName(project.name);
                                            setRenaming(true);
                                        }}
                                    >
                                        <Pencil className="size-4" strokeWidth={1.75} />
                                        {trans('Rename project')}
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
                                        <Trash2 className="size-4" strokeWidth={1.75} />
                                        {trans('Delete project')}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        ) : null}
                        <DashButton
                            icon={ArrowUpRight}
                            label={trans('Open site')}
                            href={domain ? `https://${domain}` : undefined}
                            external={!!domain}
                            disabled={!domain}
                            title={domain ? undefined : trans('This environment has no domain yet.')}
                        />
                        {canManage ? (
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <DashButton variant="primary" icon={Plus} label={trans('Add to project')} disabled={busy} />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-60 font-ui" align="end">
                                    <DropdownMenuItem onSelect={() => openAdd('app')}>
                                        <AppWindow className="size-4" strokeWidth={1.75} />
                                        {trans('An app you’ve deployed')}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => openAdd('resource')}>
                                        <FilledIcon name="layers-fill" className="text-fg-muted" />
                                        {trans('A service you’ve deployed')}
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuLabel className="text-xs font-normal text-fg-muted">{trans('Deploy a new one and connect it')}</DropdownMenuLabel>
                                    {resourceKinds.map((option) => (
                                        <DropdownMenuItem key={option.kind} disabled={!machines.length} onSelect={() => addResource(option.kind)}>
                                            <BrandLogo name={option.template} />
                                            {trans(kindLabels[option.kind])}
                                            <span className="ml-auto text-xs text-fg-muted">{softwareName(null, option.template)}</span>
                                        </DropdownMenuItem>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        ) : null}
                    </>
                }
            />

            <div className="flex min-h-full flex-col">
                <div className="flex items-center gap-3.5 px-6 pt-5 pb-[18px]">
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-[10px] border-[0.5px] border-edge-strong bg-surface-raised shadow-tile">
                        <BrandLogo name={mainLogo} src={mainApp?.icon} size={22} />
                    </span>
                    <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                            <h1 className="truncate text-[18px]/6 font-medium tracking-[-0.015em] text-fg-primary">{project.name}</h1>
                            {summary?.state ? <StatusBadge status={summary.state} /> : null}
                            {canManage || tagNames.length ? <TagPicker value={tagNames} tags={tags} disabled={!canManage} onValueChange={saveTags} /> : null}
                        </div>
                        <p className="flex min-w-0 items-center gap-2 overflow-hidden text-[13px]/5 tracking-[-0.005em] whitespace-nowrap">
                            {titleParts.map((part, i) => (
                                <Fragment key={i}>
                                    {i > 0 ? <span className="font-medium text-fg-faint">·</span> : null}
                                    <span className={cn('truncate', part.tone)}>{part.text}</span>
                                </Fragment>
                            ))}
                            {!titleParts.length ? (
                                <span className="min-w-0 whitespace-normal text-fg-tertiary">
                                    {trans('Add an app, then what it uses. They’ll share a private network: :cidr.', { cidr: project.cidr })}
                                </span>
                            ) : null}
                        </p>
                    </div>
                </div>

                <div className="flex items-center border-b-[0.5px] border-edge-tabs">
                    <DashTabs
                        className="min-w-0 grow border-b-0!"
                        after={
                            canManage ? (
                                <button
                                    type="button"
                                    className="flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] pr-2 pl-0.5 text-[13px]/5 font-medium tracking-[-0.01em] whitespace-nowrap text-fg-faint transition-colors hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                    onClick={openMake}
                                >
                                    <FilledIcon name="plus-fill" />
                                    {trans('New environment')}
                                </button>
                            ) : undefined
                        }
                    >
                        {environments.map((e, i) => (
                            <DashTab key={e.id} label={e.name} icon={i === 0 ? 'globe-fill' : 'branch-fill'} active={e.id === env?.id} onClick={() => showEnv(e.id)} />
                        ))}
                    </DashTabs>
                    {canManage && (sourceEnv || !isFirst) ? (
                        <div className="flex shrink-0 items-center gap-2 pr-5 pl-3">
                            {sourceEnv ? (
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <DashButton size="sm" icon={DatabaseBackup} disabled={busy}>
                                            {trans('Data')}
                                            <ChevronDown className="-mr-0.5 size-3.5 opacity-60" strokeWidth={1.75} />
                                        </DashButton>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent className="ds-modal min-w-64 font-ui" align="end">
                                        <DropdownMenuLabel className="text-xs font-normal text-pretty text-fg-muted" suppressHydrationWarning>
                                            {env?.refreshedAt
                                                ? trans('Its databases were last copied from :source :when.', {
                                                      source: sourceEnv.name,
                                                      when: ago(env.refreshedAt),
                                                  })
                                                : trans('Its databases hold their own data. Copy :source’s in to test against real data.', { source: sourceEnv.name })}
                                        </DropdownMenuLabel>
                                        <DropdownMenuItem onSelect={refreshData}>
                                            <RefreshCw className="size-4" strokeWidth={1.75} />
                                            {trans('Copy data from :source now', {
                                                source: sourceEnv.name,
                                            })}
                                        </DropdownMenuItem>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuLabel className="text-xs font-normal text-fg-muted">{trans('Copy it again automatically')}</DropdownMenuLabel>
                                        {refreshOptions.map((option) => (
                                            <DropdownMenuItem key={option.label} role="menuitemradio" aria-checked={(env?.refresh ?? null) === option.value} onSelect={() => setRefresh(option.value)}>
                                                <Check className={cn('size-4', (env?.refresh ?? null) === option.value ? 'opacity-100' : 'opacity-0')} />
                                                {trans(option.label)}
                                            </DropdownMenuItem>
                                        ))}
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            ) : null}
                            {sourceEnv && pullRequestUrl ? (
                                <DashButton size="sm" icon={GitPullRequest} href={pullRequestUrl} external>
                                    {trans('Pull request #:n', { n: String(env?.pullRequest) })}
                                    {env?.head ? <span className="font-ui-mono text-[11px] text-fg-muted">{env.head}</span> : null}
                                </DashButton>
                            ) : sourceEnv ? (
                                <DashButton size="sm" icon={ArrowUpFromLine} label={trans('Promote to :name', { name: sourceEnv.name })} disabled={busy} onClick={openPromote} />
                            ) : null}
                            {!isFirst ? (
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <DashButton
                                            size="sm"
                                            icon={Ellipsis}
                                            aria-label={trans('Options for :name', {
                                                name: env?.name ?? '',
                                            })}
                                        />
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent className="ds-modal min-w-44 font-ui" align="end">
                                        <DropdownMenuItem
                                            onSelect={() => {
                                                setNewEnvName(env?.name ?? '');
                                                setRenamingEnv(true);
                                            }}
                                        >
                                            <Pencil className="size-4" strokeWidth={1.75} />
                                            {trans('Rename :name', { name: env?.name ?? '' })}
                                        </DropdownMenuItem>
                                        <DropdownMenuItem
                                            className="text-status-down focus:bg-status-down/10 focus:text-status-down"
                                            onSelect={() => {
                                                setRemoveServices(true);
                                                setDeletingEnv(true);
                                            }}
                                        >
                                            <Trash2 className="size-4" strokeWidth={1.75} />
                                            {trans('Delete :name', { name: env?.name ?? '' })}
                                        </DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            ) : null}
                        </div>
                    ) : null}
                </div>

                <div className="flex flex-col gap-4 px-5 pt-[18px] pb-6">
                    <div className="flex flex-col gap-4 xl:flex-row xl:items-start">
                        <ProjectMap
                                className="min-w-0 grow"
                                groups={groups}
                                links={envLinks}
                                canManage={canManage}
                                busy={busy}
                                canDeploy={machines.length > 0}
                                resourceKinds={resourceKinds}
                                emptyTitle={
                                    isFirst
                                        ? trans('Nothing in this project yet')
                                        : trans('Nothing in :name yet', {
                                              name: env?.name ?? '',
                                          })
                                }
                                onSettings={openSettings}
                                onConnect={connect}
                                onDisconnect={disconnect}
                                onRemove={remove}
                                onDelete={openDelete}
                                onAddApp={() => openAdd('app')}
                                onAddExisting={() => openAdd('resource')}
                                onAddResource={addResource}
                            />
                            <ProjectRail
                                className="shrink-0 xl:w-[300px]"
                                cidr={project.cidr}
                                members={members}
                                previews={previews}
                                production={environments[0]?.name ?? trans('Production')}
                                canManage={canManage}
                                busy={busy}
                                onToggle={togglePreviews}
                                onConfigure={() => openPreviews()}
                            />
                    </div>

                    {envNodes.length ? (
                        <section className="flex flex-col gap-2.5">
                            <h2 className="flex items-center gap-2 text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">
                                {trans('Services')}
                                <span className="text-fg-faint">{envNodes.length}</span>
                            </h2>
                            <ProjectServices
                                nodes={envNodes}
                                links={envLinks}
                                members={members}
                                canManage={canManage}
                                onSettings={openSettings}
                                onConnect={connect}
                                onDisconnect={disconnect}
                                onRemove={remove}
                                onDelete={openDelete}
                            />
                        </section>
                    ) : null}
                </div>
            </div>

            <Dialog open={adding} onOpenChange={setAdding}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-lg">
                    <div className="flex flex-col gap-1 px-5 pt-5 pb-3">
                        <DialogTitle className="text-base/6 font-semibold">{addFilter === 'resource' ? trans('Add a service you’ve deployed') : trans('Add an app you’ve deployed')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">{' ' + trans('It keeps running where it is. Its machine joins the project’s private network.') + ' '}</DialogDescription>
                    </div>
                    <div className="max-h-[50vh] overflow-y-auto px-2 pb-3">
                        {candidates === undefined ? (
                            <p className="px-3 py-6 text-center text-[13px] text-(--ds-text-muted)">{trans('Loading…')}</p>
                        ) : !shownCandidates.length ? (
                            <p className="px-3 py-6 text-center text-[13px] text-pretty text-(--ds-text-muted)">
                                {addFilter === 'resource'
                                    ? trans('No databases, caches or storage deployed from ServerOS are left to add. Use New in the bar to deploy one.')
                                    : trans('No deployed apps are left to add. Deploy one from Services first.')}
                            </p>
                        ) : null}
                        {shownCandidates.map((c) => (
                            <button
                                key={`${c.machine.id}/${c.name}`}
                                type="button"
                                className="flex w-full cursor-pointer items-center gap-3 rounded-[8px] px-3 py-2.5 text-left text-[13px]/5 hover:bg-(--ds-hover) disabled:opacity-50"
                                disabled={busy}
                                onClick={() => addExisting(c)}
                            >
                                <BrandLogo name={c.template ?? c.name} />
                                <span className="min-w-0 truncate font-medium">{c.name}</span>
                                <span className="text-(--ds-text-muted)">{c.template ? (softwareName(null, c.template) ?? c.template) : trans('App')}</span>
                                <span className="ml-auto shrink-0 text-xs text-(--ds-text-muted)">{c.machine.name}</span>
                            </button>
                        ))}
                    </div>
                </DialogContent>
            </Dialog>

            <Dialog
                open={placing !== null}
                onOpenChange={(open) => {
                    if (!open) setPlacing(null);
                }}
            >
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <form
                        className="flex flex-col gap-4 p-5"
                        onSubmit={(e) => {
                            e.preventDefault();
                            confirmPlace();
                        }}
                    >
                        <div className="flex flex-col gap-1">
                            <DialogTitle className="text-base/6 font-semibold">
                                {placing
                                    ? trans('New :kind', {
                                          kind: trans(kindLabels[placing]),
                                      })
                                    : ''}
                            </DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                {' ' + trans('Pick the machine it runs on. Every app in the project is connected to it once it’s up, wherever they run.') + ' '}
                            </DialogDescription>
                        </div>
                        <div className="flex flex-col gap-1">
                            {machines.map((m) => (
                                <label key={m.id} className="flex cursor-pointer items-center gap-2.5 rounded-[8px] px-3 py-2 text-[13px] hover:bg-(--ds-hover)">
                                    <input checked={placeOn === m.id} onChange={() => setPlaceOn(m.id)} type="radio" name="machine" value={m.id} className="accent-(--ds-blue)" />
                                    <BrandLogo name={m.provider} fallback={false} />
                                    {m.name}
                                </label>
                            ))}
                        </div>
                        <div className="flex justify-end gap-2">
                            <DashButton type="button" onClick={() => setPlacing(null)} label={trans('Cancel')} />
                            <DashButton variant="primary" type="submit" disabled={busy || placeOn === null} label={trans('Deploy and connect')} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={renaming} onOpenChange={setRenaming}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <form
                        className="flex flex-col gap-4 p-5"
                        onSubmit={(e) => {
                            e.preventDefault();
                            rename();
                        }}
                    >
                        <DialogTitle className="text-base/6 font-semibold">{trans('Rename project')}</DialogTitle>
                        <DialogDescription className="sr-only">{trans('Rename project')}</DialogDescription>
                        <Input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={80} required aria-label={trans('Project name')} />
                        <div className="flex justify-end gap-2">
                            <DashButton type="button" onClick={() => setRenaming(false)} label={trans('Cancel')} />
                            <DashButton variant="primary" type="submit" disabled={busy || !newName.trim()} label={trans('Save')} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={deleting} onOpenChange={setDeleting}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <div className="flex flex-col gap-4 p-5">
                        <div className="flex flex-col gap-1">
                            <DialogTitle className="text-base/6 font-semibold">{trans('Delete :name?', { name: project.name })}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                                {' ' +
                                    trans(
                                        'Everything in it keeps running, and apps keep the settings they were given. The private network is taken down, so apps on other machines lose the way to reach these services.',
                                    ) +
                                    ' '}
                            </DialogDescription>
                        </div>
                        <div className="flex justify-end gap-2">
                            <DashButton type="button" onClick={() => setDeleting(false)} label={trans('Cancel')} />
                            <DashButton variant="danger" type="button" disabled={busy} onClick={destroy} label={trans('Delete project')} />
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
            <Dialog open={making} onOpenChange={setMaking}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-lg">
                    <form
                        className="flex flex-col gap-5 p-5"
                        onSubmit={(e) => {
                            e.preventDefault();
                            makeEnv();
                        }}
                    >
                        <div className="flex flex-col gap-1">
                            <DialogTitle className="text-base/6 font-semibold">{trans('New environment')}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                                {' ' +
                                    trans(
                                        'A copy to try things in before they reach your users. Its apps run the same code with no domain, and its databases, caches and storage are new ones with passwords of their own.',
                                    ) +
                                    ' '}
                            </DialogDescription>
                        </div>

                        <div className="grid gap-3 sm:grid-cols-2">
                            <label className="flex flex-col gap-1.5 text-[13px]">
                                <span className="font-medium">{trans('Name')}</span>
                                <Input value={envName} onChange={(e) => setEnvName(e.target.value)} maxLength={40} required placeholder={trans('Staging')} />
                            </label>
                            <label className="flex flex-col gap-1.5 text-[13px]">
                                <span className="font-medium">{trans('A copy of')}</span>
                                <SelectMenu value={envSource} onValueChange={(value: number) => pickSource(value)} options={environmentOptions} className="ds-raised-button h-9 w-full text-[13px]" />
                            </label>
                        </div>

                        {sourceMachines.length ? (
                            <div className="flex flex-col gap-2">
                                <p className="text-[13px] font-medium">{trans('Where it runs')}</p>
                                <div className="flex flex-col divide-y divide-(--ds-divider) rounded-[8px] border border-(color:--ds-divider)">
                                    {sourceMachines.map((m) => (
                                        <div key={m.id} className="flex items-center gap-3 px-3 py-2 text-[13px]">
                                            <span className="min-w-0 flex-1 truncate text-(--ds-text-secondary)">
                                                {trans('What’s on :name goes on', {
                                                    name: m.name,
                                                })}
                                            </span>
                                            <SelectMenu
                                                value={envMachines[m.id]}
                                                onValueChange={(value: number) => setEnvMachines({ ...envMachines, [m.id]: value })}
                                                options={machineOptions}
                                                aria-label={trans('What’s on :name goes on', {
                                                    name: m.name,
                                                })}
                                                className="ds-raised-button h-8 max-w-[45%] text-[13px]"
                                            />
                                        </div>
                                    ))}
                                </div>
                                <p className="text-xs/4 text-(--ds-text-muted)">{trans('A cheaper machine is fine: it only runs what you test.')}</p>
                            </div>
                        ) : null}

                        {sourceHasData ? (
                            <label className="flex cursor-pointer items-start gap-2.5 rounded-[8px] border border-(color:--ds-divider) p-3 text-[13px]">
                                <input checked={envCopyData} onChange={(e) => setEnvCopyData(e.target.checked)} type="checkbox" className="mt-0.5 accent-(--ds-blue)" />
                                <span className="flex flex-col gap-0.5">
                                    <span className="font-medium">{trans('Copy the data in its databases')}</span>
                                    <span className="text-xs/4 text-(--ds-text-muted)">
                                        {trans('Taken over the project’s private network once they’re up. Copy it again any time, or every night, from the Data menu.')}
                                    </span>
                                </span>
                            </label>
                        ) : null}

                        <div className="flex justify-end gap-2">
                            <DashButton type="button" onClick={() => setMaking(false)} label={trans('Cancel')} />
                            <DashButton variant="primary" type="submit" disabled={busy || !envName.trim()} label={trans('Make the environment')} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={promoting} onOpenChange={setPromoting}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-lg">
                    <div className="flex flex-col gap-4 p-5">
                        <div className="flex flex-col gap-1">
                            <DialogTitle className="text-base/6 font-semibold">
                                {trans('Promote :from to :to', {
                                    from: env?.name ?? '',
                                    to: sourceEnv?.name ?? '',
                                })}
                            </DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                                {' ' +
                                    trans(
                                        'Each app in :to is deployed at the code its copy runs. Its own settings, domain and data stay as they are, and if a deploy fails its health check the live version keeps running.',
                                        { to: sourceEnv?.name ?? '' },
                                    ) +
                                    ' '}
                            </DialogDescription>
                        </div>
                        {promotionRows === undefined ? (
                            <div className="py-6 text-center text-[13px] text-(--ds-text-muted)">{trans('Working out what changes…')}</div>
                        ) : !promotionRows.length ? (
                            <p className="py-4 text-[13px] text-(--ds-text-muted)">
                                {trans('No app here is a copy of one in :to.', {
                                    to: sourceEnv?.name ?? '',
                                })}
                            </p>
                        ) : (
                            <ul className="flex flex-col divide-y divide-(--ds-divider) rounded-[8px] border border-(color:--ds-divider)">
                                {promotionRows.map((row) => (
                                    <li key={row.app} className="flex flex-col gap-1 px-3 py-2.5 text-[13px]">
                                        <div className="flex items-center gap-2">
                                            <AppWindow className="size-4 text-(--ds-text-secondary)" strokeWidth={1.75} />
                                            <span className="font-medium">{row.app}</span>
                                            <span className="text-xs text-(--ds-text-faint)">{row.machine}</span>
                                            {row.from && row.to ? (
                                                <span className={cn('ml-auto font-ui-mono text-xs', row.ready ? 'text-(--ds-text-secondary)' : 'text-(--ds-text-faint)')}>
                                                    {row.from} → <span className={cn(row.ready && 'text-(--ds-text)')}>{row.to}</span>
                                                </span>
                                            ) : null}
                                        </div>
                                        {row.reason ? <p className="pl-6 text-xs/4 text-(--ds-text-muted)">{trans(row.reason)}</p> : null}
                                        {row.missing.length ? (
                                            <p className="pl-6 text-xs/4 text-(--ds-amber)">
                                                {trans('Only the copy has :names. Add them to :app’s settings first if the new code needs them.', {
                                                    names: row.missing.join(', '),
                                                    app: row.app,
                                                })}
                                            </p>
                                        ) : null}
                                    </li>
                                ))}
                            </ul>
                        )}
                        <div className="flex justify-end gap-2">
                            <DashButton type="button" onClick={() => setPromoting(false)} label={trans('Cancel')} />
                            <DashButton variant="primary" type="button" disabled={busy || !promotionReady} onClick={promote} label={trans('Promote')} />
                        </div>
                    </div>
                </DialogContent>
            </Dialog>

            <Dialog open={renamingEnv} onOpenChange={setRenamingEnv}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <form
                        className="flex flex-col gap-4 p-5"
                        onSubmit={(e) => {
                            e.preventDefault();
                            renameEnv();
                        }}
                    >
                        <DialogTitle className="text-base/6 font-semibold">{trans('Rename :name', { name: env?.name ?? '' })}</DialogTitle>
                        <DialogDescription className="sr-only">{trans('Rename the environment')}</DialogDescription>
                        <Input value={newEnvName} onChange={(e) => setNewEnvName(e.target.value)} maxLength={40} required aria-label={trans('Environment name')} />
                        <div className="flex justify-end gap-2">
                            <DashButton type="button" onClick={() => setRenamingEnv(false)} label={trans('Cancel')} />
                            <DashButton variant="primary" type="submit" disabled={busy || !newEnvName.trim()} label={trans('Save')} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={deletingEnv} onOpenChange={setDeletingEnv}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <div className="flex flex-col gap-4 p-5">
                        <div className="flex flex-col gap-1">
                            <DialogTitle className="text-base/6 font-semibold">{trans('Delete :name?', { name: env?.name ?? '' })}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                                {' ' + trans('It comes out of the project. Nothing in any other environment is touched.') + ' '}
                            </DialogDescription>
                        </div>
                        <label className="flex cursor-pointer items-start gap-2.5 rounded-[8px] border border-(color:--ds-divider) p-3 text-[13px]">
                            <input checked={removeServices} onChange={(e) => setRemoveServices(e.target.checked)} type="checkbox" className="mt-0.5 accent-(--ds-red)" />
                            <span className="flex flex-col gap-0.5">
                                <span className="font-medium">{trans('Remove its apps and services too')}</span>
                                <span className="text-xs/4 text-(--ds-text-muted)">{trans('They’re stopped and removed from their machines with their data. Leave this off to keep them running.')}</span>
                            </span>
                        </label>
                        <div className="flex justify-end gap-2">
                            <DashButton type="button" onClick={() => setDeletingEnv(false)} label={trans('Cancel')} />
                            <DashButton variant="danger" type="button" disabled={busy} onClick={deleteEnv} label={trans('Delete environment')} />
                        </div>
                    </div>
                </DialogContent>
            </Dialog>

            <Dialog
                open={deletingNode !== null}
                onOpenChange={(open) => {
                    if (!open) setDeletingNode(null);
                }}
            >
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    {deletingNode ? (
                        <form
                            className="flex flex-col gap-4 p-5"
                            onSubmit={(e) => {
                                e.preventDefault();
                                confirmDelete();
                            }}
                        >
                            <div className="flex flex-col gap-1">
                                <DialogTitle className="text-base/6 font-semibold">{trans('Delete :name?', { name: deletingNode.name })}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                                    {' ' +
                                        (deletingNode.href
                                            ? trans(
                                                  'Its containers on :machine stop and are deleted, every version of it, and it comes off the project. Data in volumes is kept unless you choose otherwise.',
                                                  {
                                                      machine: deletingNode.machine.name,
                                                  },
                                              )
                                            : trans('Nothing of it is running on :machine, so this only takes it off the project.', {
                                                  machine: deletingNode.machine.name,
                                              })) +
                                        ' '}
                                </DialogDescription>
                            </div>
                            {deletingNode.href ? (
                                <>
                                    <div className="flex flex-col gap-1.5">
                                        <label htmlFor="delete-confirm" className="text-[13px]/5">
                                            {trans('Type :name to confirm', {
                                                name: deletingNode.name,
                                            })}
                                        </label>
                                        <Input id="delete-confirm" value={deleteConfirm} onChange={(e) => setDeleteConfirm(e.target.value)} autoComplete="off" className="font-ui-mono" />
                                    </div>
                                    <label className="flex items-start gap-2 text-[13px]/5">
                                        <TickBox value={deleteData} onValueChange={setDeleteData} className="mt-0.5" />
                                        {trans('Also delete its data (volumes). This can’t be undone.')}
                                    </label>
                                </>
                            ) : null}
                            <div className="flex justify-end gap-2">
                                <DashButton type="button" size="sm" onClick={() => setDeletingNode(null)} label={trans('Cancel')} />
                                <DangerButton label={trans('Delete')} processing={busy} disabled={!busy && !!deletingNode.href && deleteConfirm !== deletingNode.name} />
                            </div>
                        </form>
                    ) : null}
                </DialogContent>
            </Dialog>
            {editing ? (
                <AppVariablesDialog
                    open={editing !== null}
                    onOpenChange={(open) => {
                        if (!open) setEditing(null);
                    }}
                    machineId={editing.machine.id}
                    app={editing.name}
                />
            ) : null}
            <Dialog open={previewing} onOpenChange={setPreviewing}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-lg">
                    <form
                        className="flex flex-col gap-5 p-5"
                        onSubmit={(e) => {
                            e.preventDefault();
                            savePreviews();
                        }}
                    >
                        <div className="flex flex-col gap-1">
                            <DialogTitle className="text-base/6 font-semibold">{trans('Pull request previews')}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-pretty text-(--ds-text-muted)">
                                {' ' +
                                    trans(
                                        'Each pull request gets its own copy of :env on the machine you pick, running the pull request’s code. New commits deploy it again, and it’s removed when the pull request closes. Pull requests from forks never get one.',
                                        { env: environments[0]?.name ?? '' },
                                    ) +
                                    ' ' +
                                    trans('Nor does a project with an app that runs its repository’s own Compose file, since that file can control Docker on the machine.') +
                                    ' '}
                            </DialogDescription>
                        </div>

                        {!previews.github ? (
                            <p className="rounded-[8px] border border-(color:--ds-divider) p-3 text-[13px] text-pretty text-(--ds-text-secondary)">
                                {trans('ServerOS hears about pull requests through its GitHub App.')}{' '}
                                <a href={githubUrl} className="font-medium text-(--ds-blue) hover:underline">
                                    {trans('Connect GitHub in Settings')}
                                </a>
                            </p>
                        ) : null}

                        <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-medium">
                            <input checked={previewForm.enabled} onChange={(e) => setPreview('enabled', e.target.checked)} type="checkbox" className="accent-(--ds-blue)" />
                            {trans('Make a preview for each pull request')}
                        </label>

                        {previewForm.enabled ? (
                            <>
                                <div className="grid gap-3 sm:grid-cols-2">
                                    <label className="flex flex-col gap-1.5 text-[13px]">
                                        <span className="font-medium">{trans('Repository')}</span>
                                        <Input value={previewForm.repo} onChange={(e) => setPreview('repo', e.target.value)} list="project-repos" required placeholder="owner/name" className="font-ui-mono text-xs" />
                                        <datalist id="project-repos">
                                            {(repos ?? []).map((r) => (
                                                <option key={r} value={r} />
                                            ))}
                                        </datalist>
                                    </label>
                                    <label className="flex flex-col gap-1.5 text-[13px]">
                                        <span className="font-medium">{trans('Runs on')}</span>
                                        <SelectMenu value={previewForm.machine} onValueChange={(value: number) => setPreview('machine', value)} options={machineOptions} className="ds-raised-button h-9 w-full text-[13px]" />
                                    </label>
                                </div>

                                <label className="flex flex-col gap-1.5 text-[13px]">
                                    <span className="font-medium">
                                        {trans('Domain')} <span className="font-normal text-(--ds-text-muted)">{trans('(optional)')}</span>
                                    </span>
                                    <Input value={previewForm.domain} onChange={(e) => setPreview('domain', e.target.value)} placeholder="preview.example.com" className="font-ui-mono text-xs" />
                                    <span className="text-xs/4 text-(--ds-text-muted)">
                                        {previewForm.domain.trim()
                                            ? trans('Each preview opens at an address like :example. Point *.:domain at the machine in your DNS.', {
                                                  example: `shop-pr-12.${previewForm.domain.trim()}`,
                                                  domain: previewForm.domain.trim(),
                                              })
                                            : trans('Without one, previews have no address of their own. Add one to an app from its page.')}
                                    </span>
                                </label>

                                <div className="grid gap-3 sm:grid-cols-2">
                                    <label className="flex flex-col gap-1.5 text-[13px]">
                                        <span className="font-medium">{trans('Open at once, at most')}</span>
                                        <SelectMenu value={previewForm.limit} onValueChange={(value: number) => setPreview('limit', value)} options={previewLimitOptions} className="ds-raised-button h-9 w-full text-[13px]" />
                                    </label>
                                </div>

                                <label className="flex cursor-pointer items-start gap-2.5 rounded-[8px] border border-(color:--ds-divider) p-3 text-[13px]">
                                    <input checked={previewForm.copy_data} onChange={(e) => setPreview('copy_data', e.target.checked)} type="checkbox" className="mt-0.5 accent-(--ds-blue)" />
                                    <span className="flex flex-col gap-0.5">
                                        <span className="font-medium">
                                            {trans('Copy :env’s data into each preview', {
                                                env: environments[0]?.name ?? '',
                                            })}
                                        </span>
                                        <span className="text-xs/4 text-(--ds-text-muted)">{trans('Off by default: anyone who can push a branch would see real data in their preview.')}</span>
                                    </span>
                                </label>
                            </>
                        ) : null}

                        <div className="flex justify-end gap-2">
                            <DashButton type="button" onClick={() => setPreviewing(false)} label={trans('Cancel')} />
                            <DashButton variant="primary" type="submit" disabled={busy || (previewForm.enabled && (!previewForm.repo.trim() || previewForm.machine === null))} label={trans('Save')} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
