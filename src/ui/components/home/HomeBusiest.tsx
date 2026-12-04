/** resources/js/components/home/HomeBusiest.vue */
import DashTray from '@/ui/components/dash/DashTray';
import { BUSY_CPU, WARM_CPU } from '@/ui/components/home/home';
import type { HomeBusy } from '@/ui/components/home/home';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';

const BAR_HEIGHT = 213;
const ticks = [
    { at: 100, label: '100%' },
    { at: 75, label: '75%' },
    { at: 50, label: '50%' },
    { at: 25, label: '25%' },
    { at: 0, label: '0' },
];

function tone(cpu: number): string {
    if (cpu >= BUSY_CPU) return 'bg-status-down';
    if (cpu >= WARM_CPU) return 'bg-[#d4900f] dark:bg-[#f5a833]';

    return 'bg-[#d4d4d4] group-hover:bg-[#c4c4c4] dark:bg-[#4d4d4d] dark:group-hover:bg-[#5a5a5a]';
}

function height(cpu: number): string {
    return `${Math.max(2, Math.round((Math.min(cpu, 100) / 100) * BAR_HEIGHT))}px`;
}

export default function HomeBusiest({ machines, className }: { machines: HomeBusy[]; className?: string }) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;

    function href(machine: HomeBusy): string {
        return onWorkspace(machinesRoutes.show({ workspace: slug, machine: machine.id })).url;
    }

    return (
        <DashTray icon="machines-fill" title={trans('Top 5 by CPU')} meta={trans('now')} className={className}>
            {machines.length ? (
                <div className="flex grow gap-2.5 pt-4 pr-4 pb-3 pl-3.5">
                    <div className="relative h-[235px] w-7 shrink-0 text-[11px]/[14px] text-fg-faint" aria-hidden="true">
                        {ticks.map((tick) => (
                            <span key={tick.at} className="absolute left-0" style={{ top: `${((100 - tick.at) / 100) * BAR_HEIGHT - 7}px` }}>
                                {tick.label}
                            </span>
                        ))}
                    </div>
                    <ol className="flex h-[235px] min-w-0 grow items-end gap-3">
                        {machines.map((machine) => (
                            <li key={machine.id} className="flex h-full min-w-0 flex-1">
                                <Link
                                    href={href(machine)}
                                    className="group flex h-full min-w-0 grow flex-col items-center justify-end gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                    title={`${machine.name}: ${machine.cpu}%`}
                                    aria-label={trans(':name, :cpu% CPU', { name: machine.name, cpu: String(machine.cpu) })}
                                >
                                    <span className={cn('w-7 shrink-0 rounded-t-[5px] transition-colors', tone(machine.cpu))} style={{ height: height(machine.cpu) }} />
                                    <span className="max-w-full truncate text-[11px]/[14px] text-fg-muted transition-colors group-hover:text-fg-secondary">{machine.name}</span>
                                </Link>
                            </li>
                        ))}
                    </ol>
                </div>
            ) : (
                <p className="flex grow items-center justify-center px-4 py-10 text-[13px]/5 text-fg-muted">{trans('No CPU readings yet.')}</p>
            )}
        </DashTray>
    );
}
