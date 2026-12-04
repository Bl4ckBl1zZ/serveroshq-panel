/** resources/js/components/home/HomeOverview.vue */
import DashTray from '@/ui/components/dash/DashTray';
import type { HomeOverview as Overview } from '@/ui/components/home/home';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import monitorsRoutes from '@/ui/routes/workspace/monitors';
import servicesRoutes from '@/ui/routes/workspace/services';
import type { Workspace } from '@/ui/types';

type Figure = {
    key: string;
    label: string;
    icon: FilledIconName;
    value: string;
    suffix?: string;
    foot: string;
    dot?: 'red' | 'blue';
    href: string;
};

type LicenseMachines = { allowed: number; connected: number; over: number };

const dots = {
    red: 'bg-status-down',
    blue: 'bg-status-deploying',
};

function percent(value: number): string {
    if (value >= 100) return '100%';

    return `${(Math.floor(value * 100) / 100).toFixed(2)}%`;
}

export default function HomeOverview({ overview, workspace, licenseMachines }: { overview: Overview; workspace: Workspace; licenseMachines?: LicenseMachines | null }) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;

    function allowance(): string {
        const count = String(overview.machines);
        if (licenseMachines) {
            return trans(':count of :limit in your license', { count, limit: String(licenseMachines.allowed) });
        }
        const limit = workspace.billing.machineLimit;
        if (limit === null) {
            return trans('All online');
        }

        return workspace.billing.selfHosted
            ? trans(':count of :limit on this install', { count, limit: String(limit) })
            : trans(':count of :limit on your plan', { count, limit: String(limit) });
    }

    function machinesFoot(): Pick<Figure, 'foot' | 'dot'> {
        const { offline, connecting } = overview;
        if (offline.length === 1) {
            return { foot: trans(':name is offline', { name: offline[0] }), dot: 'red' };
        }
        if (offline.length === 2) {
            return { foot: trans(':first and :second are offline', { first: offline[0], second: offline[1] }), dot: 'red' };
        }
        if (offline.length > 2) {
            return { foot: trans(':count are offline', { count: String(offline.length) }), dot: 'red' };
        }
        if (connecting > 0) {
            return {
                foot: connecting === 1 ? trans('1 is connecting') : trans(':count are connecting', { count: String(connecting) }),
                dot: 'blue',
            };
        }

        return { foot: allowance() };
    }

    function servicesFoot(): Pick<Figure, 'foot' | 'dot'> {
        const { services, running, serviceProblems } = overview;
        if (serviceProblems > 0) {
            return {
                foot: serviceProblems === 1 ? trans('1 has a problem') : trans(':count have problems', { count: String(serviceProblems) }),
                dot: 'red',
            };
        }
        if (services === 0) {
            return { foot: trans('No services yet') };
        }

        return { foot: running < services ? trans(':count stopped', { count: String(services - running) }) : trans('All running') };
    }

    function uptimeFoot(): Pick<Figure, 'foot' | 'dot'> {
        const { monitors, monitorsDown } = overview;
        if (monitors === 0) {
            return { foot: trans('No monitors yet') };
        }
        const count = monitors === 1 ? trans('1 monitor') : trans(':count monitors', { count: String(monitors) });

        return monitorsDown > 0
            ? { foot: trans(':monitors, :down down', { monitors: count, down: String(monitorsDown) }), dot: 'red' }
            : { foot: trans(':monitors, all up', { monitors: count }) };
    }

    const figures: Figure[] = [
        {
            key: 'machines',
            label: trans('Machines'),
            icon: 'machines-fill',
            value: String(overview.online),
            suffix: trans('of :count', { count: String(overview.machines) }),
            ...machinesFoot(),
            href: onWorkspace(machinesRoutes.index(slug)).url,
        },
        {
            key: 'services',
            label: trans('Services'),
            icon: 'layers-fill',
            value: String(overview.running),
            suffix: trans('of :count running', { count: String(overview.services) }),
            ...servicesFoot(),
            href: onWorkspace(servicesRoutes.index(slug)).url,
        },
        {
            key: 'uptime',
            label: trans('Uptime, 30 days'),
            icon: 'monitors-fill',
            value: overview.uptime === null ? '–' : percent(overview.uptime),
            ...uptimeFoot(),
            href: onWorkspace(monitorsRoutes.index(slug)).url,
        },
        {
            key: 'cpu',
            label: trans('Average CPU'),
            icon: 'activity-fill',
            value: overview.averageCpu === null ? '–' : `${overview.averageCpu}%`,
            foot:
                overview.reporting > 0
                    ? overview.reporting === 1
                        ? trans('across 1 machine')
                        : trans('across :count machines', { count: String(overview.reporting) })
                    : trans('No readings yet'),
            href: onWorkspace(machinesRoutes.index(slug)).url,
        },
    ];

    return (
        <DashTray icon="house-fill" title={trans('Overview')} meta={trans('live')}>
            <div className="@container">
                <dl className="grid grid-cols-2 @3xl:grid-cols-4">
                    {figures.map((figure) => (
                        <div
                            key={figure.key}
                            className="relative flex min-w-0 flex-col border-[#e3e3e3] px-4 py-3.5 transition-colors hover:bg-surface-hover @max-3xl:odd:border-r-[0.5px] @3xl:not-last:border-r-[0.5px] dark:border-[#2a2a2a] @max-3xl:[&:nth-child(-n+2)]:border-b-[0.5px]"
                        >
                            <dt className="flex min-w-0 items-center gap-[7px] text-[13px]/5 tracking-[-0.005em] text-fg-secondary">
                                <FilledIcon name={figure.icon} size={14} className="text-fg-muted" />
                                <Link
                                    href={figure.href}
                                    className="truncate after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-(--ds-ring)"
                                >
                                    {figure.label}
                                </Link>
                            </dt>
                            <dd className="mt-2 flex min-w-0 items-baseline gap-[5px]">
                                <span className="text-[24px]/8 tracking-[-0.02em] text-fg-primary">{figure.value}</span>
                                {figure.suffix ? <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-muted">{figure.suffix}</span> : null}
                            </dd>
                            <dd className="mt-[22px] flex min-w-0 items-center gap-[7px] text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                {figure.dot ? <span className={cn('size-1.5 shrink-0 rounded-full', dots[figure.dot])} aria-hidden="true" /> : null}
                                <span className="truncate">{figure.foot}</span>
                            </dd>
                        </div>
                    ))}
                </dl>
            </div>
        </DashTray>
    );
}
