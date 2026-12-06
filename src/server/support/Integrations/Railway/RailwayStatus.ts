/**
 * A Railway service's state in the five words the panel uses. A stopped deployment is paused
 * whatever its status says.
 *
 * Railway's `latestDeployment` is the newest one made, not the one serving: a newer deploy that
 * failed or was cancelled leaves the older one running. So a service's state (ofService()) is
 * pending while its latest deployment is on its way, else the deployment it runs now (the newest
 * of `activeDeployments` that has a container), else its latest.
 *
 *   RailwayStatus.of({ status: 'SUCCESS', deploymentStopped: false })   // 'up'
 *   RailwayStatus.of(null)                                              // 'unknown'
 *   RailwayStatus.ofService({ status: 'FAILED' }, { status: 'SUCCESS' }) // 'up'
 */
export type RailwayServiceStatus = 'up' | 'down' | 'pending' | 'paused' | 'unknown';

/** A deployment as Railway sends it (`deploymentStopped`) or as the inventory keeps it (`stopped`). */
export interface RailwayDeploymentState {
    status?: unknown;
    deploymentStopped?: unknown;
    stopped?: unknown;
}

const BY_STATUS: Record<string, RailwayServiceStatus> = {
    SUCCESS: 'up',
    SLEEPING: 'paused',
    REMOVED: 'paused',
    REMOVING: 'paused',
    CRASHED: 'down',
    FAILED: 'down',
    BUILDING: 'pending',
    DEPLOYING: 'pending',
    INITIALIZING: 'pending',
    QUEUED: 'pending',
    WAITING: 'pending',
    NEEDS_APPROVAL: 'pending',
    SKIPPED: 'unknown',
};

export class RailwayStatus {
    /** Statuses of a deployment that has (or had) a container: the one a service runs is the newest of these. */
    static readonly RUNNING: readonly string[] = ['SUCCESS', 'SLEEPING', 'CRASHED'];

    static of(deployment: RailwayDeploymentState | null | undefined): RailwayServiceStatus {
        if (deployment === null || deployment === undefined) return 'unknown';
        if (deployment.deploymentStopped === true || deployment.stopped === true) return 'paused';

        const status = String(deployment.status ?? '').toUpperCase();

        return Object.hasOwn(BY_STATUS, status) ? BY_STATUS[status] : 'unknown';
    }

    /** The deployment running now: the newest of them with a container, stopped or not. Null when there's none. */
    static running<T extends { status?: unknown; createdAt?: unknown }>(active: readonly T[]): T | null {
        const running = active.filter((deployment) => RailwayStatus.RUNNING.includes(String(deployment.status ?? '').toUpperCase()));
        const time = (deployment: T): number => {
            const at = Date.parse(String(deployment.createdAt ?? ''));

            return Number.isFinite(at) ? at : -Infinity;
        };

        return running.reduce<T | null>((newest, deployment) => (newest === null || time(deployment) > time(newest) ? deployment : newest), null);
    }

    /** A service's state from its latest deployment and the one running now (running()). */
    static ofService(latest: RailwayDeploymentState | null | undefined, running: RailwayDeploymentState | null | undefined): RailwayServiceStatus {
        const newest = RailwayStatus.of(latest);
        if (newest === 'pending' || running === null || running === undefined) return newest;

        return RailwayStatus.of(running);
    }
}
