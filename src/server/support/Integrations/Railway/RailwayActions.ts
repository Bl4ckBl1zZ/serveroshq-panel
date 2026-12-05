/**
 * What the panel can ask Railway to do with a service imported from it: restart, redeploy,
 * deploy the latest commit, stop, roll back or cancel a deploy (run()), and change its CPU,
 * memory and replicas (resize()). Also what the service page reads: its newest deployments,
 * a deployment's build or runtime log, and its limits.
 *
 * Every action reads the deployments fresh first (the sync's copy can be five minutes old),
 * so it acts on what runs now, and a deployment named by id has to be one of this service's
 * in this environment. Mutations go through RailwayClient.mutate(), which never sends one
 * twice. After a change the service is marked pending when a deploy starts (merged into the
 * row as it is now, mergeDetails()), and that row is read again a little later
 * (RefreshRailwayService) so it catches up. A refusal is told apart from a revoked token
 * (RailwayToken).
 *
 * Limit and replica changes are kept by Railway but only reach the containers on the next
 * deploy, so resize() redeploys a service that's running. One that's stopped or never ran
 * takes them at its next deploy.
 *
 * What the service page reads is kept to spare Railway's hourly allowance: the deployments
 * for 30 seconds while one is on its way and five minutes otherwise, the limits for ten
 * minutes. Each is forgotten after a change that moves it.
 *
 *   await RailwayActions.make().run(row, 'restart');
 *   await RailwayActions.make().resize(row, { vcpus: 2, memoryGb: 4 });
 *   (await RailwayActions.make().deployments(row))[0].status   // 'SUCCESS'
 */
import { RefreshRailwayService } from '@/server/jobs/RefreshRailwayService';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import type { ExternalService } from '@/server/models/ExternalService';
import { Integration } from '@/server/models/Integration';
import { RailwayService } from '@/server/models/RailwayService';
import { isRow, type Row, row as asRow, rows } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbSubstr } from '../php';
import { RailwayClient } from './RailwayClient';
import {
    RailwayBuildLogs,
    RailwayCancelDeployment,
    RailwayDeployLatest,
    RailwayDeploymentLogs,
    RailwayDeployments,
    RailwayLimits as LimitsQuery,
    RailwayRedeployService,
    RailwayRestartDeployment,
    RailwayRollbackDeployment,
    RailwaySetLimits,
    RailwaySetReplicas,
    RailwayStopDeployment,
} from './RailwayQueries';
import type { RailwaySizeParts } from './RailwaySize';
import { type RailwayServiceStatus, RailwayStatus } from './RailwayStatus';
import { RailwayToken } from './RailwayToken';

export const RAILWAY_ACTIONS = ['restart', 'redeploy', 'deploy_latest', 'stop', 'rollback', 'cancel'] as const;

export type RailwayAction = (typeof RAILWAY_ACTIONS)[number];

export type RailwayLogKind = 'build' | 'deploy';

/** One of the service's deployments, as kept for DEPLOYMENTS_TTL seconds (plain arrays). */
export interface RailwayDeployment {
    id: string;
    status: string;
    /** The panel's word for it (RailwayStatus). */
    state: RailwayServiceStatus;
    createdAt: string;
    statusUpdatedAt: string | null;
    canRedeploy: boolean;
    canRollback: boolean;
    stopped: boolean;
    commit: { hash: string; message: string | null } | null;
}

/** The CPU (vCPUs) and memory (GB) each replica may use, null where Railway didn't say, and whether they're set for the service rather than the plan's. */
export interface RailwayLimits {
    vcpus: number | null;
    memoryGb: number | null;
    override: boolean;
}

/** A size asked for or had: any of CPU, memory and replicas. */
export type RailwaySize = RailwaySizeParts;

export interface RailwayResized {
    /** What it had, for the keys asked for (null where it wasn't known). */
    from: RailwaySize;
    /** What Railway took. Missing keys didn't change. */
    to: RailwaySize;
    /** Whether a deploy was started to apply it. */
    redeployed: boolean;
    /** Why a later step failed after Railway took the earlier ones, or null. */
    error: string | null;
}

export interface RailwayLogLine {
    timestamp: string;
    message: string;
    severity: string | null;
}

/** Statuses of a deployment that can still be cancelled. */
const CANCELLABLE = ['QUEUED', 'WAITING', 'INITIALIZING', 'BUILDING'];

/** Actions that start a deploy, after which the service shows pending until the sync says otherwise. */
const DEPLOYS: readonly RailwayAction[] = ['restart', 'redeploy', 'deploy_latest', 'rollback'];

const GB = 1024 ** 3;

// Escape sequences (CSI, OSC, the two-character ones) and other control characters but tabs and newlines.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]|\x9b[0-?]*[ -/]*[@-~]|[\x00-\x08\x0b-\x1f\x7f]/g;

export class RailwayActions {
    static readonly KEY = 'App\\Support\\Integrations\\Railway\\RailwayActions';

    /** Seconds the deployments are kept while none is on its way. */
    static readonly DEPLOYMENTS_TTL = 300;

    /** ...and while one is (queued, building, deploying). */
    static readonly DEPLOYMENTS_PENDING_TTL = 30;

    /** Seconds the limits are kept. */
    static readonly LIMITS_TTL = 600;

    /** Lines of a log read at once. */
    static readonly LOG_LINES = 300;

    /** Characters kept of a log line. */
    static readonly LINE_LENGTH = 4000;

    /** Seconds before the service is read again after a change (RefreshRailwayService). */
    static readonly SYNC_AFTER = 20;

    /** What a resize accepts. Railway's plans allow less (Free 1 vCPU and 0.5 GB, Hobby 8 and 8, Pro 24 and 24 a replica) and say so themselves. */
    static readonly BOUNDS = { vcpus: [0.1, 32], memoryGb: [0.1, 32], replicas: [1, 50] } as const;

    static make(): RailwayActions {
        return app.bound(RailwayActions.KEY) ? app.make<RailwayActions>(RailwayActions.KEY) : new RailwayActions();
    }

    static isAction(value: unknown): value is RailwayAction {
        return typeof value === 'string' && (RAILWAY_ACTIONS as readonly string[]).includes(value);
    }

    static deploymentsKey(row: RailwayService): string {
        return `integrations:${row.integration_id}:railway-deployments:${row.id}`;
    }

    static limitsKey(row: RailwayService): string {
        return `integrations:${row.integration_id}:railway-limits:${row.id}`;
    }

    /** The deployment the service runs now: the newest that has (or had) a container, stopped or not. Null when there's none. */
    static current(deployments: RailwayDeployment[]): RailwayDeployment | null {
        return deployments.find((deployment) => RailwayStatus.RUNNING.includes(deployment.status)) ?? null;
    }

    /**
     * Merges `changes` into the row's `details` as they are in the database now, never a copy
     * read earlier (a sync may have written since), and keeps `row` in step. A row deleted
     * meanwhile is left alone.
     */
    static async mergeDetails(row: RailwayService, changes: Row): Promise<void> {
        const current = await RailwayService.query().find(row.id);
        if (current === null) return;
        const details = { ...(current.details ?? {}), ...changes };
        await current.forceFill({ details }).save();
        row.forceFill({ details, updated_at: current.updated_at });
        row.syncOriginal();
    }

    /** Reads the row again a little after a change, so its status and deployment catch up. */
    static async refreshSoon(row: RailwayService): Promise<void> {
        await RefreshRailwayService.dispatch(row.id).delay(now().addSeconds(RailwayActions.SYNC_AFTER));
    }

    static cancellable(deployment: RailwayDeployment): boolean {
        return CANCELLABLE.includes(deployment.status);
    }

    /** The account the row was imported with, when it's still connected and Railway still takes its token. @throws ValidationException */
    static async integrationOf(row: RailwayService): Promise<Integration> {
        const integration = await row.related<Integration | null>('integration');
        if (integration === null || integration.status === Integration.FAILING) {
            throw ValidationException.withMessages({ railway: __(':provider stopped taking this token. Connect it again first.', { provider: 'Railway' }) });
        }

        return integration;
    }

    /**
     * Asks Railway to do `action` with the service. `deploymentId` is the deployment to roll back
     * to or cancel. Refusals (nothing running, a deployment that isn't the service's) are a
     * ValidationException under `railway`. Returns the deployment it acted on, or null.
     *
     * @throws ValidationException
     * @throws IntegrationFailed
     */
    async run(row: RailwayService, action: RailwayAction, deploymentId: string | null = null): Promise<RailwayDeployment | null> {
        const integration = await RailwayActions.integrationOf(row);
        const client = new RailwayClient(integration.credential('token'));
        const name = await nameOf(row);
        const list = await this.deployments(row, true);
        const refuse = (message: string): never => {
            throw ValidationException.withMessages({ railway: message });
        };
        const ids = { serviceId: row.service_id, environmentId: row.environment_id };
        let target: RailwayDeployment | null = null;

        switch (action) {
            case 'restart':
            case 'stop': {
                target = RailwayActions.current(list);
                if (target === null) refuse(__(':name has no running deployment at Railway.', { name }));
                if (target!.stopped) refuse(action === 'restart' ? __(':name is stopped. Redeploy it to start it again.', { name }) : __(':name is stopped already.', { name }));
                await mutate(integration, client, action === 'restart' ? RailwayRestartDeployment : RailwayStopDeployment, { id: target!.id });
                break;
            }
            case 'redeploy':
                if (list.length === 0) refuse(__(':name hasn’t been deployed at Railway yet. Deploy the latest commit instead.', { name }));
                await mutate(integration, client, RailwayRedeployService, ids);
                break;
            case 'deploy_latest':
                await mutate(integration, client, RailwayDeployLatest, ids);
                break;
            case 'rollback':
            case 'cancel': {
                target = list.find((deployment) => deployment.id === deploymentId) ?? null;
                if (target === null) refuse(__('Railway doesn’t list that deploy for :name. Refresh and try again.', { name }));
                if (action === 'rollback' && !target!.canRollback) refuse(__('Railway can’t roll :name back to that deploy. It may be older than your plan keeps.', { name }));
                if (action === 'cancel' && !RailwayActions.cancellable(target!)) refuse(__('That deploy of :name isn’t queued or building any more.', { name }));
                await mutate(integration, client, action === 'rollback' ? RailwayRollbackDeployment : RailwayCancelDeployment, { id: target!.id });
                break;
            }
        }

        const status: RailwayServiceStatus | null = DEPLOYS.includes(action) ? 'pending' : action === 'stop' ? 'paused' : null;
        await this.changed(row, status);

        return target;
    }

    /**
     * Sets the CPU and memory each replica may use and how many replicas run (any of them), then
     * redeploys the service when it's running so the change applies. A service with a volume
     * runs one replica. When Railway turns down the first change nothing changed and it throws;
     * when it turns down a later one, the result says what went through and why the rest didn't.
     *
     * @throws ValidationException
     * @throws IntegrationFailed
     */
    async resize(row: RailwayService, size: RailwaySize): Promise<RailwayResized> {
        const integration = await RailwayActions.integrationOf(row);
        const client = new RailwayClient(integration.credential('token'));
        const name = await nameOf(row);
        const asked: RailwaySize = {};
        if (size.vcpus !== undefined && size.vcpus !== null) asked.vcpus = Math.round(size.vcpus * 100) / 100;
        if (size.memoryGb !== undefined && size.memoryGb !== null) asked.memoryGb = Math.round(size.memoryGb * 100) / 100;
        if (size.replicas !== undefined && size.replicas !== null) asked.replicas = Math.trunc(size.replicas);
        if (Object.keys(asked).length === 0) throw ValidationException.withMessages({ railway: __('Pick the CPU, memory or replicas to change.') });

        const details = (await RailwayService.query().find(row.id))?.details ?? row.details ?? {};
        if ((asked.replicas ?? 1) > 1 && Array.isArray(details.volumes) && details.volumes.length > 0) {
            throw ValidationException.withMessages({ replicas: __(':name has a volume, so Railway runs it as one replica.', { name }) });
        }

        let had: RailwayLimits | null = null;
        if (asked.vcpus !== undefined || asked.memoryGb !== undefined) {
            try {
                had = await this.limits(row);
            } catch (e) {
                if (!(e instanceof IntegrationFailed)) throw e;
            }
        }
        const from: RailwaySize = {};
        if (asked.vcpus !== undefined) from.vcpus = had?.vcpus ?? null;
        if (asked.memoryGb !== undefined) from.memoryGb = had?.memoryGb ?? null;
        if (asked.replicas !== undefined) from.replicas = typeof details.replicas === 'number' ? details.replicas : null;
        if ((Object.keys(asked) as (keyof RailwaySize)[]).every((key) => from[key] !== null && Math.abs(Number(from[key]) - Number(asked[key])) < 0.001)) {
            throw ValidationException.withMessages({ railway: __('That’s the size it has now.') });
        }

        const to: RailwaySize = {};
        let error: string | null = null;
        const step = async (work: () => Promise<void>): Promise<void> => {
            if (error !== null) return;
            try {
                await work();
            } catch (e) {
                // Nothing went through yet: nothing changed.
                if (!(e instanceof IntegrationFailed) || Object.keys(to).length === 0) throw e;
                error = e.message;
            }
        };

        if (asked.vcpus !== undefined || asked.memoryGb !== undefined) {
            await step(async () => {
                await mutate(integration, client, RailwaySetLimits, {
                    input: {
                        serviceId: row.service_id,
                        environmentId: row.environment_id,
                        ...(asked.vcpus !== undefined ? { vCPUs: asked.vcpus } : {}),
                        ...(asked.memoryGb !== undefined ? { memoryGB: asked.memoryGb } : {}),
                    },
                });
                if (asked.vcpus !== undefined) to.vcpus = asked.vcpus;
                if (asked.memoryGb !== undefined) to.memoryGb = asked.memoryGb;
            });
        }
        if (asked.replicas !== undefined) {
            await step(async () => {
                await mutate(integration, client, RailwaySetReplicas, { serviceId: row.service_id, environmentId: row.environment_id, numReplicas: asked.replicas });
                to.replicas = asked.replicas;
            });
        }

        let redeployed = false;
        await step(async () => {
            const running = RailwayActions.current(await this.deployments(row, true));
            if (running === null || running.stopped) return;
            await mutate(integration, client, RailwayRedeployService, { serviceId: row.service_id, environmentId: row.environment_id });
            redeployed = true;
        });

        await Cache.forget(RailwayActions.limitsKey(row));
        if (to.replicas !== undefined) await RailwayActions.mergeDetails(row, { replicas: to.replicas });
        await this.changed(row, redeployed ? 'pending' : null);

        return { from, to, redeployed, error };
    }

    /**
     * The service's newest deployments, newest first, from the cache unless `fresh`: kept
     * DEPLOYMENTS_PENDING_TTL seconds while one is on its way, else DEPLOYMENTS_TTL.
     *
     * @throws IntegrationFailed
     */
    async deployments(row: RailwayService, fresh = false): Promise<RailwayDeployment[]> {
        if (fresh) await Cache.forget(RailwayActions.deploymentsKey(row));
        const ttl = (list: RailwayDeployment[]): number =>
            list.some((deployment) => deployment.state === 'pending') ? RailwayActions.DEPLOYMENTS_PENDING_TTL : RailwayActions.DEPLOYMENTS_TTL;

        return Cache.remember<RailwayDeployment[]>(RailwayActions.deploymentsKey(row), ttl, async () => {
            const integration = await RailwayActions.integrationOf(row);
            const data = await new RailwayClient(integration.credential('token')).query(RailwayDeployments, {
                projectId: row.project_id,
                environmentId: row.environment_id,
                serviceId: row.service_id,
            });

            return rows(asRow(data.deployments).edges)
                .flatMap((edge) => (isRow(edge.node) ? [edge.node] : []))
                .filter((node) => (node.serviceId ?? row.service_id) === row.service_id && (node.environmentId ?? row.environment_id) === row.environment_id)
                .map((node) => deployment(node))
                .filter((node) => node.id !== '');
        });
    }

    /**
     * A deployment's build or runtime log, oldest line first, the last LOG_LINES lines, with
     * colours and other escape codes taken out. The deployment has to be one of the service's
     * (read again once when it isn't in the kept list). Null when it isn't.
     *
     * @throws ValidationException
     * @throws IntegrationFailed
     */
    async logs(row: RailwayService, deploymentId: string, kind: RailwayLogKind): Promise<RailwayLogLine[] | null> {
        const integration = await RailwayActions.integrationOf(row);
        const owns = (list: RailwayDeployment[]): boolean => list.some((deployment) => deployment.id === deploymentId);
        if (!owns(await this.deployments(row)) && !owns(await this.deployments(row, true))) return null;

        const data = await new RailwayClient(integration.credential('token')).query(kind === 'build' ? RailwayBuildLogs : RailwayDeploymentLogs, {
            deploymentId,
            limit: RailwayActions.LOG_LINES,
        });

        return rows(kind === 'build' ? data.buildLogs : data.deploymentLogs)
            .slice(-RailwayActions.LOG_LINES)
            .map((line) => ({
                timestamp: typeof line.timestamp === 'string' ? line.timestamp : '',
                message: mbSubstr(clean(line.message), 0, RailwayActions.LINE_LENGTH),
                severity: typeof line.severity === 'string' && line.severity !== '' ? clean(line.severity).toLowerCase() : null,
            }));
    }

    /** The CPU and memory each replica may use, kept LIMITS_TTL seconds. @throws ValidationException @throws IntegrationFailed */
    async limits(row: RailwayService): Promise<RailwayLimits> {
        return Cache.remember<RailwayLimits>(RailwayActions.limitsKey(row), RailwayActions.LIMITS_TTL, async () => {
            const integration = await RailwayActions.integrationOf(row);
            const data = await new RailwayClient(integration.credential('token')).query(LimitsQuery, { serviceId: row.service_id, environmentId: row.environment_id });

            return RailwayActions.parseLimits(data.serviceInstanceLimits, data.serviceInstanceLimitOverride);
        });
    }

    /**
     * Railway's limits JSON (`{ containers: { cpu, memoryBytes } }`, its shape unverified, so
     * read loosely: a JSON string, `vCPUs` and `memoryGB` are taken too) as vCPUs and GB.
     */
    static parseLimits(merged: unknown, override: unknown): RailwayLimits {
        const limits = json(merged);
        const containers = isRow(limits.containers) ? limits.containers : limits;
        const vcpus = positive(containers.cpu) ?? positive(containers.vCPUs) ?? positive(containers.vcpus);
        const bytes = positive(containers.memoryBytes);
        const memoryGb = bytes !== null ? Math.round((bytes / GB) * 100) / 100 : (positive(containers.memoryGB) ?? positive(containers.memoryGb));
        const set = json(override);

        return { vcpus, memoryGb, override: Object.keys(isRow(set.containers) ? set.containers : set).length > 0 };
    }

    /** Forgets what's kept for the service. */
    async forget(row: RailwayService): Promise<void> {
        await Cache.forget(RailwayActions.deploymentsKey(row));
        await Cache.forget(RailwayActions.limitsKey(row));
    }

    /**
     * After a change: the status it's on its way to, the deployments read again next time, and
     * the row read again soon. Its own job, not the account's sync: that one is one per account
     * at a time, so a change made while it waits or runs would never be read.
     */
    private async changed(row: RailwayService, status: RailwayServiceStatus | null): Promise<void> {
        if (status !== null) await RailwayActions.mergeDetails(row, { status });
        await Cache.forget(RailwayActions.deploymentsKey(row));
        await RailwayActions.refreshSoon(row);
    }
}

/**
 * A mutation. Railway's "Not Authorized" there is the token's role, unless the token itself
 * was turned down (RailwayToken: the account is failing then, and its words say so).
 */
async function mutate(integration: Integration, client: RailwayClient, document: string, variables: Row): Promise<void> {
    try {
        await client.mutate(document, variables);
    } catch (e) {
        if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.PERMISSION) {
            throw await RailwayToken.refusal(integration, e, __('Railway didn’t let this token do that. Its role in the Railway workspace may not allow it.'));
        }
        throw e;
    }
}

async function nameOf(row: RailwayService): Promise<string> {
    return (await row.related<ExternalService | null>('externalService'))?.name ?? row.service_name;
}

function deployment(node: Row): RailwayDeployment {
    const meta = json(node.meta);
    const hash = text(meta.commitHash);
    const message = text(meta.commitMessage).split('\n')[0].trim();
    const status = text(node.status).toUpperCase();
    const stopped = node.deploymentStopped === true;

    return {
        id: text(node.id),
        status,
        state: RailwayStatus.of({ status, stopped }),
        createdAt: text(node.createdAt),
        statusUpdatedAt: text(node.statusUpdatedAt) || null,
        canRedeploy: node.canRedeploy === true,
        canRollback: node.canRollback === true,
        stopped,
        commit: hash === '' ? null : { hash: mbSubstr(hash, 0, 64), message: message === '' ? null : mbSubstr(message, 0, 200) },
    };
}

/** A JSON scalar as an object: as sent, or parsed from a string. */
function json(value: unknown): Row {
    if (typeof value === 'string') {
        try {
            return asRow(JSON.parse(value));
        } catch {
            return {};
        }
    }

    return asRow(value);
}

function text(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function positive(value: unknown): number | null {
    const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;

    return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
}

function clean(value: unknown): string {
    return (typeof value === 'string' ? value : '').replace(ANSI, '');
}
