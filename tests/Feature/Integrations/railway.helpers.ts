/** What the Railway feature tests share: an account, a service imported from it, the account page, and Railway's words. */
import { now } from '@/server/laravel/clock';
import { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import { RailwayService } from '@/server/models/RailwayService';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { actingAs, testClient } from '@tests/harness';
import { FakeRailway } from '@tests/Support/FakeRailway';
import { deferredOnly } from './devnet.helpers';

export type Row = Record<string, unknown>;

export const REFUSED = 'Railway turned the token down. Use an account or workspace token, copied in full. Project tokens don’t work here.';
export const UNREACHABLE = 'Railway says this token can’t reach that. Use an account token, or a workspace token that can see it.';
export const ROLE_REFUSED = 'Railway didn’t let this token do that. Its role in the Railway workspace may not allow it.';
export const FAILING = 'Railway stopped taking this token. Connect it again first.';
export const UNAVAILABLE = 'Railway isn’t answering properly right now. Try again in a few minutes.';
export const NOT_AUTHORIZED = { errors: [{ message: 'Not Authorized' }], data: null };

export const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

/** A connected Railway account: Acme's workspace token, or the account token (`Railway`, both workspaces). */
export async function rwAccount(workspace: Workspace, token: string = FakeRailway.TOKEN, attributes: Row = {}): Promise<Integration> {
    const account = token === FakeRailway.ACCOUNT_TOKEN ? { label: 'Railway', meta: { workspaces: 2, workspace: null, names: 'Acme, Side projects' } } : { label: 'Acme', meta: { workspaces: 1, workspace: 'Acme', names: 'Acme' } };

    return workspace.integrations().create({
        provider: 'railway',
        ...account,
        credentials: { token },
        fingerprint: Integration.fingerprintOf('railway', { token }),
        status: Integration.CONNECTED,
        last_checked_at: now(),
        ...attributes,
    });
}

/**
 * A service imported from Railway as an import leaves it, without asking Railway: an external
 * service named as Railway names it (or `name`) and its railway_services row (`row` overrides).
 */
export async function rwImported(railway: FakeRailway, integration: Integration, serviceId: string, environmentId: string, row: Row = {}, name?: string): Promise<{ service: ExternalService; row: RailwayService }> {
    const environment = railway.environments.get(environmentId);
    const project = railway.projects.get(environment?.projectId ?? String(row.project_id));
    const instance = railway.instances.get(environmentId + ':' + serviceId);
    const serviceName = railway.services.get(serviceId)?.name ?? serviceId;
    const service = await ExternalService.forceCreate({
        workspace_id: integration.workspace_id,
        integration_id: integration.id,
        name: name ?? serviceName,
        kind: 'app',
        provider: 'Railway',
        logo: 'railway',
        resource: environmentId + ':' + serviceId,
    });
    const created = await RailwayService.forceCreate({
        workspace_id: integration.workspace_id,
        integration_id: integration.id,
        external_service_id: service.id,
        railway_workspace_id: project?.workspaceId ?? 'ws-acme',
        project_id: project?.id ?? 'prj-gone',
        project_name: project?.name ?? 'Gone',
        environment_id: environmentId,
        environment_name: environment?.name ?? 'old',
        service_id: serviceId,
        service_name: serviceName,
        details: { status: 'up', source: instance?.source ?? null, domains: [], region: instance?.region ?? null, replicas: instance?.replicas ?? null, volumes: [] },
        synced_at: now(),
        ...row,
    });

    return { service, row: created };
}

export const fresh = async (row: RailwayService): Promise<RailwayService> => (await RailwayService.query().find(row.id))!;

/** The account page's deferred `account` prop, as the page loads it. */
export async function rwAccountPage(workspace: Workspace, integration: Integration, refresh = false): Promise<Row> {
    const owner = await ownerOf(workspace);
    const url = workspace.url('/integrations/' + integration.id);
    if (refresh) testClient().withHeaders({ 'X-ServerOS-Refresh': 'account' });
    try {
        return (await deferredOnly(owner, url, (await actingAs(owner).get(url)).assertOk())).account as Row;
    } finally {
        testClient().withoutHeader('X-ServerOS-Refresh');
    }
}

/** A partial reload of a service page asking for only these props, as the client asks for an optional one. */
export async function rwPartial(user: User, url: string, keys: string[]): Promise<Row> {
    const headers = { 'X-Inertia': 'true', 'X-Inertia-Partial-Component': 'workspace/ExternalServiceShow', 'X-Inertia-Partial-Data': keys.join(',') };
    try {
        return ((await actingAs(user).withHeaders(headers).get(url)).assertOk().inertiaPage() as { props: Row }).props;
    } finally {
        for (const header of Object.keys(headers)) testClient().withoutHeader(header);
    }
}
