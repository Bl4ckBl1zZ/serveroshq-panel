/**
 * The Railway props of a service imported from Railway (ExternalServiceController.show, built
 * by RailwayServicePage on the server), and what its actions and logs routes take and send
 * back (RailwayServiceController). Every prop is null for a service not imported from Railway.
 *
 *   railway             deferred                                RailwayOverview
 *   railwayDeployments  deferred, group 'railway-deployments'   RailwayDeployments
 *   railwayHistory      only on a partial reload asking for it  RailwayHistory
 *   railwayRange        the range `?range=` asked for           RailwayRange
 */
import type { RailwayDeployment as RailwayInventoryDeployment, RailwayServiceStatus } from '@/ui/components/integrations/railway';

export type RailwayRange = '1h' | '6h' | '24h' | '7d' | '30d';

export const RAILWAY_RANGES: RailwayRange[] = ['1h', '6h', '24h', '7d', '30d'];

/** What POST workspace.external-services.railway.action takes as `action`. */
export type RailwayAction = 'restart' | 'redeploy' | 'deploy_latest' | 'stop' | 'rollback' | 'cancel';

/** POST workspace.external-services.railway.action. `deployment_id` is required for rollback and cancel. Errors come back under `railway` (refusals and Railway's own words), `action` or `deployment_id`. */
export type RailwayActionBody = {
    action: RailwayAction;
    deployment_id?: string | null;
};

/** PUT workspace.external-services.railway.resources: at least one. vCPU 0.1 to 32, GB 0.1 to 32, replicas 1 to 50. Errors under the field, or `railway`. */
export type RailwayResourcesBody = {
    vcpus?: number | null;
    memory_gb?: number | null;
    replicas?: number | null;
};

export type RailwayVolume = {
    mountPath: string;
    sizeMb: number | null;
    usedMb: number | null;
};

/** What the last sync saw (`railway_services.details`). Rows imported before a sync have no `volumes`. */
export type RailwayDetails = {
    status: RailwayServiceStatus;
    deployment: RailwayInventoryDeployment | null;
    source: { image: string | null; repo: string | null } | null;
    domains: string[];
    region: string | null;
    replicas: number | null;
    dashboard: string;
    volumes?: RailwayVolume[];
};

/** CPU in vCPUs, memory and disk in GB, network in GB per sample; null where Railway had none. */
export type RailwayReading = {
    cpu: number | null;
    cpuLimit: number | null;
    memoryGb: number | null;
    memoryLimitGb: number | null;
    diskGb: number | null;
    networkRxGb: number | null;
    networkTxGb: number | null;
};

/** The newest reading the sync kept, and when the newest of its values was taken. */
export type RailwayLatest = RailwayReading & { at: string | null };

export type RailwayPoint = RailwayReading & {
    /** Unix seconds. */
    ts: number;
};

export type RailwayPeriod = { start: string; end: string };

export type RailwayCost = {
    /** Dollars this billing period, or null when it couldn't be told apart from another imported service's. */
    amount: number | null;
    at: string;
    period: RailwayPeriod | null;
};

/** The CPU (vCPU) and memory (GB) each replica may use, and whether they're set for this service rather than the plan's. */
export type RailwayLimits = {
    vcpus: number | null;
    memoryGb: number | null;
    override: boolean;
};

export type RailwayOverview = {
    project: { id: string; name: string };
    environment: { id: string; name: string };
    service: { id: string; name: string };
    /** The service in Railway's dashboard. */
    dashboard: string;
    integration: { id: number; label: string; href: string; failing: boolean } | null;
    details: Partial<RailwayDetails> | null;
    metrics: RailwayLatest | null;
    cost: RailwayCost | null;
    syncedAt: string | null;
    syncError: string | null;
    /** Null when Railway couldn't be read; limitsError says why. */
    limits: RailwayLimits | null;
    limitsError: string | null;
    can: { manage: boolean };
};

export type RailwayDeploymentRow = {
    id: string;
    /** Railway's status: SUCCESS, BUILDING, CRASHED, ... */
    status: string;
    state: RailwayServiceStatus;
    createdAt: string;
    commit: { hash: string; message: string | null } | null;
    canRollback: boolean;
    /** Queued or building, so it can be cancelled. */
    canCancel: boolean;
    stopped: boolean;
    /** The deployment the service runs now (restart and stop act on it). */
    current: boolean;
};

export type RailwayDeployments = {
    /** Newest first, at most ten. */
    list: RailwayDeploymentRow[];
    error: string | null;
};

export type RailwayHistory = {
    range: RailwayRange;
    /** Oldest first. */
    points: RailwayPoint[];
    error: string | null;
};

export type RailwayLogKind = 'build' | 'deploy';

export type RailwayLogLine = {
    timestamp: string;
    /** Without colours or other escape codes. */
    message: string;
    severity: string | null;
};

/** GET workspace.external-services.railway.logs?kind=build|deploy: 200 with the last 300 lines, oldest first, or 422 `{ error }`, or 404 for a deploy that isn't the service's. */
export type RailwayLogs = {
    kind: RailwayLogKind;
    deploymentId: string;
    lines: RailwayLogLine[];
};

export type RailwayLogsError = { error: string };

/** The props ExternalServiceShow gets for Railway. Deferred and optional ones are missing until loaded. */
export type RailwayPageProps = {
    railway?: RailwayOverview | null;
    railwayDeployments?: RailwayDeployments | null;
    railwayHistory?: RailwayHistory | null;
    railwayRange: RailwayRange | null;
};
