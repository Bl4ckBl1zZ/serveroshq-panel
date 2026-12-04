/**
 * App\Http\Controllers\IntegrationRoutingController (app/Http/Controllers/IntegrationRoutingController.php):
 * what an incident tool (PagerDuty, Linear) hears about, its pickers, a test event and
 * sending a failed event again.
 *
 *   update   PUT   {workspace}/integrations/{integration}/routing                 workspace.integrations.routing.update
 *   options  GET   {workspace}/integrations/{integration}/options                 workspace.integrations.options
 *   test     POST  {workspace}/integrations/{integration}/routing/test            workspace.integrations.routing.test
 *   retry    POST  {workspace}/integrations/{integration}/events/{event}/retry    workspace.integrations.events.retry
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import type { Integration } from '@/server/models/Integration';
import type { IntegrationEvent } from '@/server/models/IntegrationEvent';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { IntegrationEvents } from '@/server/support/Integrations/Incidents/IntegrationEvents';
import { routesIncidents } from '@/server/support/Integrations/Incidents/RoutesIncidents';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import '@/server/support/Integrations/IntegrationProviders';
import { LinearProvider } from '@/server/support/Integrations/Linear/LinearProvider';
import { PagerDutyProvider } from '@/server/support/Integrations/PagerDuty/PagerDutyProvider';
import { looseEquals } from '@/server/support/Integrations/php';
import { SentryProvider } from '@/server/support/Integrations/Sentry/SentryProvider';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abort, abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { update: Audited, test: Audited, retry: Audited };

async function authorizeFor(workspace: Workspace, integration: Integration): Promise<void> {
    abortUnless(integration.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
}

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await authorizeFor(workspace, integration);
    const provider = integration.integrationProvider();
    abortUnless(routesIncidents(provider), 404);
    if (!routesIncidents(provider)) return;

    const rules = provider.settingsRules(integration);
    const data = await req.validate(rules);
    let settings: Record<string, unknown>;
    try {
        settings = await provider.settings(integration, data);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ [Object.keys(rules)[0] ?? 'form']: e.message });
    }

    const before = integration.settings ?? {};
    if (looseEquals(settings, before)) {
        AuditContext.nothingChanged();
        return back();
    }
    await integration.forceFill({ settings }).save();
    await Activity.record(workspace, 'integration.routing', integration.label, null, req.user<User>(), {
        provider: provider.name(),
        changed: Object.keys(settings).filter((key) => !looseEquals(before[key] ?? null, settings[key])),
    });
    Inertia.flash('toast', { type: 'success', message: __('Saved. :provider gets what you picked from now on.', { provider: provider.name() }) });

    return back();
};

export const options: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await authorizeFor(workspace, integration);
    const provider = integration.integrationProvider();

    try {
        if (provider instanceof LinearProvider) {
            return json(await provider.options(integration, req.string('team').trim() || null));
        }
        if (provider instanceof SentryProvider) {
            return json({ projects: await provider.projects(integration) });
        }
        abort(404);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        return json({ error: e.message }, 422);
    }
};

export const test: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await authorizeFor(workspace, integration);
    const provider = integration.integrationProvider();
    abortUnless(provider instanceof PagerDutyProvider, 404);

    const event = await IntegrationEvents.queue(integration, 'test', __('Test event'), {}, null, false);
    await IntegrationEvents.make().deliver(event);
    await event.refresh();
    if (event.state === 'retrying') {
        await event.forceFill({ state: 'failed', next_attempt_at: null }).save();
    }
    const ok = event.state === 'sent';

    await Activity.record(workspace, 'integration.test', integration.label, null, req.user<User>(), { provider: provider.name(), ok });
    Inertia.flash(
        'toast',
        ok
            ? { type: 'success', message: __('PagerDuty took the test event: it opened an alert and resolved it straight away.') }
            : { type: 'error', message: String(event.error ?? __('The test event didn’t go through.')) },
    );

    return back();
};

export const retry: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    const event = req.routeParameter<IntegrationEvent>('event');
    await authorizeFor(workspace, integration);
    abortUnless(event.integration_id === integration.id, 404);
    if (event.state !== 'failed') {
        AuditContext.nothingChanged();
        return back();
    }

    await IntegrationEvents.make().retry(event);
    await Activity.record(workspace, 'integration.retry', integration.label, null, req.user<User>(), {
        provider: integration.integrationProvider().name(),
        event: event.subject,
    });
    await event.refresh();
    const state: string = event.state;
    Inertia.flash(
        'toast',
        state === 'sent' || state === 'skipped'
            ? { type: 'success', message: __('Sent.') }
            : state === 'failed' || state === 'retrying'
              ? { type: 'error', message: String(event.error ?? '') }
              : { type: 'success', message: __('Sending it again.') },
    );

    return back();
};
