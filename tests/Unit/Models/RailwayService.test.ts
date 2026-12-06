/** RailwayService: Railway's ids for an external service imported from Railway, and what Railway last said about it. */
import { expect, test } from 'vitest';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { ExternalService, Integration, RailwayService, type Workspace } from '@/server/models';
import { WorkspaceFactory } from '@tests/factories';

async function imported() {
    const workspace = await WorkspaceFactory.new().create();
    const integration = await Integration.forceCreate({ workspace_id: workspace.id, provider: 'railway', label: 'Railway', credentials: { token: 't' }, fingerprint: 'f' });
    const service = await ExternalService.forceCreate({ workspace_id: workspace.id, integration_id: integration.id, name: 'web', kind: 'app', provider: 'Railway', logo: 'railway' });
    const row = { workspace_id: workspace.id, integration_id: integration.id, project_id: 'prj-shop', project_name: 'shop', environment_name: 'production', service_name: 'web' };
    const railway = await RailwayService.forceCreate({
        ...row,
        external_service_id: service.id,
        environment_id: 'env-shop-prod',
        service_id: 'svc-web',
        details: { status: 'up', domains: ['web.up.railway.app'] },
        metrics: { cpu: 0.25 },
        cost: { amount: 1.5 },
        synced_at: now(),
    });

    return { workspace, integration, service, railway, row };
}

test('keeps what Railway said as arrays and the sync time as a date, reaches its service, integration and workspace, and goes with its service', async () => {
    const { workspace, integration, service, railway } = await imported();

    const fresh = (await railway.fresh())!;
    expect([fresh.details, fresh.metrics, fresh.cost, fresh.railway_workspace_id, fresh.sync_error]).toEqual([{ status: 'up', domains: ['web.up.railway.app'] }, { cpu: 0.25 }, { amount: 1.5 }, null, null]);
    expect(fresh.synced_at).toBeInstanceOf(Carbon);
    expect((await fresh.related<ExternalService>('externalService')).id).toBe(service.id);
    expect((await fresh.related<Integration>('integration')).id).toBe(integration.id);
    expect((await fresh.related<Workspace>('workspace')).id).toBe(workspace.id);
    expect((await service.related<RailwayService | null>('railway'))?.id).toBe(railway.id);
    expect((await integration.related<RailwayService[]>('railwayServices')).map((r) => r.id)).toEqual([railway.id]);

    await service.delete();
    expect(await RailwayService.query().count()).toBe(0);
});

test('is one row per external service, and one per service in an environment of an account', async () => {
    const { workspace, integration, service, row } = await imported();
    const other = await ExternalService.forceCreate({ workspace_id: workspace.id, integration_id: integration.id, name: 'web staging', kind: 'app' });

    await expect(RailwayService.forceCreate({ ...row, external_service_id: service.id, environment_id: 'env-shop-staging', service_id: 'svc-web' })).rejects.toThrow(/UNIQUE/);
    await expect(RailwayService.forceCreate({ ...row, external_service_id: other.id, environment_id: 'env-shop-prod', service_id: 'svc-web' })).rejects.toThrow(/UNIQUE/);
    await RailwayService.forceCreate({ ...row, external_service_id: other.id, environment_id: 'env-shop-staging', service_id: 'svc-web' });
    expect(await RailwayService.query().count()).toBe(2);
});
