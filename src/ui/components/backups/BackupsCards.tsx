/** resources/js/components/backups/BackupsCards.vue */
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashTray from '@/ui/components/dash/DashTray';
import GaugeDial from '@/ui/components/dash/GaugeDial';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import CardLine from '@/ui/components/summary/CardLine';
import type { CardLineState } from '@/ui/components/summary/CardLine';
import StatGrid from '@/ui/components/summary/StatGrid';
import type { Stat } from '@/ui/components/summary/StatGrid';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { destinationKind, size, sizeParts, when } from './backups';
import type { BackupsSummary, Destination } from './backups';

type Line = {
    key: string;
    state: CardLineState;
    label: string;
    value?: string;
};

export default function BackupsCards({
    summary,
    destinations,
    canManage,
    onAddDestination,
    onOpenDestinations,
}: {
    summary: BackupsSummary;
    destinations: Destination[];
    canManage: boolean;
    onAddDestination?: () => void;
    onOpenDestinations?: () => void;
}) {
    // "last run" is in the viewer's time zone, which only the browser knows.
    const mounted = useMounted();
    const stored = sizeParts(summary.stored);

    const stats: [Stat, Stat, Stat, Stat] = [
        { label: trans('Services'), value: summary.services },
        {
            label: trans('Stored'),
            value: summary.stored ? stored.value : 0,
            unit: summary.stored ? stored.unit : undefined,
            title: trans('Everything backed up to your destinations so far'),
        },
        { label: trans('Failed'), value: summary.day.failed, title: trans('In the last 24 hours') },
        { label: trans('Restores'), value: summary.restores, title: trans('In the last 30 days') },
    ];

    const destinationRows = (() => {
        const rows = destinations.map((destination) => {
            const kind = destinationKind(destination);

            return {
                id: destination.id,
                name: destination.name,
                logo: kind.logo,
                label: kind.label,
                failed: destination.status === 'failed',
                detail: [destination.stored ? size(destination.stored) : null, destination.machines === 1 ? trans('1 machine') : trans(':count machines', { count: String(destination.machines) })]
                    .filter(Boolean)
                    .join(', '),
            };
        });

        return rows.length > 3 ? rows.slice(0, 2) : rows;
    })();

    const destinationNote =
        destinations.length === 0
            ? trans('none yet')
            : summary.stored
              ? trans(':count, :size stored', { count: String(destinations.length), size: size(summary.stored) })
              : String(destinations.length);

    const lines: Line[] = (() => {
        const day = summary.day;
        const list = day.total > 5 ? day.shown.slice(0, 4) : day.shown;
        const rows: Line[] = list.map((b) => ({
            key: String(b.id),
            state: b.state === 'queued' || b.state === 'running' ? 'running' : b.state === 'succeeded' ? 'done' : b.state === 'failed' ? 'failed' : 'skipped',
            label:
                b.state === 'queued' || b.state === 'running'
                    ? trans('Backing up :service on :machine…', { service: b.service, machine: b.machine })
                    : trans(':service on :machine', { service: b.service, machine: b.machine }),
            value: b.state === 'succeeded' ? size(b.bytes) : b.state === 'failed' ? trans('failed') : undefined,
        }));
        const rest = day.total - list.length;
        if (rest > 0) {
            const failedRest = day.failed - list.filter((b) => b.state === 'failed').length;
            rows.push({
                key: 'more',
                state: 'waiting',
                label: trans(':count more', { count: String(rest) }),
                value: failedRest > 0 ? trans(':count failed', { count: String(failedRest) }) : trans('all done'),
            });
        }

        return rows;
    })();

    const dayNote = (() => {
        const day = summary.day;
        const parts = [trans(':count done', { count: String(day.done) })];
        if (day.failed) parts.push(trans(':count failed', { count: String(day.failed) }));
        if (day.running) parts.push(trans(':count running', { count: String(day.running) }));

        return parts.join(', ');
    })();

    return (
        <div className="grid grid-cols-1 gap-3 px-5 pt-3.5 pb-1 md:grid-cols-2 xl:flex xl:items-stretch xl:[&>*]:min-h-[214px]">
            <DashTray
                icon="upload-fill"
                title={trans('Backups')}
                className="shrink-0 md:col-span-2 xl:w-[480px]"
                panelClass="px-[18px] py-3"
                meta={
                    <span className="text-fg-tertiary">
                        {summary.lastRunAt ? trans('last run :when', { when: mounted ? when(summary.lastRunAt, true) : '' }) : trans('nothing has run yet')}
                    </span>
                }
            >
                <div className="flex items-center gap-[18px]">
                    <GaugeDial
                        value={summary.machines ? (100 * summary.covered) / summary.machines : 0}
                        readout={trans(':covered of :total', { covered: String(summary.covered), total: String(summary.machines) })}
                        label={trans('Covered')}
                        tone="green"
                    />
                    <GaugeDial
                        value={summary.succeededRate ?? 0}
                        readout={summary.succeededRate === null ? '–' : `${Math.floor(summary.succeededRate)}%`}
                        label={trans('Succeeded')}
                        tone="sky"
                    />
                    <StatGrid stats={stats} className="max-sm:hidden" />
                </div>
            </DashTray>

            <DashTray icon="database-fill" title={trans('Destinations')} className="min-w-0 flex-1" panelClass="gap-2.5 px-[18px] py-3" meta={<span className="text-fg-tertiary">{destinationNote}</span>}>
                {destinations.length ? (
                    <>
                        {destinationRows.map((row) => (
                            <div key={row.id} className="flex items-start gap-3">
                                <span className="flex w-4 shrink-0 justify-center pt-px">
                                    {row.logo ? <BrandLogo name={row.logo} fallback={false} /> : <FilledIcon name="database-fill" className="text-fg-muted" />}
                                </span>
                                <span className="flex min-w-0 flex-col">
                                    <span className="truncate text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary">{row.name}</span>
                                    <span className="flex min-w-0 gap-1 text-[13px]/5 tracking-[-0.005em] whitespace-nowrap">
                                        <span className="text-fg-secondary">{row.label}</span>
                                        <span className={cn('truncate', row.failed ? 'text-status-down' : 'text-fg-faint')}>{row.failed ? trans('setup failed') : row.detail}</span>
                                    </span>
                                </span>
                            </div>
                        ))}
                        {destinations.length > 3 ? (
                            <button
                                type="button"
                                className="flex h-5 cursor-pointer items-center gap-2.5 text-left text-[13px]/5 text-fg-secondary hover:text-fg-primary"
                                onClick={() => onOpenDestinations?.()}
                            >
                                <FilledIcon name="database-fill" className="text-fg-tertiary" />
                                {trans(':count more', { count: String(destinations.length - 2) })}
                            </button>
                        ) : null}
                    </>
                ) : (
                    <>
                        <p className="text-[13px]/5 text-pretty text-fg-tertiary">{trans('Backups go somewhere off the machine: an S3 bucket, or another of your machines over SFTP.')}</p>
                        {canManage ? (
                            <button
                                type="button"
                                className="self-start text-[13px]/5 font-medium text-fg-secondary underline-offset-4 hover:text-fg-primary hover:underline"
                                onClick={() => onAddDestination?.()}
                            >
                                {trans('Add a destination')}
                            </button>
                        ) : null}
                    </>
                )}
            </DashTray>

            <DashTray
                icon="layers-fill"
                title={trans('Last 24 hours')}
                className="min-w-0 flex-1"
                panelClass="gap-2.5 px-[18px] py-3"
                meta={<span className="text-fg-tertiary">{summary.day.total ? dayNote : trans('nothing ran')}</span>}
            >
                {lines.map((line) => (
                    <CardLine key={line.key} state={line.state} label={line.label} value={line.value} />
                ))}
                {!lines.length ? (
                    <p className="text-[13px]/5 text-pretty text-fg-tertiary">{trans('Scheduled backups run a day or a week after the last one, and Back up now runs one straight away.')}</p>
                ) : null}
            </DashTray>
        </div>
    );
}
