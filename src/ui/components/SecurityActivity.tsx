/** resources/js/components/SecurityActivity.vue */
import Tile from '@/ui/components/workspace/Tile';
import { trans } from '@/ui/lib/i18n';
import { SolarHistory as History } from '@/ui/lib/solarIcons';
import { shortDate, timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';

export type SecurityEvent = {
    id: number;
    text: string;
    by: string | null;
    device: string | null;
    ip: string | null;
    tone: 'good' | 'warn' | 'bad' | 'neutral';
    createdAt: string;
};

const dot: Record<SecurityEvent['tone'], string> = {
    good: 'bg-(--ds-green)',
    warn: 'bg-(--ds-amber)',
    bad: 'bg-(--ds-red)',
    neutral: 'bg-(--ds-text-muted)/50',
};

export default function SecurityActivity({ events, id }: { events: SecurityEvent[]; id?: string }) {
    return (
        <Tile
            id={id}
            title={trans('Recent security activity')}
            description={trans('Sign-ins and changes to how you sign in. If something here wasn’t you, change your password and sign out your other devices.')}
            icon={History}
        >
            <ul className="flex flex-col divide-y divide-(--ds-divider)">
                {events.map((event) => (
                    <li key={event.id} className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
                        <span className={cn('mt-2 size-1.5 shrink-0 rounded-full', dot[event.tone])} aria-hidden="true" />
                        <div className="min-w-0 grow">
                            <p className="text-[13.5px]/5">{event.text}</p>
                            <p className="truncate text-[12.5px]/4.5 text-(--ds-text-muted)">
                                {event.by ? trans('By :name', { name: event.by }) : [event.device, event.ip].filter(Boolean).join(' · ')}
                            </p>
                        </div>
                        <span className="shrink-0 text-xs/5 text-(--ds-text-muted)" title={shortDate(event.createdAt)} suppressHydrationWarning>
                            {timeAgo(event.createdAt)}
                        </span>
                    </li>
                ))}
            </ul>
            {events.length === 0 ? <p className="text-[13px]/5 text-(--ds-text-muted)">{trans('Nothing yet. Sign-ins and changes will show here.')}</p> : null}
        </Tile>
    );
}
