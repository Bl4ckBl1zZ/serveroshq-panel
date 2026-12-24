/** resources/js/pages/workspaces/Index.vue */
import { Plus } from 'lucide-react';
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import SearchWell from '@/ui/components/dash/SearchWell';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import CreateWorkspaceDialog from '@/ui/components/workspace/CreateWorkspaceDialog';
import { trans } from '@/ui/lib/i18n';
import { Head, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { workspaceAddress } from '@/ui/lib/workspaceRoute';
import { workspaceInitial, workspaceTileColor } from '@/ui/lib/workspaceTile';
import type { SharedProps, Workspace } from '@/ui/types';

// Every workspace the person is in, as a table like the dashboard's other lists: open one, or make
// another. It's the account's page, not a workspace's, so it brings its own header row.

type WorkspaceRow = Workspace & {
    switchUrl: string;
    role: string | null;
    machineCount: number;
    memberCount: number;
};

/** Whether it's open for work: a workspace that needs billing sorted is locked until it is. */
function status(workspace: WorkspaceRow): { status: DashStatus; label: string } {
    if (!workspace.billing.active) return { status: 'pending', label: trans('Needs billing') };
    if (workspace.billing.onTrial) return { status: 'deploying', label: trans('Trial') };

    return { status: 'live', label: trans('Active') };
}

export function matchingWorkspaces<T extends Pick<Workspace, 'name' | 'slug' | 'url'>>(workspaces: T[], search: string): T[] {
    const term = search.trim().toLowerCase();
    if (!term) return workspaces;

    return workspaces.filter((workspace) => [workspace.name, workspace.slug, workspaceAddress(workspace.url)].some((text) => text.toLowerCase().includes(term)));
}

function open(workspace: WorkspaceRow): void {
    window.location.href = workspace.switchUrl;
}

export default function Index({ workspaces }: { workspaces: WorkspaceRow[] }) {
    const page = usePage<SharedProps>();
    const domain = new URL(page.props.dashboardUrl).host;
    const [creating, setCreating] = useState(false);
    const [search, setSearch] = useState('');

    const shown = matchingWorkspaces(workspaces, search);
    const summary = workspaces.length === 1 ? trans('1 workspace') : trans(':count workspaces', { count: String(workspaces.length) });

    return (
        <>
            <Head title={trans('Workspaces')} />

            <div className="flex min-h-full flex-col font-ui">
                <header className="flex h-12 shrink-0 items-center gap-2.5 border-b-[0.5px] border-edge bg-surface-main pr-4 pl-5 max-lg:pl-4">
                    <h1 className="text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Your workspaces')}</h1>
                    <span className="min-w-0 flex-1" />
                    {workspaces.length ? <DashButton variant="primary" icon={Plus} label={trans('New workspace')} onClick={() => setCreating(true)} /> : null}
                </header>

                {workspaces.length === 0 ? (
                    <div className="flex flex-1 flex-col items-center justify-center px-6 py-20 text-center">
                        <span
                            className="flex size-10 items-center justify-center rounded-[10px] border-[0.5px] border-edge-control bg-surface-raised text-fg-tertiary shadow-tile"
                            aria-hidden="true"
                        >
                            <FilledIcon name="layers-fill" size={20} />
                        </span>
                        <h2 className="mt-4 text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Create a workspace')}</h2>
                        <p className="mt-1 max-w-md text-[13px]/5 text-fg-tertiary">{trans('Keep machines, people and billing in one place.')}</p>
                        <DashButton className="mt-5" variant="primary" icon={Plus} label={trans('New workspace')} onClick={() => setCreating(true)} />
                    </div>
                ) : (
                    <>
                        <div className="flex min-h-14 flex-wrap items-center gap-2 px-5 py-3">
                            <SearchWell value={search} onValueChange={setSearch} placeholder={trans('Search workspaces')} width={300} className="max-sm:w-full!" />
                            <span className="min-w-0 flex-1" />
                            <span className="text-[12px]/4 text-fg-muted">{summary}</span>
                        </div>

                        <DashTable
                            className="border-t-[0.5px] border-edge-tabs"
                            head={
                                <>
                                    <DashTh icon="layers-fill" width={340} first>
                                        {trans('Workspace')}
                                    </DashTh>
                                    <DashTh icon="activity-fill" width={150}>
                                        {trans('Status')}
                                    </DashTh>
                                    <DashTh icon="key-fill" width={140}>
                                        {trans('Your role')}
                                    </DashTh>
                                    <DashTh icon="machines-fill" width={120}>
                                        {trans('Machines')}
                                    </DashTh>
                                    <DashTh icon="user-fill" fill>
                                        {trans('Members')}
                                    </DashTh>
                                </>
                            }
                        >
                            {shown.map((workspace) => (
                                <DashTr key={workspace.id} clickable onClick={() => open(workspace)}>
                                    <DashTd first>
                                        <span className="flex min-w-0 items-center gap-2.5">
                                            <span
                                                className={cn('flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-[6px] text-[11px]/4 font-semibold', workspaceTileColor(workspace.id))}
                                                aria-hidden="true"
                                            >
                                                {workspace.logoUrl ? (
                                                    // eslint-disable-next-line @next/next/no-img-element
                                                    <img src={workspace.logoUrl} alt="" className="size-full object-cover" />
                                                ) : (
                                                    workspaceInitial(workspace.name)
                                                )}
                                            </span>
                                            <a
                                                href={workspace.switchUrl}
                                                className="max-w-[160px] shrink-0 truncate font-medium tracking-[-0.01em] text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                                onClick={(event) => event.stopPropagation()}
                                            >
                                                {workspace.name}
                                            </a>
                                            <span className="min-w-0 truncate text-[12px]/4 tracking-[-0.005em] text-fg-faint">{workspaceAddress(workspace.url)}</span>
                                        </span>
                                    </DashTd>
                                    <DashTd>
                                        <StatusBadge {...status(workspace)} />
                                    </DashTd>
                                    <DashTd>
                                        <span className="truncate text-[12.5px]/4 text-fg-secondary">{workspace.role ?? '–'}</span>
                                    </DashTd>
                                    <DashTd>
                                        <span className="text-[12.5px]/4 text-fg-secondary tabular-nums">{workspace.machineCount}</span>
                                    </DashTd>
                                    <DashTd>
                                        <span className="text-[12.5px]/4 text-fg-secondary tabular-nums">{workspace.memberCount}</span>
                                    </DashTd>
                                </DashTr>
                            ))}
                        </DashTable>

                        {shown.length === 0 ? (
                            <p className="px-6 py-10 text-center text-[13px]/5 text-fg-muted">{trans('No workspaces match that.')}</p>
                        ) : (
                            <p className="px-6 py-3 text-[12px]/4 text-fg-muted">{trans('One per client, team or company.')}</p>
                        )}
                    </>
                )}

                <CreateWorkspaceDialog open={creating} onOpenChange={setCreating} domain={domain} />
            </div>
        </>
    );
}
