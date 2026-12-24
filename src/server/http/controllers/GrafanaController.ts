/**
 * App\Http\Controllers\GrafanaController: a Grafana account's metrics push, dashboard and
 * metrics tokens.
 *
 *   push          POST   {workspace}/integrations/{integration}/grafana/push            workspace.integrations.grafana.push
 *   stopPush      DELETE {workspace}/integrations/{integration}/grafana/push            workspace.integrations.grafana.push.destroy
 *   dashboard     POST   {workspace}/integrations/{integration}/grafana/dashboard       workspace.integrations.grafana.dashboard
 *   storeToken    POST   {workspace}/integrations/{integration}/grafana/tokens          workspace.integrations.grafana.tokens.store
 *   destroyToken  DELETE {workspace}/integrations/{integration}/grafana/tokens/{token}  workspace.integrations.grafana.tokens.destroy
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Integration } from '@/server/models/Integration';
import type { McpToken } from '@/server/models/McpToken';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { GrafanaDashboards } from '@/server/support/Integrations/Grafana/GrafanaDashboards';
import { GrafanaPush } from '@/server/support/Integrations/Grafana/GrafanaPush';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { MetricsTokens } from '@/server/support/Metrics/MetricsTokens';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { push: Audited, stopPush: Audited, dashboard: Audited, storeToken: Audited, destroyToken: Audited };

type Row = Record<string, unknown>;

async function own(workspace: Workspace, integration: Integration): Promise<void> {
    abortUnless(integration.workspace_id === workspace.id && integration.provider === 'grafana', 404);
    await Gate.authorize('manageMachines', workspace);
}

const tokenIds = (integration: Integration): number[] => {
    const value = integration.setting('tokens', []);
    const list = Array.isArray(value) ? value : value !== null && typeof value === 'object' ? Object.values(value) : [value];

    return list.map((v) => Math.trunc(Number(v)) || 0);
};

export const push: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await own(workspace, integration);
    const data = await req.validate(
        {
            endpoint: ['required', 'string', 'max:300'],
            instance: ['required', 'string', 'max:100', 'regex:/^\\S+$/'],
            token: [GrafanaPush.of(integration) === null ? 'required' : 'nullable', 'string', 'max:2000', 'regex:/^\\S+$/'],
        },
        {},
        { endpoint: __('OTLP address'), instance: __('instance ID'), token: __('token') },
    );

    try {
        await GrafanaPush.make().configure(integration, String(data.endpoint), String(data.instance), typeof data.token === 'string' ? data.token : null);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ [e.field ?? 'endpoint']: e.formMessage('Grafana') });
    }
    Inertia.flash('toast', { type: 'success', message: __('Sent the metrics. ServerOS sends them every minute from now on.') });

    return back();
};

export const stopPush: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await own(workspace, integration);
    if (GrafanaPush.of(integration) === null) {
        AuditContext.nothingChanged();

        return back();
    }
    await GrafanaPush.make().stop(integration);
    await Activity.record(workspace, 'integration.grafana_push_stop', integration.label);
    Inertia.flash('toast', { type: 'success', message: __('ServerOS stopped sending metrics to Grafana.') });

    return back();
};

export const dashboard: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await own(workspace, integration);
    const data = await req.validate(
        {
            datasource: ['required', 'string', 'max:40', 'regex:/^[A-Za-z0-9._-]+$/'],
            name: ['nullable', 'string', 'max:190'],
        },
        {},
        { datasource: __('data source') },
    );

    const uid = String(data.datasource);
    try {
        await GrafanaDashboards.make().save(integration, { uid, name: String(data.name ?? '').trim() || uid });
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ datasource: e.message });
    }
    Inertia.flash('toast', { type: 'success', message: __('The dashboard is ready in Grafana.') });

    return back();
};

export const storeToken: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await own(workspace, integration);
    const data = await req.validate({ name: ['required', 'string', 'max:80'] }, {}, { name: __('name') });
    const ids = tokenIds(integration);
    const active = await MetricsTokens.active(workspace, ids);
    if (active.length >= MetricsTokens.MAX) {
        return json({ errors: { name: [__('An account can have :count metrics tokens. Revoke one first.', { count: MetricsTokens.MAX })] } }, 422);
    }

    const [token, secret] = await MetricsTokens.issue(workspace, req.user<User>() as User, String(data.name).trim());
    const kept = active.map((t) => t.id);
    await integration.forceFill({ settings: { ...((integration.settings ?? {}) as Row), tokens: [...ids.filter((id) => kept.includes(id)), token.id] } }).save();
    await Activity.record(workspace, 'integration.metrics_token', token.name, null, null, { account: integration.label });

    return json({ id: token.id, secret, prefix: token.token_prefix }, 201);
};

export const destroyToken: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    const token = req.routeParameter<McpToken>('token');
    await own(workspace, integration);
    const ids = tokenIds(integration);
    abortUnless(token.workspace_id === workspace.id && token.audience === MetricsTokens.AUDIENCE && ids.includes(token.id), 404);

    await token.revoke();
    await integration.forceFill({ settings: { ...((integration.settings ?? {}) as Row), tokens: ids.filter((id) => id !== token.id) } }).save();
    await Activity.record(workspace, 'integration.metrics_token_revoke', token.name, null, null, { account: integration.label });
    Inertia.flash('toast', { type: 'success', message: __('Revoked :name.', { name: token.name }) });

    return back();
};
