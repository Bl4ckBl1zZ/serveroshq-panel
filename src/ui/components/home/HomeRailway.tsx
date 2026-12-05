/** The home page's Railway card: the services imported from Railway, what they have cost this billing period, and the accounts they come from. */
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import { externalStatus, vcpus } from '@/ui/components/externalServices/externalServices';
import { issueHref, railwaySpent, railwayStates } from '@/ui/components/home/home';
import type { HomeRailway as Railway } from '@/ui/components/home/home';
import { money } from '@/ui/components/integrations/integrations';
import { bytesLabel } from '@/ui/components/machines/machineFormat';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';

type Figure = {
    key: string;
    label: string;
    value: string;
    suffix?: string;
    foot: string;
    dot?: 'red' | 'blue' | null;
};

const dots = {
    red: 'bg-status-down',
    blue: 'bg-status-deploying',
};

export default function HomeRailway({ railway, className }: { railway: Railway; className?: string }) {
    const page = usePage<{ workspace: { url: string } }>();
    // Dates and times are in the viewer's time zone, which only the browser knows.
    const mounted = useMounted();
    const href = (url: string): string => issueHref(url, page.props.workspace.url);
    const { cost } = railway;
    const spent = railwaySpent(cost);
    const states = railwayStates(railway);
    const failing = railway.accounts.filter((account) => account.failing);

    const figures: Figure[] = [
        {
            key: 'services',
            label: trans('Services'),
            value: String(railway.up),
            suffix: trans('of :count running', { count: String(railway.services) }),
            foot: states.text,
            dot: states.dot,
        },
        {
            key: 'spent',
            label: trans('Spent so far'),
            value: spent === null ? '–' : money(spent.amount, cost.currency),
            foot: spent === null ? trans('Not read yet') : spent.listPrices ? trans('at list prices') : trans('on your Railway bill'),
        },
    ];
    if (cost.estimate !== null) {
        figures.push({
            key: 'estimate',
            label: trans('Estimate for this period'),
            value: money(cost.estimate, cost.currency),
            foot:
                cost.period !== null && mounted
                    ? trans('by :date', { date: new Date(cost.period.end).toLocaleDateString([], { day: 'numeric', month: 'short' }) })
                    : trans('by the end of the billing period'),
        });
    }

    const meta = railway.syncedAt === null ? trans('not synced yet') : mounted ? trans('synced :time', { time: timeAgo(railway.syncedAt) }) : null;

    const summary =
        failing.length === 1
            ? trans(':name can’t sync. Check its token.', { name: failing[0].label })
            : failing.length > 1
              ? trans(':count accounts can’t sync. Check their tokens.', { count: String(failing.length) })
              : trans('Status and usage update every five minutes, costs every hour.');

    return (
        <DashTray icon={<BrandLogo name="railway" size={15} />} title={trans('Railway')} meta={meta} className={className}>
            <div className="@container">
                <div className="grid @4xl:grid-cols-2">
                    <dl
                        className={cn(
                            'grid border-[#e3e3e3] @max-4xl:border-b-[0.5px] @4xl:border-r-[0.5px] dark:border-[#2a2a2a]',
                            figures.length === 3 ? '@md:grid-cols-3' : '@md:grid-cols-2',
                        )}
                    >
                        {figures.map((figure) => (
                            <div
                                key={figure.key}
                                className="flex min-w-0 flex-col border-[#e3e3e3] px-4 py-3.5 @max-md:not-last:border-b-[0.5px] @md:not-last:border-r-[0.5px] dark:border-[#2a2a2a]"
                            >
                                <dt className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-secondary">{figure.label}</dt>
                                <dd className="mt-2 flex min-w-0 items-baseline gap-[5px]">
                                    <span className="text-[24px]/8 tracking-[-0.02em] text-fg-primary tabular-nums">{figure.value}</span>
                                    {figure.suffix ? <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-muted">{figure.suffix}</span> : null}
                                </dd>
                                <dd className="mt-[22px] flex min-w-0 items-center gap-[7px] text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                    {figure.dot ? <span className={cn('size-1.5 shrink-0 rounded-full', dots[figure.dot])} aria-hidden="true" /> : null}
                                    <span className="truncate">{figure.foot}</span>
                                </dd>
                            </div>
                        ))}
                    </dl>

                    {railway.top.length ? (
                        <table className="w-full table-fixed self-start text-[13px]/5 tracking-[-0.005em]">
                            <thead>
                                <tr className="text-[12px]/4 text-fg-muted">
                                    <th className="py-2.5 pl-4 text-left font-normal">{trans('Top services')}</th>
                                    <th className="w-20 py-2.5 text-right font-normal">{trans('CPU')}</th>
                                    <th className="w-20 py-2.5 text-right font-normal">{trans('Memory')}</th>
                                    <th className="w-24 py-2.5 pr-4 text-right font-normal">{trans('Cost')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {railway.top.map((service) => {
                                    const status = externalStatus(service.status, true);

                                    return (
                                        <tr key={service.href}>
                                            <td className="py-1.5 pl-4">
                                                <span className="flex min-w-0 items-center gap-2.5">
                                                    <span className={cn('size-1.5 shrink-0 rounded-full', status.dot)} role="img" aria-label={status.label} title={status.label} />
                                                    <Link
                                                        href={href(service.href)}
                                                        className="truncate text-fg-primary hover:underline hover:underline-offset-4 focus-visible:underline focus-visible:outline-none"
                                                    >
                                                        {service.name}
                                                    </Link>
                                                </span>
                                            </td>
                                            <td className="py-1.5 text-right whitespace-nowrap text-fg-muted tabular-nums">
                                                {service.cpu === null ? '–' : trans(':count vCPU', { count: vcpus(service.cpu) })}
                                            </td>
                                            <td className="py-1.5 text-right whitespace-nowrap text-fg-muted tabular-nums">
                                                {service.memoryBytes === null ? '–' : bytesLabel(service.memoryBytes)}
                                            </td>
                                            <td className="py-1.5 pr-4 text-right whitespace-nowrap text-fg-secondary tabular-nums">
                                                {service.cost === null ? '–' : money(service.cost, cost.currency)}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    ) : (
                        <p className="flex items-center justify-center px-4 py-8 text-[13px]/5 text-fg-muted">{trans('No usage read yet.')}</p>
                    )}
                </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 border-t-[0.5px] border-[#e3e3e3] py-3 pr-3 pl-4 dark:border-[#2a2a2a]">
                <p className="flex min-w-0 grow items-center gap-[7px] text-[13px]/5 tracking-[-0.005em] text-fg-secondary">
                    {failing.length ? <span className="size-1.5 shrink-0 rounded-full bg-status-down" aria-hidden="true" /> : null}
                    <span className="min-w-0">{summary}</span>
                </p>
                <div className="flex flex-wrap gap-1.5">
                    {railway.accounts.map((account) => (
                        <DashButton key={account.id} size="sm" href={href(account.href)} title={account.failing ? trans('Failing') : undefined}>
                            {account.failing ? <span className="size-1.5 shrink-0 rounded-full bg-status-down" aria-hidden="true" /> : null}
                            {account.label}
                        </DashButton>
                    ))}
                </div>
            </div>
        </DashTray>
    );
}
