/**
 * App\Http\Controllers\AppSentryController: links an app to a Sentry project from its deploy
 * settings, or unlinks it.
 *
 *   update  PUT {workspace}/machines/{machine}/apps/{service}/sentry  workspace.machines.apps.sentry
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { Rule } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import { IntegrationApp } from '@/server/models/IntegrationApp';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { SentryProvider } from '@/server/support/Integrations/Sentry/SentryProvider';
import { abortIf, abortUnless, json } from '../responses';
import type { Handler } from '../types';
import { AppVersionController } from './AppVersionController';

export const audit: ControllerAudit = { update: Audited };

/** PHP's `$a == $b` on two flat arrays: the same keys with loosely equal values, in any order. */
function sameSettings(a: Record<string, unknown> | null, b: Record<string, unknown>): boolean {
    if (a === null) return false;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;

    return keys.every((key) => key in b && String(a[key] ?? '') === String(b[key] ?? '') && (a[key] === null) === (b[key] === null));
}

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const service = req.routeParameter<string>('service');
    await Gate.authorize('manageMachines', workspace);
    abortUnless(machine.workspace_id === workspace.id, 404);
    abortIf((await AppVersionController.lastDeployOf(machine, service)) === null, 404, 'This service wasn’t deployed from code.');

    const data = await req.validate(
        {
            integration: ['nullable', 'integer', Rule.exists('integrations', 'id').where('workspace_id', workspace.id).where('provider', 'sentry')],
            project: ['required_with:integration', 'nullable', 'string', 'max:100', 'regex:' + SentryProvider.SLUG],
            environment: ['nullable', 'string', 'max:64', 'regex:/^[A-Za-z0-9_.-]+$/'],
        },
        { 'integration.exists': __('That Sentry account isn’t connected to this workspace.') },
    );

    const links = await IntegrationApp.query()
        .where('machine_id', machine.id)
        .where('service', service)
        .whereHas('integration', (q) => q.where('provider', 'sentry'))
        .with('integration')
        .get();
    const before = links[0] ?? null;
    const ids = links.map((link: IntegrationApp) => link.id);

    if ((data.integration ?? null) === null) {
        if (before === null) {
            AuditContext.nothingChanged();

            return json({ ok: true });
        }
        await IntegrationApp.query().whereKey(ids).delete();
        await Activity.record(workspace, 'app.sentry_off', service, machine, req.user<User>(), { project: before.setting('name') ?? before.setting('project') });

        return json({ ok: true });
    }

    const integration = await Integration.query().findOrFail(Math.trunc(Number(data.integration)));
    const provider = integration.integrationProvider();
    abortUnless(provider instanceof SentryProvider, 404);
    let project: { id: string; slug: string; name: string } | undefined;
    try {
        project = (await (provider as SentryProvider).projects(integration)).find((p) => p.slug === data.project);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        return json({ errors: { project: [e.message] } }, 422);
    }
    if (project === undefined) {
        return json({ errors: { project: [__('That project isn’t in :name.', { name: integration.label })] } }, 422);
    }

    const environment = data.environment;
    const settings = {
        project: project.slug,
        project_id: project.id,
        name: project.name,
        environment: typeof environment === 'string' && environment.trim() !== '' ? environment : String(machine.environment),
    };
    if (before !== null && before.integration_id === integration.id && sameSettings(before.settings, settings) && links.length === 1) {
        AuditContext.nothingChanged();

        return json({ ok: true });
    }
    await IntegrationApp.query().whereKey(ids).where('integration_id', '!=', integration.id).delete();
    await IntegrationApp.query().updateOrCreate({ integration_id: integration.id, machine_id: machine.id, service }, { settings });
    await Activity.record(workspace, 'app.sentry', service, machine, req.user<User>(), { project: project.name, account: integration.label });

    return json({ ok: true });
};
