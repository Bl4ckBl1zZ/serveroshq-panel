/**
 * Importing services from a Railway account's page: the services picked there become
 * external services, shown on the Services page with the rest (RailwayImport). New in the
 * port, not from the Laravel app.
 *
 *   store  POST {workspace}/integrations/{integration}/railway/import  workspace.integrations.railway.import  #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { __, transChoice } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { RailwayImport, type RailwayPick } from '@/server/support/Integrations/Railway/RailwayImport';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited };

/** The most services one import takes. */
const MOST = 200;

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    abortUnless(integration.workspace_id === workspace.id && integration.provider === 'railway', 404);
    const provider = integration.integrationProvider();
    await Gate.authorize(provider.ability(), workspace);
    if (integration.status === Integration.FAILING) {
        throw ValidationException.withMessages({ services: __(':provider stopped taking this token. Connect it again first.', { provider: provider.name() }) });
    }
    const data = await req.validate(
        {
            services: ['required', 'array', 'min:1', `max:${MOST}`],
            'services.*': ['required', 'array'],
            'services.*.environment_id': ['required', 'string', 'max:64'],
            'services.*.service_id': ['required', 'string', 'max:64'],
        },
        {},
        { services: __('services') },
    );
    const picks: RailwayPick[] = Object.values(data.services as Record<string, Record<string, unknown>>).map((pick) => ({
        environmentId: String(pick.environment_id),
        serviceId: String(pick.service_id),
    }));
    const user = req.user<User>()!;

    let made;
    try {
        made = await RailwayImport.make().import(integration, workspace, picks, user);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ services: e.message });
    }

    if (made.length === 0) {
        AuditContext.nothingChanged();
        Inertia.flash('toast', { type: 'success', message: __('Those services are imported already.') });

        return back();
    }
    await Activity.record(workspace, 'integration.railway_import', integration.label, null, user, {
        provider: provider.name(),
        count: made.length,
        names: RailwayImport.names(made),
    });
    Inertia.flash('toast', { type: 'success', message: transChoice('Imported :count service.|Imported :count services.', made.length, { count: made.length }) });

    return back();
};
