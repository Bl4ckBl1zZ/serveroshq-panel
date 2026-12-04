/**
 * App\Http\Controllers\ChatChannelsController (app/Http/Controllers/ChatChannelsController.php):
 * which channels a chat account (Slack, Teams) posts to, and a test message.
 *
 *   update  PUT   {workspace}/integrations/{integration}/channels       workspace.integrations.channels.update
 *   test    POST  {workspace}/integrations/{integration}/channels/test  workspace.integrations.channels.test
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import type { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import '@/server/support/Integrations/IntegrationProviders';
import { looseEquals } from '@/server/support/Integrations/php';
import { type PostsToChannels, postsToChannels } from '@/server/support/Integrations/PostsToChannels';
import type { Provider } from '@/server/support/Integrations/Provider';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { update: Audited, test: Audited };

async function provider(workspace: Workspace, integration: Integration): Promise<Provider & PostsToChannels> {
    abortUnless(integration.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const found = integration.integrationProvider();
    abortUnless(postsToChannels(found), 404);

    return found as Provider & PostsToChannels;
}

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    const chat = await provider(workspace, integration);
    const rules = chat.settingsRules() as Record<string, unknown>;
    const data = await req.validate(chat.settingsRules());
    let settings: Record<string, unknown>;
    try {
        settings = await chat.settings(integration, data);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ [e.field !== null && e.field in rules ? e.field : String(Object.keys(rules)[0] ?? '')]: e.message });
    }

    const before = integration.settings ?? {};
    if (looseEquals(settings, before)) {
        AuditContext.nothingChanged();
        return back();
    }
    await integration.forceFill({ settings }).save();
    await Activity.record(workspace, 'integration.routing', integration.label, null, req.user<User>(), {
        provider: chat.name(),
        changed: Object.keys(settings).filter((key) => !looseEquals(before[key] ?? null, settings[key])),
    });
    Inertia.flash('toast', { type: 'success', message: __('Saved. :provider gets what you picked from now on.', { provider: chat.name() }) });

    return back();
};

export const test: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    const chat = await provider(workspace, integration);
    let said: string;
    let ok: boolean;
    try {
        said = await chat.sendTest(integration);
        ok = true;
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        said = e.message;
        ok = false;
    }

    await Activity.record(workspace, 'integration.test', integration.label, null, req.user<User>(), { provider: chat.name(), ok });
    Inertia.flash('toast', { type: ok ? 'success' : 'error', message: said });

    return back();
};
