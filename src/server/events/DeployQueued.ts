/**
 * App\Events\DeployQueued: a deploy was queued for a machine (any path: dialog, push,
 * MCP, project environment, preview). PointDomainsAtCloudflare listens.
 *
 *   await Event.dispatch(new DeployQueued(machine, job, ['shop.example.com']));
 */
import type { Model } from '@/server/orm/Model';

export class DeployQueued {
    static phpClass = 'App\\Events\\DeployQueued';

    constructor(
        /** App\Models\Machine */
        readonly machine: Model & Record<string, unknown>,
        /** App\Models\DaemonJob */
        readonly job: Model & Record<string, unknown>,
        readonly domains: unknown[],
    ) {}
}
