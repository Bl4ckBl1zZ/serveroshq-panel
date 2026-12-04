/** resources/js/components/integrations/IntegrationEventList.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { IntegrationEventRow } from '@/ui/components/integrations/incidents';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { retry as retryRoute } from '@/ui/routes/workspace/integrations/events';

const tone: Record<IntegrationEventRow['state'], DashStatus> = {
    queued: 'pending',
    sending: 'deploying',
    retrying: 'pending',
    sent: 'live',
    skipped: 'stopped',
    failed: 'down',
};

function stateLabel(event: IntegrationEventRow): string {
    switch (event.state) {
        case 'sent':
            return trans('Sent');
        case 'skipped':
            return trans('Nothing to do');
        case 'failed':
            return trans('Failed');
        case 'retrying':
            return trans('Trying again');
        case 'sending':
            return trans('Sending');
        default:
            return trans('Waiting');
    }
}

type Props = {
    events: IntegrationEventRow[];
    workspaceSlug: string;
    integrationId: number;
    empty: string;
};

export default function IntegrationEventList({ events, workspaceSlug, integrationId, empty }: Props) {
    const [retrying, setRetrying] = useState<number | null>(null);

    function retry(event: IntegrationEventRow): void {
        router.post(
            onWorkspace(retryRoute({ workspace: workspaceSlug, integration: integrationId, event: event.id })).url,
            {},
            {
                preserveScroll: true,
                onStart: () => setRetrying(event.id),
                onFinish: () => setRetrying(null),
            },
        );
    }

    return (
        <DashTray icon="activity-fill" title={trans('Recent events')} meta={events.length ? String(events.length) : undefined} panelClass="py-0.5">
            {events.length ? (
                <ul className="flex flex-col">
                    {events.map((event) => (
                        <li key={event.id} className="flex flex-col gap-1 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                            <div className="flex min-w-0 items-center gap-2.5">
                                <span className="shrink-0 text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary">{event.label}</span>
                                <span className="min-w-0 flex-1 truncate text-[13px]/5 tracking-[-0.005em] text-fg-tertiary" title={event.subject}>
                                    {event.subject}
                                </span>
                                {event.link ? (
                                    <a
                                        href={event.link.url}
                                        target="_blank"
                                        rel="noopener"
                                        className={cn(
                                            'flex shrink-0 items-center gap-1 rounded-[5px] px-1 text-[12px]/4 text-fg-secondary hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                            event.link.key && 'font-ui-mono',
                                        )}
                                    >
                                        {event.link.key ?? trans('Open')}
                                        <FilledIcon name="open-fill" size={12} className="text-fg-muted" />
                                    </a>
                                ) : null}
                                <span className="shrink-0 text-[12px]/4 whitespace-nowrap text-fg-muted max-sm:hidden" suppressHydrationWarning>
                                    {event.createdAt ? timeAgo(event.createdAt) : ''}
                                </span>
                                <StatusBadge status={tone[event.state]} label={stateLabel(event)} />
                            </div>
                            {event.error ? (
                                <div className="flex items-center gap-2.5 text-[12px]/4">
                                    <span className={cn('min-w-0 flex-1', event.state === 'failed' ? 'text-status-down' : 'text-fg-muted')} role="status" suppressHydrationWarning>
                                        {event.error}
                                        {event.state === 'retrying' && event.nextAttemptAt ? ' ' + trans('Trying again :when.', { when: timeAgo(event.nextAttemptAt) }) : null}
                                    </span>
                                    {event.state === 'failed' ? <DashButton size="sm" label={trans('Try again')} loading={retrying === event.id} onClick={() => retry(event)} /> : null}
                                </div>
                            ) : null}
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="px-3.5 py-3 text-[13px]/5 text-fg-muted">{empty}</p>
            )}
        </DashTray>
    );
}
