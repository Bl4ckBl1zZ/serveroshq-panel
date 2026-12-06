/** One external service in the Services table: in the External section, or inside a group. */
import type { MouseEvent } from 'react';
import DashTd from '@/ui/components/dash/DashTd';
import DashTr from '@/ui/components/dash/DashTr';
import ExternalLogo from '@/ui/components/externalServices/ExternalLogo';
import { externalRowStatus, externalRowSubtitle, railwayCpu, railwayMemory } from '@/ui/components/externalServices/externalServices';
import type { ExternalServiceRow } from '@/ui/components/externalServices/externalServices';
import { bytesLabel } from '@/ui/components/machines/machineFormat';
import UsageMeter from '@/ui/components/machines/UsageMeter';
import { TREE_STEP, TreeGuides } from '@/ui/components/services/TreeGuide';
import type { Guide } from '@/ui/components/services/TreeGuide';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

const NO_GUIDES: Guide[] = [];

function Empty() {
    return <span className="text-fg-faint">–</span>;
}

export default function ExternalServiceListRow({
    service,
    guides = NO_GUIDES,
    nested = false,
    onOpen,
}: {
    service: ExternalServiceRow;
    /** The tree lines of the group it sits in. */
    guides?: Guide[];
    /** Set in the External section, to sit in under its header. */
    nested?: boolean;
    onOpen: (event: MouseEvent) => void;
}) {
    const status = externalRowStatus(service);
    const cpu = service.railway ? railwayCpu(service.railway) : null;
    const memory = service.railway ? railwayMemory(service.railway) : null;
    const costed = !!service.railway && service.railway.cost !== null;

    return (
        <DashTr clickable onClick={onOpen}>
            <DashTd first height={51.5} className="relative">
                <TreeGuides guides={guides} />
                <span
                    className={cn('flex min-w-0 items-center gap-2', nested && !guides.length && 'pl-[22px]')}
                    style={guides.length ? { paddingLeft: TREE_STEP * guides.length } : undefined}
                >
                    <ExternalLogo logo={service.logo} iconUrl={service.iconUrl} kind={service.kind} size={20} />
                    <span className="flex min-w-0 flex-col">
                        <Link
                            href={service.href}
                            className="truncate tracking-[-0.005em] text-fg-primary focus-visible:underline focus-visible:outline-none"
                            onClick={(event) => event.stopPropagation()}
                        >
                            {service.name}
                        </Link>
                        <span
                            className="truncate font-ui-mono text-[11px]/3.5 text-fg-faint"
                            title={costed ? trans('Usage this billing period, at Railway’s list prices.') : undefined}
                        >
                            {externalRowSubtitle(service)}
                        </span>
                    </span>
                </span>
            </DashTd>
            <DashTd height={51.5}>
                <span className={cn('size-1.5 shrink-0 rounded-full', status.dot)} />
                <span className={cn('tracking-[-0.005em]', status.tone)}>{status.label}</span>
            </DashTd>
            <DashTd height={51.5}>
                <span className="truncate tracking-[-0.005em] text-fg-muted">{trans('External')}</span>
            </DashTd>
            <DashTd height={51.5}>
                {cpu === null ? (
                    <Empty />
                ) : cpu.percent === null ? (
                    <span className="text-fg-primary tabular-nums" title={cpu.title}>
                        {cpu.label}
                    </span>
                ) : (
                    <span title={cpu.title}>
                        <UsageMeter percent={cpu.percent} className="gap-2!">
                            <span className="text-fg-primary">{cpu.label}</span>
                        </UsageMeter>
                    </span>
                )}
            </DashTd>
            <DashTd height={51.5}>
                {memory === null ? (
                    <Empty />
                ) : (
                    <span title={memory.title}>
                        <UsageMeter percent={memory.percent} className="gap-2!">
                            <span className="text-fg-primary">{bytesLabel(memory.used)}</span>
                        </UsageMeter>
                    </span>
                )}
            </DashTd>
            <DashTd height={51.5}>
                <Empty />
            </DashTd>
            <DashTd height={51.5} className="border-r-0!" />
        </DashTr>
    );
}
