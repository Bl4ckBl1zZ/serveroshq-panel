/** resources/js/components/integrations/OpenIncidents.vue */
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import type { OpenIncident } from '@/ui/components/integrations/incidents';
import { trans } from '@/ui/lib/i18n';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';

const icon: Record<OpenIncident['kind'], FilledIconName> = {
    monitor: 'monitors-fill',
    machine: 'machines-fill',
    cve: 'lock-fill',
};

export default function OpenIncidents({ incidents, title }: { incidents: OpenIncident[]; title: string }) {
    return (
        <DashTray icon="info-fill" title={title} meta={String(incidents.length)} panelClass="py-0.5">
            <ul className="flex flex-col">
                {incidents.map((incident) => (
                    <li key={incident.id} className="flex min-w-0 items-center gap-2.5 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                        <span className="size-2 shrink-0 rounded-full bg-status-down" aria-hidden="true" />
                        <FilledIcon name={icon[incident.kind]} size={14} className="shrink-0 text-fg-muted" />
                        <span className="min-w-0 flex-1 truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{incident.title}</span>
                        {incident.link ? (
                            <a
                                href={incident.link.url}
                                target="_blank"
                                rel="noopener"
                                className={cn(
                                    'flex shrink-0 items-center gap-1 rounded-[5px] px-1 text-[12px]/4 text-fg-secondary hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                    incident.link.key && 'font-ui-mono',
                                )}
                            >
                                {incident.link.key ?? trans('Open')}
                                <FilledIcon name="open-fill" size={12} className="text-fg-muted" />
                            </a>
                        ) : null}
                        <span className="shrink-0 text-[12px]/4 whitespace-nowrap text-fg-muted" suppressHydrationWarning>
                            {timeAgo(incident.openedAt)}
                        </span>
                    </li>
                ))}
            </ul>
        </DashTray>
    );
}
