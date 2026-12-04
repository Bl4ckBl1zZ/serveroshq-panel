/**
 * App\Mcp\Tools\Machine\ServerWork (app/Mcp/Tools/Machine/ServerWork.php): what the machine
 * tools share: queueing a daemon job, the dashboard's throttles, confirm checks.
 *
 *   const job = await new ServerWork().queue(context, machine, 'reboot', { type: 'reboot' }, 60);
 *   await ServerWork.throttle(context, 'reboot', 10);
 */
import { RateLimiter } from '@/server/laravel/rateLimiter';
import type { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { PackageUpdates } from '@/server/support/Machines/PackageUpdates';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { ToolError } from '../../ToolError';

export class ServerWork {
    static readonly phpClass = 'App\\Mcp\\Tools\\Machine\\ServerWork';

    constructor(private readonly jobs: DaemonJobQueue = DaemonJobQueue.make()) {}

    async queue(context: McpContext, machine: Machine, kind: string, job: Record<string, unknown>, timeout: number): Promise<DaemonJob> {
        const reason = await this.jobs.unavailable(machine);
        if (reason !== null) throw new ToolError(reason);

        try {
            return await context.within(() => this.jobs.queue(machine, context.user, kind, job, null, timeout));
        } catch (e) {
            if (!(e instanceof RuntimeException)) throw e;
            throw new ToolError(e.message);
        }
    }

    unavailable(machine: Machine): Promise<string | null> {
        return this.jobs.unavailable(machine);
    }

    static installing(machine: Machine): Promise<DaemonJob | null> {
        return PackageUpdates.installing(machine);
    }

    static trimmed(args: Record<string, unknown>, ...keys: string[]): Record<string, unknown> {
        const out = { ...args };
        for (const key of keys) {
            if (typeof out[key] === 'string') out[key] = (out[key] as string).trim();
        }
        return out;
    }

    static async throttle(context: McpContext, action: string, perMinute: number): Promise<void> {
        const key = `mcp-machine:${action}:${context.user.id}`;
        if (await RateLimiter.tooManyAttempts(key, perMinute)) {
            const seconds = Math.max(1, await RateLimiter.availableIn(key));
            throw new ToolError(`That’s been done ${perMinute} times in the last minute, as often as the dashboard allows. Try again in ${seconds} seconds.`);
        }
        await RateLimiter.hit(key, 60);
    }

    static confirm(args: Record<string, unknown>, name: string, what: string, warning = 'This can’t be undone.'): void {
        const given = args.confirm ?? null;
        if (typeof given !== 'string' || given.trim() === '') {
            throw new ToolError(`${warning} Check with the person first, then call again with confirm set to the ${what}’s name exactly: “${name}”.`);
        }
        if (given.trim() !== name) {
            throw new ToolError(`confirm doesn’t match. It must be the ${what}’s name exactly: “${name}”. Nothing was changed.`);
        }
    }

    /** A validation closure: an id or a non-empty name. */
    static reference(): (attribute: string, value: unknown, fail: (message: string) => unknown) => void {
        return (attribute, value, fail) => {
            if (!(typeof value === 'string' && value.trim() !== '') && !(typeof value === 'number' && Number.isInteger(value))) {
                fail(`The ${attribute} must be an id or a name.`);
            }
        };
    }

    static waitSchema(): JsonSchema {
        return Schema.integer('Seconds to wait for the job to finish before answering (0–25, default 0). Jobs that take longer keep running: follow them with get_job.', 0, McpContext.MAX_WAIT_SECONDS);
    }

    static waitRules(): string[] {
        return ['sometimes', 'integer', 'min:0', 'max:' + McpContext.MAX_WAIT_SECONDS];
    }
}
