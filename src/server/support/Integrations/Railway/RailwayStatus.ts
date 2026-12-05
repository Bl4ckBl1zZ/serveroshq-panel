/**
 * A Railway service's state from its latest deployment, in the five words the panel uses.
 * A stopped deployment is paused whatever its status says.
 *
 *   RailwayStatus.of({ status: 'SUCCESS', deploymentStopped: false })   // 'up'
 *   RailwayStatus.of(null)                                              // 'unknown'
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
    static of(deployment: RailwayDeploymentState | null | undefined): RailwayServiceStatus {
        if (deployment === null || deployment === undefined) return 'unknown';
        if (deployment.deploymentStopped === true || deployment.stopped === true) return 'paused';

        const status = String(deployment.status ?? '').toUpperCase();

        return Object.hasOwn(BY_STATUS, status) ? BY_STATUS[status] : 'unknown';
    }
}
