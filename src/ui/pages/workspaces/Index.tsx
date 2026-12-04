/** resources/js/pages/workspaces/Index.vue */
import { Plus } from 'lucide-react';
import { useState } from 'react';
import AppButton from '@/ui/components/workspace/AppButton';
import CreateWorkspaceDialog from '@/ui/components/workspace/CreateWorkspaceDialog';
import PlanBadge from '@/ui/components/workspace/PlanBadge';
import { trans } from '@/ui/lib/i18n';
import { Head, usePage } from '@/ui/lib/inertia';
import { SolarSquarePlus as SquarePlus } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { workspaceAddress } from '@/ui/lib/workspaceRoute';
import { workspaceInitial, workspaceTileColor } from '@/ui/lib/workspaceTile';
import type { SharedProps, Workspace } from '@/ui/types';

type WorkspaceCard = Workspace & {
    switchUrl: string;
    role: string | null;
    machineCount: number;
    memberCount: number;
};

function plural(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? '' : 's'}`;
}

export default function Index({ workspaces }: { workspaces: WorkspaceCard[] }) {
    const page = usePage<SharedProps>();
    const domain = new URL(page.props.dashboardUrl).host;
    const [creating, setCreating] = useState(false);

    return (
        <>
            <Head title={trans('Workspaces')} />

            <div className="flex min-h-full flex-col pb-10 font-ui text-(--ds-text)">
                <header className="flex items-center gap-2.5 px-4 pt-4.5 pb-4 sm:px-6">
                    <h1 className="text-lg/6 font-semibold">{trans('Your workspaces')}</h1>
                    {workspaces.length ? (
                        <span className="rounded-md bg-(--ds-hover) px-1.75 py-px text-xs/4.5 font-medium text-(--ds-text-secondary)">{workspaces.length}</span>
                    ) : null}
                </header>

                <div className="px-4 sm:px-6">
                    {workspaces.length === 0 ? (
                        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-(--ds-border-strong) px-6 py-16 text-center">
                            <span className="flex size-10 items-center justify-center rounded-[10px] border border-(--ds-border-strong) bg-(--ds-frame)" aria-hidden="true">
                                <SquarePlus className="size-4.5 text-(--ds-text-secondary)" strokeWidth={1.6} />
                            </span>
                            <div className="flex flex-col items-center gap-1">
                                <h2 className="text-[15px]/5 font-semibold">{' ' + trans('Create a workspace') + ' '}</h2>
                                <p className="max-w-160 text-[13px]/5 text-balance text-(--ds-text-muted)">{' ' + trans('Keep machines, people and billing in one place.') + ' '}</p>
                            </div>
                            <AppButton variant="primary" size="sm" onClick={() => setCreating(true)}>
                                <Plus className="size-3.5" strokeWidth={2} />
                                {trans('New workspace') + ' '}
                            </AppButton>
                        </div>
                    ) : (
                        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            {workspaces.map((workspace) => (
                                <li key={workspace.id}>
                                    <a
                                        href={workspace.switchUrl}
                                        className="flex h-full min-h-36 flex-col justify-between gap-6 rounded-[10px] border border-(--ds-border) bg-(--ds-frame) p-4 transition-colors hover:border-(--ds-border-hover) hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                                    >
                                        <span className="flex min-w-0 items-start gap-3">
                                            <span
                                                className={cn('flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg text-sm/5 font-semibold', workspaceTileColor(workspace.id))}
                                                aria-hidden="true"
                                            >
                                                {workspace.logoUrl ? (
                                                    // eslint-disable-next-line @next/next/no-img-element
                                                    <img src={workspace.logoUrl} alt="" className="size-full object-cover" />
                                                ) : (
                                                    workspaceInitial(workspace.name)
                                                )}
                                            </span>
                                            <span className="flex min-w-0 grow flex-col">
                                                <span className="truncate text-[15px]/5 font-medium">{workspace.name}</span>
                                                <span className="truncate text-[13px]/5 text-(--ds-text-muted)">{workspaceAddress(workspace.url)}</span>
                                            </span>
                                            <PlanBadge billing={workspace.billing} className="mt-1" />
                                        </span>

                                        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs/4 text-(--ds-text-secondary)">
                                            {workspace.role ? (
                                                <>
                                                    <span>{workspace.role}</span>
                                                    <span className="text-(--ds-text-muted)" aria-hidden="true">
                                                        ·
                                                    </span>
                                                </>
                                            ) : null}
                                            <span>{plural(workspace.machineCount, 'machine')}</span>
                                            <span className="text-(--ds-text-muted)" aria-hidden="true">
                                                ·
                                            </span>
                                            <span>{plural(workspace.memberCount, 'member')}</span>
                                        </span>
                                    </a>
                                </li>
                            ))}

                            <li>
                                <div className="flex h-full min-h-36 flex-col items-center justify-center gap-3 rounded-[10px] border border-dashed border-(--ds-border-strong) p-4 text-center">
                                    <div className="flex flex-col items-center gap-1">
                                        <h2 className="text-[15px]/5 font-semibold">{' ' + trans('Create a workspace') + ' '}</h2>
                                        <p className="text-[13px]/5 text-(--ds-text-muted)">{' ' + trans('One per client, team or company.') + ' '}</p>
                                    </div>
                                    <AppButton size="sm" onClick={() => setCreating(true)}>
                                        <Plus className="size-3.5" strokeWidth={2} />
                                        {trans('New workspace') + ' '}
                                    </AppButton>
                                </div>
                            </li>
                        </ul>
                    )}
                </div>

                <CreateWorkspaceDialog open={creating} onOpenChange={setCreating} domain={domain} />
            </div>
        </>
    );
}
