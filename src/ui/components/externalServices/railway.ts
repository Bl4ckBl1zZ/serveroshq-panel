/**
 * The Railway props of a service imported from Railway (ExternalServiceController.show, built
 * by RailwayServicePage on the server), and what its actions and logs routes take and send
 * back (RailwayServiceController). Every prop is null for a service not imported from Railway.
 *
 *   railway             deferred, the database only             RailwayOverview
 *   railwayDeployments  deferred, group 'railway-deployments'   RailwayDeployments
 *   railwayLimits       deferred, group 'railway-limits'        RailwayLimitsProp
 *   railwayHistory      only on a partial reload asking for it  RailwayHistory
 *   railwayRange        the range `?range=` asked for           RailwayRange
 *
 * Railway allows 100 requests an hour on Free and 1,000 on Hobby, so the page polls only what
 * costs none (`service` and `railway`), the deployments only while something deploys, never the
 * limits, and the short ranges' charts at most every five minutes.
 */
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import { vcpus } from '@/ui/components/externalServices/externalServices';
import type { RailwayDeployment as RailwayInventoryDeployment, RailwayRunning, RailwayServiceStatus } from '@/ui/components/integrations/railway';
import { bytesLabel } from '@/ui/components/machines/machineFormat';
import { describe } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';

export type RailwayRange = '1h' | '6h' | '24h' | '7d' | '30d';

export const RAILWAY_RANGES: RailwayRange[] = ['1h', '6h', '24h', '7d', '30d'];

/** The range the server uses when `?range=` names none. */
export const RAILWAY_DEFAULT_RANGE: RailwayRange = '24h';

/** What POST workspace.external-services.railway.action takes as `action`. */
export type RailwayAction = 'restart' | 'redeploy' | 'deploy_latest' | 'stop' | 'rollback' | 'cancel';

/** POST workspace.external-services.railway.action. `deployment_id` is required for rollback and cancel. Errors come back under `railway` (refusals and Railway's own words), `action` or `deployment_id`. */
export type RailwayActionBody = {
    action: RailwayAction;
    deployment_id?: string | null;
};

/** What a size change accepts, as RailwayActions.BOUNDS on the server. Railway's plans allow less and say so themselves. */
export const RAILWAY_BOUNDS = { vcpus: [0.1, 32], memoryGb: [0.1, 32], replicas: [1, 50] } as const;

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
    /** The newest deployment made. */
    deployment: RailwayInventoryDeployment | null;
    /** The deployment running now, which a newer one that failed or was cancelled doesn't replace. */
    running?: RailwayRunning | null;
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
    can: { manage: boolean };
};

/** The `railwayLimits` prop: `limits` is null when Railway couldn't be read, and `error` says why. */
export type RailwayLimitsProp = {
    limits: RailwayLimits | null;
    error: string | null;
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
    railwayLimits?: RailwayLimitsProp | null;
    railwayHistory?: RailwayHistory | null;
    railwayRange: RailwayRange | null;
};

/** How often the page polls while something deploys, in ms. */
export const RAILWAY_POLL_DEPLOYING = 10_000;

/** ...and otherwise. The sync writes every five minutes, and a deploy started elsewhere shows by then. */
export const RAILWAY_POLL_IDLE = 60_000;

/** How often the usage charts are read again, for the ranges that move that fast. */
export const RAILWAY_HISTORY_EVERY = 300_000;

type DeploymentStates = { list: Pick<RailwayDeploymentRow, 'state'>[] };

/** Whether the service or one of its deployments is on its way somewhere. */
export function railwayDeploying(overview: Pick<RailwayOverview, 'details'> | null | undefined, deployments: DeploymentStates | null | undefined): boolean {
    return overview?.details?.status === 'pending' || (deployments?.list ?? []).some((deployment) => deployment.state === 'pending');
}

export function railwayPollEvery(overview: Pick<RailwayOverview, 'details'> | null | undefined, deployments: DeploymentStates | null | undefined): number {
    return railwayDeploying(overview, deployments) ? RAILWAY_POLL_DEPLOYING : RAILWAY_POLL_IDLE;
}

/** What a poll reloads: what the last sync saw (no Railway request), and the deployments only while something deploys. */
export function railwayPollProps(overview: Pick<RailwayOverview, 'details'> | null | undefined, deployments: DeploymentStates | null | undefined): string[] {
    return railwayDeploying(overview, deployments) ? ['service', 'railway', 'railwayDeployments'] : ['service', 'railway'];
}

/** Only the short ranges change enough in a minute to read them again. */
export function railwayHistoryRefreshes(range: RailwayRange): boolean {
    return range === '1h' || range === '6h';
}

export function railwayRangeLabel(range: RailwayRange): string {
    switch (range) {
        case '1h':
            return trans('last hour');
        case '6h':
            return trans('last 6 hours');
        case '24h':
            return trans('last 24 hours');
        case '7d':
            return trans('last 7 days');
        case '30d':
            return trans('last 30 days');
    }
}

/** Each point of the network chart is what went in or out over one sample, at the rate Railway's dashboard uses for the range (RailwayMetrics.RANGES). */
export function railwayNetworkTitle(range: RailwayRange): string {
    switch (range) {
        case '1h':
            return trans('Network per 30 seconds');
        case '6h':
            return trans('Network per minute');
        case '24h':
            return trans('Network per 4 minutes');
        case '7d':
            return trans('Network per hour');
        case '30d':
            return trans('Network per 4 hours');
    }
}

/** A deployment's state as a badge. A pending one is deploying; a stopped or replaced one is stopped. */
export function railwayDeploymentBadge(state: RailwayServiceStatus): { status: DashStatus; label: string } {
    switch (state) {
        case 'up':
            return { status: 'live', label: trans('Up') };
        case 'down':
            return { status: 'down', label: trans('Down') };
        case 'pending':
            return { status: 'deploying', label: trans('Deploying') };
        case 'paused':
            return { status: 'stopped', label: trans('Stopped') };
        default:
            return { status: 'stopped', label: trans('Unknown') };
    }
}

/** Railway's own word for a deployment's status, as a word rather than a constant: SUCCESS is Success, NEEDS_APPROVAL Needs approval. */
export function railwayStatusWord(status: string): string {
    const words = status.trim().toLowerCase().replace(/_+/g, ' ');

    return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The CPU and memory each replica may use, Railway's default when the service sets none, or null when that isn't known. */
export function railwaySizeLabel(limits: RailwayLimits | null | undefined): string | null {
    if (!limits) return null;
    if (limits.vcpus === null && limits.memoryGb === null) return limits.override ? null : trans('Railway’s default');

    return [limits.vcpus === null ? '–' : trans(':count vCPU', { count: vcpus(limits.vcpus) }), limits.memoryGb === null ? '–' : railwayGbLabel(limits.memoryGb)].join(' · ');
}

const GB = 1024 ** 3;

/** Railway's GB (units of 1024³ bytes, as ExternalServices.railwayUsage() counts them) in bytes. */
export function railwayBytes(gb: number | null): number | null {
    return gb === null ? null : gb * GB;
}

/** Railway's MB in bytes. Railway counts a thousand of them to its GB (a 5000 MB volume is its 5 GB), so they read as its dashboard has them. */
export function railwayMbBytes(mb: number | null): number | null {
    return mb === null ? null : (mb / 1000) * GB;
}

/** GB as the panel shows sizes: 512 MB, 4 GB. */
export function railwayGbLabel(gb: number): string {
    return bytesLabel(gb * GB);
}

/** What the resize form holds: its fields as typed. */
export type RailwaySizeForm = { vcpus: string; memoryGb: string; replicas: string };

/** What the service has now, to compare with. Null where it isn't known. */
export type RailwaySizeNow = { vcpus: number | null; memoryGb: number | null; replicas: number | null };

/** A typed number, a decimal comma taken as a point; null when the field is empty or isn't a number. */
export function railwayNumber(value: string): number | null {
    const text = value.trim().replace(',', '.');
    if (text === '') return null;
    const number = Number(text);

    return Number.isFinite(number) ? number : null;
}

/** What PUT resources gets from the form: only the fields that changed. An empty field is left as it is. */
export function railwayResizeBody(form: RailwaySizeForm, now: RailwaySizeNow): RailwayResourcesBody {
    const body: RailwayResourcesBody = {};
    const changed = (value: number | null, had: number | null): value is number => value !== null && (had === null || Math.abs(value - had) >= 0.001);
    const cpu = railwayNumber(form.vcpus);
    const memory = railwayNumber(form.memoryGb);
    const replicas = railwayNumber(form.replicas);
    if (changed(cpu, now.vcpus)) body.vcpus = cpu;
    if (changed(memory, now.memoryGb)) body.memory_gb = memory;
    if (changed(replicas, now.replicas)) body.replicas = replicas;

    return body;
}

/** A volume's use in bytes and its share of its size; null where Railway didn't say. */
export function railwayVolumeUse(volume: RailwayVolume): { used: number | null; size: number | null; percent: number | null } {
    const used = railwayMbBytes(volume.usedMb);
    const size = volume.sizeMb === null || volume.sizeMb <= 0 ? null : railwayMbBytes(volume.sizeMb);

    return { used, size, percent: used === null || size === null ? null : Math.min(100, (used / size) * 100) };
}

/** A domain as a link: Railway lists them without a scheme. */
export function railwayDomainHref(domain: string): string {
    return /^https?:\/\//i.test(domain) ? domain : `https://${domain}`;
}

export type RailwayLogTone = 'error' | 'warn' | 'info' | 'debug';

/** How a log line is coloured, from the severity Railway gave it. */
export function railwayLogTone(severity: string | null): RailwayLogTone {
    switch ((severity ?? '').toLowerCase()) {
        case 'error':
        case 'err':
        case 'fatal':
        case 'critical':
        case 'crit':
        case 'alert':
        case 'emerg':
            return 'error';
        case 'warn':
        case 'warning':
            return 'warn';
        case 'debug':
        case 'trace':
            return 'debug';
        default:
            return 'info';
    }
}

/** Railway statuses whose build log says more than the deploy log: still building, or a build that failed. */
const BUILD_FIRST = ['QUEUED', 'WAITING', 'INITIALIZING', 'BUILDING', 'FAILED'];

/** The log the logs dialog opens on for a deployment. */
export function railwayLogKindFor(deployment: Pick<RailwayDeploymentRow, 'status'>): RailwayLogKind {
    return BUILD_FIRST.includes(deployment.status.toUpperCase()) ? 'build' : 'deploy';
}

/** Why a log couldn't be read, in words: Railway's own (422), a deploy that isn't the service's (404), too many reads (429), or the panel's. */
export function railwayLogsError(status: number, body: unknown): string {
    if (status === 404) return trans('Railway doesn’t list that deploy for this service any more. Refresh the page and try again.');

    return describe(status, body);
}
