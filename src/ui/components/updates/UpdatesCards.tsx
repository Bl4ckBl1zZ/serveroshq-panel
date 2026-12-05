/** resources/js/components/updates/UpdatesCards.vue */
import DashTray from '@/ui/components/dash/DashTray';
import GaugeDial from '@/ui/components/dash/GaugeDial';
import CardLine from '@/ui/components/summary/CardLine';
import type { CardLineState } from '@/ui/components/summary/CardLine';
import SeverityRing from '@/ui/components/summary/SeverityRing';
import StatGrid from '@/ui/components/summary/StatGrid';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { severityColour, severityLabel, shortAgo } from './updates';
import type { RolloutDetail, SecuritySummary, UpdatesSummary } from './updates';

type Line = {
    key: string;
    state: CardLineState;
    label: string;
    value?: string;
};

const share = (part: number, whole: number) => (whole > 0 ? Math.min(100, (100 * part) / whole) : 0);

export default function UpdatesCards({
    summary,
    security,
    rollout,
    checking,
    onOpenRollout,
}: {
    summary: UpdatesSummary;
    security: SecuritySummary;
    rollout: RolloutDetail | null;
    checking: number;
    onOpenRollout?: (id: number) => void;
}) {
    // Notes that read the clock or the time zone wait for the browser.
    const mounted = useMounted();

    const checkedNote =
        checking > 0
            ? checking === 1
                ? trans('checking 1 machine')
                : trans('checking :count machines', { count: String(checking) })
            : summary.newestCheck
              ? mounted
                  ? trans('checked :when', { when: shortAgo(summary.newestCheck) })
                  : ''
              : trans('not checked yet');

    const stats = [
        { label: trans('Packages'), value: summary.packages },
        { label: trans('Machines'), value: summary.machines, unit: trans('of :total', { total: String(summary.total) }) },
        {
            label: trans('Restarts'),
            value: summary.restartNeeded,
            title: trans('Machines that need a restart, of the machine or of some services, to finish updating'),
        },
        { label: trans('Held'), value: summary.held, title: trans('Packages held back on at least one machine') },
    ] as [
        { label: string; value: number; unit?: string; title?: string },
        { label: string; value: number; unit?: string; title?: string },
        { label: string; value: number; unit?: string; title?: string },
        { label: string; value: number; unit?: string; title?: string },
    ];

    const levels = (['critical', 'high', 'medium'] as const).map((severity) => {
        const level = security.levels[severity];
        const where = level.packages.length === 1 ? trans('in :name', { name: level.packages[0] }) : trans('in :count packages', { count: String(level.packages.length) });

        return {
            severity,
            label: severityLabel(severity),
            colour: severityColour[severity],
            share: security.cves > 0 ? level.cves / security.cves : 0,
            count: level.cves === 1 ? trans('1 CVE') : trans(':count CVEs', { count: String(level.cves) }),
            detail:
                level.cves === 0
                    ? trans('none known')
                    : level.exploited
                      ? trans(':where, :count exploited', { where, count: String(level.exploited) })
                      : where,
        };
    });

    const securityNote =
        security.updates === 0
            ? trans('nothing waiting')
            : trans(':updates updates in :packages packages', { updates: String(security.updates), packages: String(security.packages) });

    const lines: Line[] = (() => {
        if (!rollout) return [];
        const targets = rollout.machines;
        const running: Line[] = targets
            .filter((t) => t.state === 'running')
            .map((t) => ({
                key: `r${t.machineId}`,
                state: 'running',
                label: t.rebootJobId ? trans('Restarting :name…', { name: t.name }) : trans('Installing on :name…', { name: t.name }),
            }));
        const finished: Line[] = targets
            .filter((t) => ['done', 'failed', 'skipped'].includes(t.state))
            .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))
            .map((t) => ({
                key: `f${t.machineId}`,
                state: t.state as CardLineState,
                label: t.name,
                value:
                    t.state === 'done'
                        ? t.installed.length === 1
                            ? trans('1 update')
                            : trans(':count updates', { count: String(t.installed.length) })
                        : t.state === 'failed'
                          ? trans('failed')
                          : trans('skipped'),
            }));
        const waiting = targets.filter((t) => t.state === 'pending');
        const tail: Line[] = waiting.length
            ? [{ key: 'waiting', state: 'waiting', label: trans(':count waiting', { count: String(waiting.length) }), value: trans('next: :name', { name: waiting[0].name }) }]
            : [];

        return [...running, ...finished.slice(0, Math.max(0, 5 - running.length - tail.length)), ...tail].slice(0, 5);
    })();

    const rolloutNote = !rollout
        ? null
        : rollout.state === 'pending' && rollout.scheduledFor
          ? mounted
              ? trans('starts :when', {
                    when: new Date(rollout.scheduledFor).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' }),
                })
              : ''
          : trans(':finished of :total done', { finished: String(rollout.finished), total: String(rollout.total) });

    return (
        <div className="grid grid-cols-1 gap-3 px-5 pt-3.5 pb-1 md:grid-cols-2 xl:flex xl:items-stretch xl:[&>*]:min-h-[214px]">
            <DashTray
                icon="update-fill"
                title={trans('Updates')}
                className="shrink-0 md:col-span-2 xl:w-[480px]"
                panelClass="px-[18px] py-3"
                meta={<span className="text-fg-tertiary">{checkedNote}</span>}
            >
                <div className="flex items-center gap-[18px]">
                    <GaugeDial value={share(summary.machines, summary.total)} readout={String(summary.updates)} label={trans('Waiting')} tone="amber" />
                    <GaugeDial value={share(summary.security, summary.updates)} readout={String(summary.security)} label={trans('Security')} tone="red" />
                    <StatGrid stats={stats} className="max-sm:hidden" />
                </div>
            </DashTray>

            <DashTray
                icon="lock-fill"
                title={trans('Security')}
                className="min-w-0 flex-1"
                panelClass="gap-2.5 px-[18px] py-3"
                meta={<span className="text-fg-tertiary">{securityNote}</span>}
            >
                {levels.map((level) => (
                    <div key={level.severity} className="flex items-start gap-3">
                        <span className="pt-px">
                            <SeverityRing value={level.share} colour={level.colour} />
                        </span>
                        <span className="flex min-w-0 flex-col">
                            <span className="text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary">{level.label}</span>
                            <span className="flex min-w-0 gap-1 text-[13px]/5 tracking-[-0.005em] whitespace-nowrap">
                                <span className="text-fg-secondary">{level.count}</span>
                                <span className="truncate text-fg-tertiary">{level.detail}</span>
                            </span>
                        </span>
                    </div>
                ))}
            </DashTray>

            {rollout ? (
                <DashTray
                    icon="lock-fill"
                    title={rollout.name}
                    className="relative min-w-0 flex-1 transition-colors hover:border-edge-control"
                    panelClass="gap-2.5 px-[18px] py-3"
                    meta={<span className="text-fg-tertiary">{rolloutNote}</span>}
                >
                    <button
                        type="button"
                        className="absolute inset-0 cursor-pointer rounded-[14px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                        aria-label={trans('Open the :name rollout', { name: rollout.name })}
                        onClick={() => onOpenRollout?.(rollout.id)}
                    />
                    {lines.map((line) => (
                        <CardLine key={line.key} state={line.state} label={line.label} value={line.value} />
                    ))}
                </DashTray>
            ) : (
                <DashTray
                    icon="lock-fill"
                    title={trans('Rollouts')}
                    className="min-w-0 flex-1"
                    panelClass="px-[18px] py-3"
                    meta={<span className="text-fg-tertiary">{trans('none yet')}</span>}
                >
                    <p className="text-[13px]/5 text-pretty text-fg-tertiary">
                        {trans('Pick packages below and roll them out to every machine that has them, all at once or a few at a time. Progress shows here.')}
                    </p>
                </DashTray>
            )}
        </div>
    );
}
