/**
 * What the page of a service imported from Railway shows about it there
 * (ExternalServiceController.show): where it is and what the last sync saw (overview(), from
 * the database only, so the page can poll it without asking Railway), its limits (limits()),
 * its newest deployments (deployments()) and its metrics over a range (history()). A Railway
 * failure lands in the prop's error rather than failing the page, and an account Railway
 * stopped taking isn't asked at all. The UI's types are in
 * src/ui/components/externalServices/railway.ts.
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Integration } from '@/server/models/Integration';
import type { RailwayService } from '@/server/models/RailwayService';
import type { Workspace } from '@/server/models/Workspace';
import { IntegrationFailed } from '../IntegrationFailed';
import { RailwayActions, type RailwayDeployment, type RailwayLimits } from './RailwayActions';
import { RailwayInventory } from './RailwayInventory';
import { RailwayMetrics, type RailwayHistory, type RailwayLatest, type RailwayRange } from './RailwayMetrics';
import type { RailwayDetails, RailwayServiceCost } from './RailwaySync';

export interface RailwayOverview {
    project: { id: string; name: string };
    environment: { id: string; name: string };
    service: { id: string; name: string };
    /** The service in Railway's dashboard. */
    dashboard: string;
    integration: { id: number; label: string; href: string; failing: boolean } | null;
    details: Partial<RailwayDetails> | null;
    metrics: RailwayLatest | null;
    cost: RailwayServiceCost | null;
    syncedAt: string | null;
    syncError: string | null;
    can: { manage: boolean };
}

/** The `railwayLimits` prop: null `limits` when Railway couldn't be read, and why. */
export interface RailwayLimitsProp {
    limits: RailwayLimits | null;
    error: string | null;
}

export interface RailwayDeploymentRow {
    id: string;
    status: string;
    state: RailwayDeployment['state'];
    createdAt: string;
    commit: { hash: string; message: string | null } | null;
    canRollback: boolean;
    canCancel: boolean;
    stopped: boolean;
    /** The deployment the service runs now. */
    current: boolean;
}

export interface RailwayDeployments {
    list: RailwayDeploymentRow[];
    error: string | null;
}

export interface RailwayHistoryProp extends RailwayHistory {
    error: string | null;
}

export const RailwayServicePage = {
    DEFAULT_RANGE: '24h' as RailwayRange,

    /** The range asked for, or the default when it isn't one RailwayMetrics knows. */
    range(value: unknown): RailwayRange {
        return RailwayMetrics.isRange(value) ? value : RailwayServicePage.DEFAULT_RANGE;
    },

    async overview(workspace: Workspace, row: RailwayService): Promise<RailwayOverview> {
        const integration = await row.related<Integration | null>('integration');
        const details = row.details as Partial<RailwayDetails> | null;

        return {
            project: { id: row.project_id, name: row.project_name },
            environment: { id: row.environment_id, name: row.environment_name },
            service: { id: row.service_id, name: row.service_name },
            dashboard: typeof details?.dashboard === 'string' && details.dashboard !== '' ? details.dashboard : RailwayInventory.serviceUrl(row.project_id, row.service_id, row.environment_id),
            integration:
                integration === null
                    ? null
                    : { id: integration.id, label: integration.label, href: workspace.url('/integrations/' + integration.id), failing: integration.status === Integration.FAILING },
            details,
            metrics: (row.metrics as RailwayLatest | null) ?? null,
            cost: (row.cost as RailwayServiceCost | null) ?? null,
            syncedAt: row.synced_at?.toIso8601String() ?? null,
            syncError: row.sync_error,
            can: { manage: await Gate.allows('manageMachines', workspace) },
        };
    },

    /** The CPU and memory each replica may use (kept ten minutes, forgotten after a resize). */
    async limits(row: RailwayService): Promise<RailwayLimitsProp> {
        try {
            return { limits: await RailwayActions.make().limits(row), error: null };
        } catch (e) {
            return { limits: null, error: failure(e) };
        }
    },

    async deployments(row: RailwayService): Promise<RailwayDeployments> {
        let list: RailwayDeployment[];
        try {
            list = await RailwayActions.make().deployments(row);
        } catch (e) {
            return { list: [], error: failure(e) };
        }
        const current = RailwayActions.current(list);

        return {
            list: list.map((deployment) => ({
                id: deployment.id,
                status: deployment.status,
                state: deployment.state,
                createdAt: deployment.createdAt,
                commit: deployment.commit,
                canRollback: deployment.canRollback,
                canCancel: RailwayActions.cancellable(deployment),
                stopped: deployment.stopped,
                current: deployment.id === current?.id,
            })),
            error: null,
        };
    },

    async history(row: RailwayService, range: RailwayRange): Promise<RailwayHistoryProp> {
        try {
            const integration = await RailwayActions.integrationOf(row);

            return { ...(await RailwayMetrics.make().history(integration, row, range)), error: null };
        } catch (e) {
            return { range, points: [], error: failure(e) };
        }
    },
};

/** What a Railway read failed with, in words; anything else is thrown. */
function failure(e: unknown): string {
    if (e instanceof IntegrationFailed) return e.message;
    if (e instanceof ValidationException) return Object.values(e.errors).flat()[0] ?? __(':provider stopped taking this token. Connect it again first.', { provider: 'Railway' });
    throw e;
}
