/**
 * App\Support\Integrations\Incidents\AccountPage (app/Support/Integrations/Incidents/AccountPage.php):
 * the account page's parts for providers ServerOS sends things to (PagerDuty, Linear, Sentry).
 *
 *   await AccountPage.props(integration, provider) // { routing, events, incidents, linkedApps, canTest }
 */
import { rawurlencode } from '@/server/laravel/url';
import type { Integration } from '@/server/models/Integration';
import type { IntegrationApp } from '@/server/models/IntegrationApp';
import type { IntegrationEvent } from '@/server/models/IntegrationEvent';
import type { IntegrationIncident } from '@/server/models/IntegrationIncident';
import type { Machine } from '@/server/models/Machine';
import type { Provider } from '../Provider';
import { type DeliversEvents, deliversEvents } from './DeliversEvents';
import { routesIncidents } from './RoutesIncidents';

export interface AccountPageProps {
    routing: Record<string, unknown> | null;
    events: Record<string, unknown>[] | null;
    incidents: Record<string, unknown>[] | null;
    linkedApps: Record<string, unknown>[] | null;
    canTest: boolean;
}

export class AccountPage {
    static readonly EVENTS = 20;

    static async props(integration: Integration, provider: Provider): Promise<AccountPageProps> {
        return {
            routing: routesIncidents(provider) ? await provider.settingsProps(integration) : null,
            events: deliversEvents(provider) ? await AccountPage.events(integration, provider) : null,
            incidents: routesIncidents(provider) ? await AccountPage.incidents(integration) : null,
            // $provider instanceof SentryProvider
            linkedApps: provider.key() === 'sentry' ? await AccountPage.apps(integration) : null,
            canTest: provider.key() === 'pagerduty',
        };
    }

    static async events(integration: Integration, provider: DeliversEvents): Promise<Record<string, unknown>[]> {
        const events = await integration.events().with('incident').latest('id').limit(AccountPage.EVENTS).get();

        return events.map((event: IntegrationEvent) => {
            const incident = (event.getRelation('incident') as IntegrationIncident | null | undefined) ?? null;
            const url = (event.result ?? {}).url;

            return {
                id: event.id,
                action: event.action,
                label: provider.eventLabel(event),
                subject: event.subject,
                state: event.state,
                error: event.error,
                attempts: event.attempts,
                nextAttemptAt: event.next_attempt_at?.toIso8601String() ?? null,
                createdAt: event.created_at?.toIso8601String() ?? null,
                link: incident?.link() ?? (typeof url === 'string' ? { key: null, url } : null),
            };
        });
    }

    static async incidents(integration: Integration): Promise<Record<string, unknown>[]> {
        const incidents = await integration.incidents().whereNotNull('open_key').latest('opened_at').limit(20).get();

        return incidents.map((incident: IntegrationIncident) => ({
            id: incident.id,
            kind: incident.kind,
            title: incident.title,
            openedAt: incident.opened_at.toIso8601String(),
            link: incident.link(),
        }));
    }

    static async apps(integration: Integration): Promise<Record<string, unknown>[]> {
        const apps = await integration.apps().with('machine').orderBy('service').get();

        return apps.map((app: IntegrationApp) => {
            const machine = app.getRelation('machine') as Machine;

            return {
                id: app.id,
                service: app.service,
                machine: machine.name,
                href: '/machines/' + app.machine_id + '/services/app:' + rawurlencode(app.service),
                project: app.setting('name') ?? app.setting('project'),
                environment: app.setting('environment'),
            };
        });
    }
}
