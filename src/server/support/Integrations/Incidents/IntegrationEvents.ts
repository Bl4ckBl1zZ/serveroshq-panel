/**
 * App\Support\Integrations\Incidents\IntegrationEvents: sends IntegrationEvents one at a
 * time per incident, in order, and tries the ones that failed for a passing reason again.
 *
 *   await IntegrationEvents.queue(integration, 'open', problem.title, payload, incident);
 *   await IntegrationEvents.make().deliver(event);
 */
import { __ } from '@/server/laravel/translator';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Log, report } from '@/server/log';
import type { Integration } from '@/server/models/Integration';
import { IntegrationEvent } from '@/server/models/IntegrationEvent';
import type { IntegrationIncident } from '@/server/models/IntegrationIncident';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbSubstr } from '../php';
import { deliversEvents } from './DeliversEvents';
import '../IntegrationProviders';

const PASSING = [IntegrationFailed.UNAVAILABLE, IntegrationFailed.RATE_LIMITED, IntegrationFailed.CONFLICT];
const STUCK_MINUTES = 10;

export class IntegrationEvents {
    static readonly KEY = 'App\\Support\\Integrations\\Incidents\\IntegrationEvents';

    static readonly TRIES = 5;

    /** Seconds before each next try. */
    static readonly BACKOFF = [60, 300, 900, 3600];

    static make(): IntegrationEvents {
        return app.make<IntegrationEvents>(IntegrationEvents.KEY, () => new IntegrationEvents());
    }

    static async queue(integration: Integration, action: string, subject: string, payload: Record<string, unknown> = {}, incident: IntegrationIncident | null = null, dispatch = true): Promise<IntegrationEvent> {
        const event = await integration.events().create({
            integration_incident_id: incident?.id ?? null,
            action,
            subject: mbSubstr(subject, 0, 200),
            payload,
            state: 'queued',
        });
        if (dispatch) {
            const { DeliverIntegrationEvent } = await import('@/server/jobs/DeliverIntegrationEvent');
            await DeliverIntegrationEvent.dispatch(event.id);
        }

        return event;
    }

    async deliver(event: IntegrationEvent): Promise<void> {
        if (
            event.integration_incident_id !== null &&
            (await IntegrationEvent.query().where('integration_incident_id', event.integration_incident_id).where('id', '<', event.id).whereIn('state', IntegrationEvent.PENDING).exists())
        ) {
            return;
        }
        const claimed = await IntegrationEvent.query().whereKey(event.id).whereIn('state', ['queued', 'retrying']).update({ state: 'sending', updated_at: now() });
        if (claimed === 0) return;
        await event.refresh();
        const integration = await event.related<Integration>('integration');
        const provider = integration.integrationProvider();
        const attempts = event.attempts + 1;

        try {
            if (!deliversEvents(provider)) {
                throw new IntegrationFailed(__('This account can’t send anything.'));
            }
            const result = await provider.deliver(integration, event);
            await event
                .forceFill({
                    state: result.skipped === true ? 'skipped' : 'sent',
                    attempts,
                    result: Object.keys(result).length === 0 ? null : result,
                    error: null,
                    next_attempt_at: null,
                    sent_at: now(),
                })
                .save();
        } catch (e) {
            if (e instanceof IntegrationFailed) {
                const again = PASSING.includes(e.reason) && attempts < IntegrationEvents.TRIES;
                await event
                    .forceFill({
                        state: again ? 'retrying' : 'failed',
                        attempts,
                        error: e.message,
                        next_attempt_at: again ? now().addSeconds(IntegrationEvents.BACKOFF[attempts - 1] ?? 3600) : null,
                    })
                    .save();
                if (e.refusedCredentials() || e.reason === IntegrationFailed.PERMISSION) {
                    const { CloudServers } = await import('../Servers/CloudServers');
                    await CloudServers.failed(integration, e);
                }
                if (again) return;
            } else {
                report(e);
                Log.warning('Integration event failed', { event: event.id, error: e instanceof Error ? e.message : String(e) });
                const again = attempts < IntegrationEvents.TRIES;
                await event
                    .forceFill({
                        state: again ? 'retrying' : 'failed',
                        attempts,
                        error: __('Something went wrong sending it.'),
                        next_attempt_at: again ? now().addSeconds(IntegrationEvents.BACKOFF[attempts - 1] ?? 3600) : null,
                    })
                    .save();
                if (again) return;
            }
        }

        await this.next(event);
    }

    /** Puts a failed event back in line, as if new. */
    async retry(event: IntegrationEvent): Promise<void> {
        if (event.state !== 'failed') return;
        await event.forceFill({ state: 'queued', attempts: 0, error: null, next_attempt_at: null }).save();
        const { DeliverIntegrationEvent } = await import('@/server/jobs/DeliverIntegrationEvent');
        await DeliverIntegrationEvent.dispatch(event.id);
    }

    /** Sends whatever is due to be tried again. Returns how many. */
    async retryDue(): Promise<number> {
        await IntegrationEvent.query()
            .where('state', 'sending')
            .where('updated_at', '<', now().subMinutes(STUCK_MINUTES))
            .update({ state: 'retrying', next_attempt_at: now() });

        const due = await IntegrationEvent.query()
            .where((q) => q.where((q) => q.where('state', 'retrying').where('next_attempt_at', '<=', now())).orWhere((q) => q.where('state', 'queued').where('created_at', '<', now().subMinutes(STUCK_MINUTES))))
            .orderBy('id')
            .limit(200)
            .pluck<number>('id');
        const { DeliverIntegrationEvent } = await import('@/server/jobs/DeliverIntegrationEvent');
        for (const id of due) await DeliverIntegrationEvent.dispatch(Number(id));

        return due.length;
    }

    private async next(event: IntegrationEvent): Promise<void> {
        if (event.integration_incident_id === null) return;
        const next = await IntegrationEvent.query().where('integration_incident_id', event.integration_incident_id).where('id', '>', event.id).where('state', 'queued').orderBy('id').value<number>('id');
        if (next !== null) {
            const { DeliverIntegrationEvent } = await import('@/server/jobs/DeliverIntegrationEvent');
            await DeliverIntegrationEvent.dispatch(Number(next));
        }
    }
}
