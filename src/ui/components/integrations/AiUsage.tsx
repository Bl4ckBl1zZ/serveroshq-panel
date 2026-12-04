/** resources/js/components/integrations/AiUsage.vue */
import DashTray from '@/ui/components/dash/DashTray';
import type { AiUsage as AiUsageData } from '@/ui/components/integrations/ai';
import { tokens } from '@/ui/components/integrations/ai';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

function dayLabel(day: string): string {
    return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export default function AiUsage({ usage }: { usage: AiUsageData }) {
    const busiest = Math.max(1, ...usage.days.map((day) => day.input + day.output));

    const meta = usage.total.requests === 0 ? trans('Last 30 days') : trans(':tokens tokens in the last 30 days', { tokens: tokens(usage.total.input + usage.total.output) });

    return (
        <DashTray icon="activity-fill" title={trans('Usage')} meta={meta} panelClass="py-0.5">
            {usage.total.requests === 0 ? (
                <div className="px-3.5 py-3 text-[13px]/5 text-fg-muted">{trans('Nothing yet. Tokens show here as Ask AI, server fixes, readmes and tests use this key.')}</div>
            ) : (
                <>
                    <div className="flex flex-col gap-2 px-3.5 pt-3 pb-2.5">
                        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
                            <span className="text-[12px]/4 text-fg-muted">
                                <span className="text-[13px]/5 font-medium text-fg-primary tabular-nums">{tokens(usage.total.input)}</span> {trans('in')}
                            </span>
                            <span className="text-[12px]/4 text-fg-muted">
                                <span className="text-[13px]/5 font-medium text-fg-primary tabular-nums">{tokens(usage.total.output)}</span> {trans('out')}
                            </span>
                            <span className="text-[12px]/4 text-fg-muted">
                                <span className="text-[13px]/5 font-medium text-fg-primary tabular-nums">{usage.total.requests}</span>{' '}
                                {usage.total.requests === 1 ? trans('request') : trans('requests')}
                            </span>
                            <span className="grow" />
                            <span className="flex items-center gap-3 text-[11.5px]/4 text-fg-muted" aria-hidden="true">
                                <span className="flex items-center gap-1.5">
                                    <span className="size-2 rounded-[2px] bg-dash-blue/45" />
                                    {trans('Input')}
                                </span>
                                <span className="flex items-center gap-1.5">
                                    <span className="size-2 rounded-[2px] bg-dash-blue" />
                                    {trans('Output')}
                                </span>
                            </span>
                        </div>
                        <div
                            className="flex h-16 items-end gap-[3px]"
                            role="img"
                            aria-label={trans(':tokens tokens in the last 30 days', { tokens: tokens(usage.total.input + usage.total.output) })}
                        >
                            {usage.days.map((day) => (
                                <span
                                    key={day.day}
                                    className="flex min-w-0 flex-1 flex-col justify-end"
                                    title={`${dayLabel(day.day)}: ${tokens(day.input)} ${trans('in')}, ${tokens(day.output)} ${trans('out')}`}
                                    suppressHydrationWarning
                                >
                                    {day.output > 0 ? <span className="rounded-t-[2px] bg-dash-blue" style={{ height: `${Math.max(1, (day.output / busiest) * 64)}px` }} /> : null}
                                    {day.input > 0 ? (
                                        <span className={cn('bg-dash-blue/45', day.output === 0 && 'rounded-t-[2px]')} style={{ height: `${Math.max(1, (day.input / busiest) * 64)}px` }} />
                                    ) : null}
                                    {day.input + day.output === 0 ? <span className="h-px bg-edge-tray-panel" /> : null}
                                </span>
                            ))}
                        </div>
                        <div className="flex justify-between text-[11px]/[14px] text-fg-faint" aria-hidden="true">
                            <span suppressHydrationWarning>{dayLabel(usage.days[0]?.day ?? '')}</span>
                            <span>{trans('Today')}</span>
                        </div>
                    </div>
                    <ul className="flex flex-col border-t-[0.5px] border-edge-tray-panel">
                        {usage.models.map((row) => (
                            <li key={row.model} className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                                <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="truncate font-ui-mono text-[12px]/5 text-fg-primary">{row.model}</span>
                                    <span className="truncate text-[12px]/4 text-fg-muted">{row.features.join(', ')}</span>
                                </span>
                                <span className="w-[72px] shrink-0 text-right text-[12px]/4 text-fg-tertiary tabular-nums max-sm:hidden">
                                    {row.requests === 1 ? trans('1 request') : trans(':count requests', { count: String(row.requests) })}
                                </span>
                                <span className="w-[120px] shrink-0 text-right text-[12px]/4 text-fg-secondary tabular-nums">
                                    {tokens(row.input)} {trans('in')} · {tokens(row.output)} {trans('out')}
                                </span>
                            </li>
                        ))}
                    </ul>
                </>
            )}
        </DashTray>
    );
}
