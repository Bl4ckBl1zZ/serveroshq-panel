/**
 * App\Http\Controllers\N8nController: an n8n account's workflows for the workflow step's
 * picker, turning one on, and making the starter workflow.
 *
 *   workflows  GET  {workspace}/integrations/{integration}/n8n/workflows                      workspace.integrations.n8n.workflows
 *   activate   POST {workspace}/integrations/{integration}/n8n/workflows/{workflow}/activate  workspace.integrations.n8n.activate
 *   starter    POST {workspace}/integrations/{integration}/n8n/starter                        workspace.integrations.n8n.starter
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit, NotAudited } from '@/server/support/Audit/AuditCoverage';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { rawurlencode } from '@/server/support/Integrations/cloud';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { N8nStarter } from '@/server/support/Integrations/N8n/N8nStarter';
import { N8nWorkflows } from '@/server/support/Integrations/N8n/N8nWorkflows';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { workflows: NotAudited('Only reads'), activate: Audited, starter: Audited };

async function own(workspace: Workspace, integration: Integration): Promise<void> {
    abortUnless(integration.workspace_id === workspace.id && integration.provider === 'n8n', 404);
    await Gate.authorize('manageMachines', workspace);
}

/** The account's workflows and their webhooks, for the workflow step's picker. */
export const workflows: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await own(workspace, integration);
    let list: Awaited<ReturnType<N8nWorkflows['list']>>;
    try {
        list = await N8nWorkflows.make().list(integration, req.boolean('fresh'));
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        return json({ workflows: [], error: e.message });
    }

    return json({
        workflows: list.map((w) => ({
            ...w,
            webhook: w.webhook === null ? null : { node: w.webhook.node, method: w.webhook.method, answers: w.webhook.answers },
            href: N8nWorkflows.instance(integration) + '/workflow/' + rawurlencode(w.id),
        })),
        error: null,
    });
};

export const activate: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    const workflow = String(req.routeParameter<string>('workflow'));
    await own(workspace, integration);
    const n8n = N8nWorkflows.make();
    let name: string;
    try {
        const { listed } = await n8n.find(integration, workflow);
        name = listed.name;
        if (listed.active) {
            AuditContext.nothingChanged();

            return json({ active: true, name });
        }
        await n8n.activate(integration, workflow);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        return json({ error: e.message }, e.reason === IntegrationFailed.NOT_FOUND ? 404 : 422);
    }
    await Activity.record(workspace, 'integration.n8n_activate', name, null, null, { account: integration.label });

    return json({ active: true, name });
};

export const starter: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await own(workspace, integration);
    let made: { name: string; href: string; credential: boolean };
    try {
        made = await N8nStarter.make().create(integration, req.user<User>() as User);
    } catch (e) {
        if (!(e instanceof IntegrationFailed) && !(e instanceof RuntimeException)) throw e;
        throw ValidationException.withMessages({ starter: e.message });
    }

    Inertia.flash('toast', {
        type: 'success',
        message: made.credential
            ? __('Made :name in n8n, with a read-only API key. Open it in n8n and run it.', { name: made.name })
            : __('Made :name in n8n. This n8n key can’t make credentials, so add a Header Auth credential with a ServerOS API key to its HTTP Request node.', { name: made.name }),
    });

    return back();
};
