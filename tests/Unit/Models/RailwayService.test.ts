/** RailwayService: Railway's ids for an external service imported from Railway, and what Railway last said about it. */
import { describe, expect, it } from 'vitest';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { ExternalService, Integration, RailwayService, type Workspace } from '@/server/models';
import { WorkspaceFactory } from '@tests/factories';

async function imported(): Promise<{ workspace: Workspace; integration: Integration; service: ExternalService; railway: RailwayService }> {
    const workspace = await WorkspaceFactory.new().create();
    const integration = await Integration.forceCreate({ workspace_id: workspace.id, provider: 'railway', label: 'Railway', credentials: { token: 't' }, fingerprint: 'f' });
    const service = await ExternalService.forceCreate({ workspace_id: workspace.id, integration_id: integration.id, name: 'web', kind: 'app', provider: 'Railway', logo: 'railway' });
    const railway = await RailwayService.forceCreate({
        workspace_id: workspace.id,
        integration_id: integration.id,
        external_service_id: service.id,
        project_id: 'prj_1',
        project_name: 'Shop',
        environment_id: 'env_1',
        environment_name: 'production',
        service_id: 'svc_1',
        service_name: 'web',
        details: { status: 'up', region: 'us-west2', replicas: 2, domains: ['web.up.railway.app'] },
        metrics: { cpu: 0.25, memoryMb: 312 },
        cost: { amount: 1.5, currency: 'USD' },
        synced_at: now(),
    });

    return { workspace, integration, service, railway };
}

describe('RailwayService', () => {
    it('keeps what Railway said as arrays and the sync time as a date, and reaches its service, integration and workspace', async () => {
        const { workspace, integration, service, railway } = await imported();

        const fresh = (await railway.fresh())!;
        expect(fresh.details).toEqual({ status: 'up', region: 'us-west2', replicas: 2, domains: ['web.up.railway.app'] });
        expect(fresh.metrics).toEqual({ cpu: 0.25, memoryMb: 312 });
        expect(fresh.cost).toEqual({ amount: 1.5, currency: 'USD' });
        expect(fresh.synced_at).toBeInstanceOf(Carbon);
        expect(fresh.railway_workspace_id).toBeNull();
        expect(fresh.sync_error).toBeNull();

        expect((await fresh.related<ExternalService>('externalService')).id).toBe(service.id);
        expect((await fresh.related<Integration>('integration')).id).toBe(integration.id);
        expect((await fresh.related<Workspace>('workspace')).id).toBe(workspace.id);
        expect((await service.related<RailwayService | null>('railway'))?.id).toBe(railway.id);
        expect((await integration.related<RailwayService[]>('railwayServices')).map((r) => r.id)).toEqual([railway.id]);
    });

    it('is one row per external service, and one per service in an environment of an account', async () => {
        const { workspace, integration, service } = await imported();
        const other = await ExternalService.forceCreate({ workspace_id: workspace.id, integration_id: integration.id, name: 'web staging', kind: 'app' });
        const row = { workspace_id: workspace.id, integration_id: integration.id, project_id: 'prj_1', project_name: 'Shop', environment_name: 'staging', service_name: 'web' };

        await expect(RailwayService.forceCreate({ ...row, external_service_id: service.id, environment_id: 'env_2', service_id: 'svc_1' })).rejects.toThrow(/UNIQUE/);
        await expect(RailwayService.forceCreate({ ...row, external_service_id: other.id, environment_id: 'env_1', service_id: 'svc_1' })).rejects.toThrow(/UNIQUE/);
        await RailwayService.forceCreate({ ...row, external_service_id: other.id, environment_id: 'env_2', service_id: 'svc_1' });
        expect(await RailwayService.query().count()).toBe(2);
    });

    it('goes with its external service', async () => {
        const { service } = await imported();

        await service.delete();

        expect(await RailwayService.query().count()).toBe(0);
    });

    it('goes with its integration, which leaves the external service without one', async () => {
        const { integration, service } = await imported();

        await integration.delete();

        expect(await RailwayService.query().count()).toBe(0);
        const left = (await service.fresh())!;
        expect(left.integration_id).toBeNull();
        expect(left.source()).toBe('placeholder');
    });
});
