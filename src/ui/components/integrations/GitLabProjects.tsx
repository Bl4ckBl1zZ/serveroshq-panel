/** resources/js/components/integrations/GitLabProjects.vue */
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { workspacePath } from '@/ui/lib/workspaceRoute';

export type GitLabProject = {
    path: string;
    url: string;
    apps: {
        machine: string;
        app: string;
        href: string;
        push: boolean;
        branch: string;
    }[];
    hook: {
        state: 'active' | 'none' | 'missing' | 'disabled' | 'unknown';
        lastPushAt: string | null;
    };
};

function owner(path: string): string {
    return path.includes('/') ? `${path.slice(0, path.lastIndexOf('/'))}/` : '';
}

function name(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
}

function hookNote(project: GitLabProject): string {
    switch (project.hook.state) {
        case 'active':
            return project.hook.lastPushAt ? trans('Last push :when', { when: timeAgo(project.hook.lastPushAt) }) : trans('No push yet');
        case 'missing':
            return trans('Someone deleted it at GitLab. Turn deploying each push off and on again to add it back.');
        case 'disabled':
            return trans('GitLab stopped sending pushes after failed deliveries. Turn it back on in the project’s Webhooks settings.');
        case 'unknown':
            return trans('GitLab didn’t answer.');
        default:
            return project.apps.some((app) => app.push) ? '' : trans('Turn on deploying each push on an app to add one.');
    }
}

export default function GitLabProjects({ projects }: { projects: GitLabProject[] | undefined }) {
    const apps = projects ? projects.reduce((sum, project) => sum + project.apps.length, 0) : 0;
    const meta = !projects || apps === 0 ? null : apps === 1 ? trans('1 app deployed from here') : trans(':count apps deployed from here', { count: String(apps) });

    const hookBadge: Record<Exclude<GitLabProject['hook']['state'], 'none'>, { status: DashStatus; label: string }> = {
        active: { status: 'live', label: trans('Webhook on') },
        missing: { status: 'down', label: trans('Webhook missing') },
        disabled: { status: 'down', label: trans('Turned off at GitLab') },
        unknown: { status: 'pending', label: trans('Couldn’t check') },
    };

    return (
        <DashTray icon="branch-fill" title={trans('Projects')} meta={meta} panelClass="py-0.5">
            {projects === undefined ? (
                <div className="flex flex-col" role="status" aria-label={trans('Loading projects')}>
                    {[1, 2].map((n) => (
                        <div key={n} className="flex items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                            <span className="h-3 w-36 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                            <span className="h-3 w-24 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                        </div>
                    ))}
                </div>
            ) : projects.length ? (
                <ul className="flex flex-col">
                    {projects.map((project) => {
                        const note = hookNote(project);
                        return (
                            <li key={project.path} className="flex min-w-0 items-start gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                                <div className="flex min-w-0 flex-1 flex-col gap-1">
                                    <a href={project.url} target="_blank" rel="noopener" className="flex min-w-0 items-center gap-1 text-[13px]/5 hover:underline">
                                        <span className="flex min-w-0">
                                            <span className="truncate tracking-[-0.005em] text-fg-muted">{owner(project.path)}</span>
                                            <span className="truncate font-medium tracking-[-0.01em] text-fg-primary">{name(project.path)}</span>
                                        </span>
                                        <FilledIcon name="open-fill" size={12} className="shrink-0 text-fg-muted" />
                                    </a>
                                    <div className="flex flex-wrap gap-x-3 gap-y-1">
                                        {project.apps.map((app) => (
                                            <Link
                                                key={`${app.machine}/${app.app}`}
                                                href={workspacePath(app.href)}
                                                className="flex min-w-0 items-center gap-1.5 text-[12px]/4 text-fg-tertiary hover:text-fg-primary"
                                            >
                                                <FilledIcon name="machines-fill" size={12} className="text-fg-muted" />
                                                <span className="truncate">
                                                    {app.machine} · {app.app}
                                                </span>
                                                {app.push ? (
                                                    <span className="font-ui-mono text-[11.5px]/4 text-fg-muted" title={trans('Deploys each push to this branch')}>
                                                        {app.branch}
                                                    </span>
                                                ) : null}
                                            </Link>
                                        ))}
                                    </div>
                                </div>
                                <div className="flex w-[220px] shrink-0 flex-col items-end gap-1 text-right max-sm:w-[132px]">
                                    {project.hook.state !== 'none' ? (
                                        <StatusBadge status={hookBadge[project.hook.state].status} label={hookBadge[project.hook.state].label} />
                                    ) : (
                                        <span className="text-[12px]/4 text-fg-muted">{trans('No webhook')}</span>
                                    )}
                                    {note ? (
                                        <span className="text-[12px]/4 text-fg-muted" suppressHydrationWarning>
                                            {note}
                                        </span>
                                    ) : null}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            ) : (
                <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted">{trans('No app is deployed from this account’s projects yet. Pick one of them when you deploy code.')}</p>
            )}
        </DashTray>
    );
}
