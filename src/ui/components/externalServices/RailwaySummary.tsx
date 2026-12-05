/**
 * What Railway says about a service imported from it, as its page's first trays: where it runs,
 * its state and size, domains and volumes (the Railway tray), and what it has cost this billing
 * period (the Cost tray). Skeletons while the deferred `railway` prop loads.
 */
import type { ReactNode } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import { railwayDomainHref, railwaySizeLabel, railwayStatusWord, railwayVolumeUse } from '@/ui/components/externalServices/railway';
import type { RailwayCost, RailwayLimitsProp, RailwayOverview } from '@/ui/components/externalServices/railway';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { money } from '@/ui/components/integrations/integrations';
import { railwaySource, railwayStatus } from '@/ui/components/integrations/railway';
import { bytesLabel } from '@/ui/components/machines/machineFormat';
import UsageMeter from '@/ui/components/machines/UsageMeter';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';

type Item = { key: string; label: string; value?: string; node?: ReactNode; mono?: boolean; title?: string };

const labelClass = 'text-[12px]/4 tracking-[-0.005em] text-fg-tertiary';

function day(iso: string): string {
    return new Date(iso).toLocaleDateString([], { day: 'numeric', month: 'short' });
}

function Skeleton({ width }: { width: string }) {
    return <span className={`h-3 animate-pulse rounded bg-surface-badge motion-reduce:animate-none ${width}`} />;
}

/** A Railway read that failed, in its own words, without hiding the rest. */
function Problem({ text }: { text: string }) {
    return (
        <p className="flex items-start gap-2 text-[12.5px]/[18px] text-fg-secondary">
            <FilledIcon name="info-fill" size={14} className="mt-0.5 shrink-0 text-[#f5a833]" />
            <span>{text}</span>
        </p>
    );
}

function CostTray({ cost, mounted }: { cost: RailwayCost | null; mounted: boolean }) {
    const amount = cost?.amount ?? null;
    const foot =
        cost === null
            ? trans('Not read yet')
            : amount === null
              ? trans('Railway can’t tell its usage apart from another imported service’s.')
              : [trans('at Railway’s list prices'), cost.period && mounted ? trans(':start to :end', { start: day(cost.period.start), end: day(cost.period.end) }) : null]
                    .filter(Boolean)
                    .join(' · ');

    return (
        <DashTray icon="tag-fill" title={trans('Cost')} className="flex-[1_1_240px] sm:max-w-[300px]" panelClass="justify-between gap-4 px-[18px] pt-3 pb-3.5">
            <div className="flex flex-col gap-1.5">
                <span className={labelClass}>{trans('This billing period')}</span>
                <span className="text-[24px]/8 tracking-[-0.02em] text-fg-primary tabular-nums">{amount === null ? '–' : money(amount, 'USD')}</span>
            </div>
            <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{foot}</p>
        </DashTray>
    );
}

/** Whether one of the domains is Railway's own (`*.up.railway.app`), which a service has at most one of. */
export function hasRailwayDomain(domains: readonly string[]): boolean {
    return domains.some((domain) => /\.up\.railway\.app$/i.test(domain));
}

export default function RailwaySummary({
    overview,
    limits,
    domainAction,
}: {
    overview: RailwayOverview | undefined;
    /** The deferred `railwayLimits`, undefined while it loads. */
    limits: RailwayLimitsProp | undefined;
    domainAction?: ReactNode;
}) {
    // Times are in the viewer's time zone, which only the browser knows.
    const mounted = useMounted();

    if (overview === undefined) {
        return (
            <div className="flex flex-wrap items-stretch gap-4" role="status" aria-label={trans('Loading…')}>
                <DashTray icon={<BrandLogo name="railway" size={15} />} title={trans('Railway')} className="flex-[1_1_560px]" panelClass="px-[18px] pt-3 pb-3.5">
                    <div className="grid grid-cols-2 gap-x-4 gap-y-4 md:grid-cols-4">
                        {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                            <span key={n} className="flex flex-col gap-2">
                                <Skeleton width="w-16" />
                                <Skeleton width="w-24" />
                            </span>
                        ))}
                    </div>
                </DashTray>
                <DashTray icon="tag-fill" title={trans('Cost')} className="flex-[1_1_240px] sm:max-w-[300px]" panelClass="gap-3 px-[18px] pt-3 pb-3.5">
                    <Skeleton width="w-24" />
                    <Skeleton width="w-20" />
                </DashTray>
            </div>
        );
    }

    const details = overview.details ?? {};
    const status = railwayStatus({ status: details.status ?? 'unknown', deployment: details.deployment ?? null });
    const deployment = details.deployment ?? null;
    const source = railwaySource({ source: details.source ?? null });
    const size = railwaySizeLabel(limits?.limits);
    const domains = details.domains ?? [];
    const volumes = details.volumes ?? [];

    const items: Item[] = [
        { key: 'status', label: trans('Status'), node: <StatusBadge status={status.status} label={status.label} /> },
        {
            key: 'deploy',
            label: trans('Latest deploy'),
            value: deployment ? [railwayStatusWord(deployment.status), mounted ? timeAgo(deployment.createdAt) : null].filter(Boolean).join(' · ') : trans('Not deployed yet'),
        },
        { key: 'project', label: trans('Project'), value: overview.project.name },
        { key: 'environment', label: trans('Environment'), value: overview.environment.name },
        { key: 'source', label: trans('Source'), value: source ?? '–', mono: source !== null },
        { key: 'region', label: trans('Region'), value: details.region ?? '–' },
        { key: 'replicas', label: trans('Replicas'), value: details.replicas === null || details.replicas === undefined ? '–' : String(details.replicas) },
        { key: 'size', label: trans('Size'), value: limits === undefined ? undefined : (size ?? '–'), node: limits === undefined ? <Skeleton width="w-24" /> : undefined, title: trans('What each replica may use') },
    ];

    const synced = overview.syncedAt === null ? trans('not synced yet') : mounted ? trans('synced :time', { time: timeAgo(overview.syncedAt) }) : null;

    return (
        <div className="flex flex-wrap items-stretch gap-4">
            <DashTray
                icon={<BrandLogo name="railway" size={15} />}
                title={trans('Railway')}
                meta={synced}
                className="flex-[1_1_560px]"
                panelClass="gap-3.5 px-[18px] pt-3 pb-3.5"
                actions={
                    overview.integration ? (
                        <Link
                            href={overview.integration.href}
                            className="flex h-[26px] min-w-0 items-center gap-1 rounded-[7px] border-[0.5px] border-edge-control bg-surface-control pr-[7px] pl-[9px] text-[12px]/4 font-medium text-fg-secondary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                            title={trans('Account')}
                        >
                            {overview.integration.failing ? <span className="size-1.5 shrink-0 rounded-full bg-status-down" aria-hidden="true" /> : null}
                            <span className="truncate">{overview.integration.label}</span>
                            <FilledIcon name="chevron-right" className="text-fg-muted" />
                        </Link>
                    ) : undefined
                }
            >
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-4">
                    {items.map((item) => (
                        <div key={item.key} className="flex min-w-0 flex-col gap-[3px]" title={item.title}>
                            <dt className={labelClass}>{item.label}</dt>
                            <dd className="flex min-h-6 min-w-0 items-center">
                                {item.node ?? (
                                    <span
                                        className={`truncate text-fg-primary ${item.mono ? 'font-ui-mono text-[12.5px]/5' : 'text-[13px]/5 font-medium tracking-[-0.01em]'}`}
                                        title={item.value}
                                    >
                                        {item.value}
                                    </span>
                                )}
                            </dd>
                        </div>
                    ))}
                </dl>

                {domains.length || domainAction ? (
                    <div className="flex min-w-0 flex-col gap-[3px]">
                        <span className={labelClass}>{trans('Domains')}</span>
                        <span className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
                            {domains.map((domain) => (
                                <a
                                    key={domain}
                                    href={railwayDomainHref(domain)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="max-w-full truncate font-ui-mono text-[12.5px]/5 text-fg-primary hover:underline hover:underline-offset-4"
                                >
                                    {domain}
                                </a>
                            ))}
                            {domainAction}
                        </span>
                    </div>
                ) : null}

                {volumes.length ? (
                    <div className="flex min-w-0 flex-col gap-1">
                        <span className={labelClass}>{trans('Volumes')}</span>
                        {volumes.map((volume) => {
                            const use = railwayVolumeUse(volume);

                            return (
                                <span key={volume.mountPath} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
                                    <span className="min-w-0 truncate font-ui-mono text-[12.5px]/5 text-fg-primary">{volume.mountPath}</span>
                                    {use.percent !== null && use.used !== null && use.size !== null ? (
                                        <UsageMeter percent={use.percent}>{trans(':used of :limit', { used: bytesLabel(use.used), limit: bytesLabel(use.size) })}</UsageMeter>
                                    ) : use.size !== null ? (
                                        <span className="text-[13px]/5 text-fg-secondary tabular-nums">{bytesLabel(use.size)}</span>
                                    ) : use.used !== null ? (
                                        <span className="text-[13px]/5 text-fg-secondary tabular-nums">{bytesLabel(use.used)}</span>
                                    ) : null}
                                </span>
                            );
                        })}
                    </div>
                ) : null}

                {overview.syncError ? <Problem text={trans('The last sync didn’t finish. :reason', { reason: overview.syncError })} /> : null}
                {limits?.error ? <Problem text={trans('Railway didn’t say its size. :reason', { reason: limits.error })} /> : null}
            </DashTray>

            <CostTray cost={overview.cost} mounted={mounted} />
        </div>
    );
}