/** resources/js/components/service/ServiceRail.vue */
import { useEffect, useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { AppLimits } from '@/ui/components/machines/AppLimitsDialog';
import type { Service, ServiceStat } from '@/ui/components/machines/serviceFormat';
import type { LinkedDatabase, ServiceStack } from '@/ui/components/service/serviceTypes';
import { cpus, dotClass, duration, megabytes, restartPolicy, size, statusOf } from '@/ui/components/service/serviceTypes';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

type Props = {
    service: Service & { managed: boolean };
    stats: ServiceStat | null;
    stack: ServiceStack;
    linked: LinkedDatabase;
    limits: AppLimits | null;
    memLimit: number | null;
    machineName: string;
    links: string[];
    canManage: boolean;
    onLimits?: () => void;
};

const row = 'flex min-w-0 items-center gap-2 text-[13px]/5 tracking-[-0.005em]';
const empty = 'text-[13px]/5 tracking-[-0.005em] text-fg-muted';
const label = 'w-[118px] shrink-0 text-fg-muted';
const item = 'group flex items-center gap-2.5 rounded-[8px] py-1.5 pr-1.5 pl-2 hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-(--ds-ring)';

export default function ServiceRail({ service, stats, stack, linked, limits, memLimit, machineName, links, canManage, onLimits }: Props) {
    // The clock is read after hydration, so the server and the first render agree.
    const [now, setNow] = useState<number | null>(null);
    useEffect(() => {
        const first = setTimeout(() => setNow(Date.now()), 0);
        const clock = setInterval(() => setNow(Date.now()), 30_000);

        return () => {
            clearTimeout(first);
            clearInterval(clock);
        };
    }, []);

    const up = stats?.startedAt && now !== null ? Math.max(0, now / 1000 - stats.startedAt) : null;

    const state = (() => {
        const text = statusOf(service.status).label;
        if (service.status === 'running' && up !== null) {
            return trans('Running for :time', { time: duration(up) });
        }

        return text;
    })();

    const restarts = (() => {
        const count = stats?.restarts;
        if (count === null || count === undefined) return '–';
        if (count === 0) {
            return up !== null ? trans('None in :time', { time: duration(up) }) : trans('None');
        }

        return count === 1 ? trans('1 restart') : trans(':count restarts', { count: String(count) });
    })();

    const managedLabel = service.managed ? (service.origin === 'created' ? trans('By ServerOS') : trans('Adopted')) : trans('Not yet');

    const details = [
        {
            key: 'image',
            label: trans('Image'),
            value: service.details?.image,
            mono: true,
        },
        {
            key: 'command',
            label: trans('Command'),
            value: service.exec,
            mono: true,
        },
        {
            key: 'directory',
            label: trans('Directory'),
            value: service.working_dir,
            mono: true,
        },
        {
            key: 'user',
            label: trans('Runs as'),
            value: service.user,
            mono: true,
        },
        {
            key: 'managed',
            label: trans('Managed'),
            value: managedLabel,
            mono: false,
        },
    ].map((detail) => ({ ...detail, value: detail.value || null }));

    const limitRows = (() => {
        if (!limits) {
            return [
                { key: 'cpu', label: trans('CPU'), value: '–' },
                {
                    key: 'memory',
                    label: trans('Memory'),
                    value: memLimit ? size(memLimit) : '–',
                },
            ];
        }
        const setting = limits.setting ?? null;

        return [
            {
                key: 'cpu',
                label: trans('CPU'),
                value: setting?.cpus ? cpus(setting.cpus) : trans('No limit set'),
            },
            {
                key: 'memory',
                label: trans('Memory'),
                value: setting?.memoryMb ? megabytes(setting.memoryMb) : trans('No limit set'),
            },
        ];
    })();

    const limitsPending = (() => {
        const setting = limits?.setting;
        if (!setting) return false;
        const applied = limits?.applied ?? null;

        return setting.cpus !== (applied?.cpus ?? null) || setting.memoryMb !== (applied?.memoryMb ?? null);
    })();

    const stackTitle = stack?.kind === 'compose' ? trans('In the :name stack', { name: stack.name }) : trans('In the :name project', { name: stack?.name ?? '' });

    const linkedInner = linked ? (
        <>
            <BrandLogo name={linked.logo ?? linked.name} size={18} />
            <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{linked.name}</span>
                <span className="flex items-center gap-1.5">
                    <span className={cn('size-1.5 shrink-0 rounded-full', dotClass(linked.status))} aria-hidden="true" />
                    <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                        {linked.sameMachine
                            ? statusOf(linked.status).label
                            : trans(':state on :machine', {
                                  state: statusOf(linked.status).label,
                                  machine: linked.machine,
                              })}
                    </span>
                </span>
            </span>
            {linked.url ? <FilledIcon name="chevron-right" size={14} className="text-fg-muted group-hover:text-fg-secondary" /> : null}
        </>
    ) : null;

    return (
        <aside className="flex w-full shrink-0 flex-col gap-[22px] border-edge-tabs p-5 max-xl:border-t-[0.5px] xl:w-[316px] xl:border-l-[0.5px]" aria-label={trans('About this service')}>
            <section className="flex flex-col gap-2">
                <h2 className="text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{trans('Status')}</h2>
                <div className={row}>
                    <span className={label}>{trans('State')}</span>
                    <span className={cn('size-1.5 shrink-0 rounded-full', dotClass(service.status))} aria-hidden="true" />
                    <span className="min-w-0 truncate text-fg-secondary">{state}</span>
                </div>
                <div className={row}>
                    <span className={label}>{trans('Restarts')}</span>
                    <span className={cn('min-w-0 truncate', (stats?.restarts ?? 0) > 0 ? 'text-status-pending' : 'text-fg-secondary')}>{restarts}</span>
                </div>
                <div className={row}>
                    <span className={label}>{trans('Restart policy')}</span>
                    {service.details?.restart_policy ? <span className="min-w-0 truncate text-fg-secondary">{restartPolicy(service.details.restart_policy)}</span> : <span className="text-fg-faint">–</span>}
                </div>
            </section>

            {stack ? (
                <section className="flex flex-col gap-2">
                    <h2 className="flex min-w-0 gap-1.5 text-[13px]/5 tracking-[-0.005em] whitespace-nowrap">
                        {stack.url ? (
                            <Link href={stack.url} className="truncate font-medium text-fg-primary hover:underline hover:underline-offset-4">
                                {stackTitle}
                            </Link>
                        ) : (
                            <span className="truncate font-medium text-fg-primary">{stackTitle}</span>
                        )}
                        <span className="shrink-0 text-fg-muted">{trans('on :machine', { machine: machineName })}</span>
                    </h2>
                    {stack.members.length ? (
                        <ul className="flex flex-col gap-2">
                            {stack.members.map((member) => (
                                <li key={member.url}>
                                    <Link href={member.url} className={item}>
                                        <BrandLogo name={member.logo ?? member.name} size={18} />
                                        <span className="flex min-w-0 flex-1 flex-col">
                                            <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{member.name}</span>
                                            <span className="flex items-center gap-1.5">
                                                <span className={cn('size-1.5 shrink-0 rounded-full', dotClass(member.status))} aria-hidden="true" />
                                                <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">{statusOf(member.status).label}</span>
                                            </span>
                                        </span>
                                        <FilledIcon name="chevron-right" size={14} className="text-fg-muted group-hover:text-fg-secondary" />
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className={empty}>{trans('Nothing else runs in it.')}</p>
                    )}
                </section>
            ) : (
                <section className="flex flex-col gap-2">
                    <h2 className="text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{trans('Stack')}</h2>
                    <p className={empty}>{trans('Not part of a Compose stack or a project.')}</p>
                </section>
            )}

            <section className="flex flex-col gap-2">
                <h2 className="text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{trans('Its database')}</h2>
                {!linked ? (
                    <p className={empty}>{trans('No database is linked to it.')}</p>
                ) : linked.url ? (
                    <Link href={linked.url} className={item}>
                        {linkedInner}
                    </Link>
                ) : (
                    <div className={item}>{linkedInner}</div>
                )}
            </section>

            <section className="flex flex-col gap-2">
                <h2 className="text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{trans('Details')}</h2>
                {details.map((detail) => (
                    <div key={detail.key} className={row}>
                        <span className={label}>{detail.label}</span>
                        {detail.value ? (
                            <span className={cn('min-w-0 flex-1 truncate text-fg-secondary', detail.mono && 'font-ui-mono text-[12px]/5')} title={detail.value}>
                                {detail.value}
                            </span>
                        ) : (
                            <span className="text-fg-faint">–</span>
                        )}
                    </div>
                ))}
                {links.map((link) => (
                    <div key={link} className={row}>
                        <span className={label}>{trans('On the machine')}</span>
                        <a href={link} target="_blank" rel="noopener" className="min-w-0 truncate font-ui-mono text-[12px]/5 text-fg-secondary hover:text-fg-primary hover:underline">
                            {link.replace('http://', '')}
                        </a>
                    </div>
                ))}
            </section>

            <section className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                    <h2 className="flex-1 text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{trans('Limits')}</h2>
                    {canManage && limits && limits.unavailable === null ? (
                        <button type="button" className="cursor-pointer text-[12px]/4 font-medium text-fg-muted hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-(--ds-ring)" onClick={() => onLimits?.()}>
                            {trans('Edit')}
                        </button>
                    ) : null}
                </div>
                {limitRows.map((limit) => (
                    <div key={limit.key} className={row}>
                        <span className={label}>{limit.label}</span>
                        <span className={cn('min-w-0 truncate', limit.value === '–' ? 'text-fg-faint' : 'text-fg-secondary')}>{limit.value}</span>
                    </div>
                ))}
                {limits && (limits.unavailable || limitsPending) ? <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{limits?.unavailable ?? trans('Not applied yet: it runs without them until it deploys again.')}</p> : null}
            </section>
        </aside>
    );
}
