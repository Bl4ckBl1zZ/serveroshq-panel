/**
 * App\Mcp\Tools\Service\ServiceWork (app/Mcp/Tools/Service/ServiceWork.php): what the service
 * tools share: finding the machine and service, queueing a job (refused with the reason when the
 * machine can't take work), confirmations, and the argument rules.
 */
import type { FailFn } from '@/server/laravel/validation/CustomRules';
import { blank } from '@/server/laravel/validation/support';
import { DaemonJob, type DaemonJobThen } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { isRuntimeException } from '@/server/support/Deploys/php';
import { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { ToolError } from '../../ToolError';

type Bag = Record<string, unknown>;

const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

export class ServiceWork {
    static readonly phpClass = 'App\\Mcp\\Tools\\Service\\ServiceWork';

    static readonly SERVICE_JOBS = ['service_action', 'service_logs', 'service_exec', 'service_remove', 'service_repair', 'adopt'];

    private injected: DaemonJobQueue | null;

    constructor(queue: DaemonJobQueue | null = null) {
        this.injected = queue;
    }

    static make(): ServiceWork {
        return new ServiceWork();
    }

    /** Resolved when first used, so a test's DaemonJobQueue binding is the one it gets. */
    private get queueService(): DaemonJobQueue {
        this.injected ??= DaemonJobQueue.make();
        return this.injected;
    }

    static async find(context: McpContext, data: Bag): Promise<[Machine, Bag]> {
        const machine = await context.machine(data.machine);

        return [machine, await context.service(machine, data.service)];
    }

    static async job(context: McpContext, id: unknown): Promise<DaemonJob> {
        const ref = phpTrim(String(id ?? ''));
        const job = /^[0-9a-fA-F-]{36}$/.test(ref)
            ? await DaemonJob.query().with('machine', 'user').whereKey(ref.toLowerCase()).whereIn('machine_id', await context.workspace.machines().pluck<number>('id')).first()
            : null;
        if (job === null) throw new ToolError(`No job “${ref}” in ${context.workspace.name}. Job ids come from the tools that start them, and list_jobs.`);

        return job;
    }

    unavailable(machine: Machine, kind: string | null = null): Promise<string | null> {
        return this.queueService.unavailable(machine, kind);
    }

    async queue(context: McpContext, machine: Machine, kind: string, job: Bag, service: string | null, then: Bag | null = null, timeoutSecs = 300): Promise<DaemonJob> {
        const reason = await this.queueService.unavailable(machine, kind);
        if (reason !== null) throw new ToolError(reason);

        try {
            return await context.within(() => this.queueService.queue(machine, context.user, kind, job, service, timeoutSecs, { then: then as DaemonJobThen | null }));
        } catch (e) {
            if (isRuntimeException(e)) throw new ToolError(e.message);
            throw e;
        }
    }

    async retry(context: McpContext, job: DaemonJob): Promise<DaemonJob> {
        try {
            return await context.within(() => this.queueService.retry(job, context.user));
        } catch (e) {
            if (isRuntimeException(e)) throw new ToolError(e.message);
            throw e;
        }
    }

    static requireManaged(service: Bag): void {
        if (!(service.managed ?? false)) {
            throw new ToolError('Adopt this service first so ServerOS can control it (adopt_service, once the person agrees).');
        }
    }

    static requireContainer(service: Bag): void {
        if (!(service.container ?? false)) throw new ToolError('That only works for container services.');
    }

    static confirm(args: Bag, accepted: string[], what: string, because = 'This can’t be undone.'): void {
        const given = args.confirm ?? null;
        const name = accepted[0];
        if (typeof given !== 'string' || phpTrim(given) === '') {
            throw new ToolError(`${because} Check with the person first, then call again with confirm set to the ${what}’s name exactly: “${name}”.`);
        }
        if (!accepted.includes(phpTrim(given))) {
            throw new ToolError(`confirm doesn’t match. It must be the ${what}’s name exactly: “${name}”. Nothing was changed.`);
        }
    }

    static memberKey(service: Bag): string {
        return !blank(service.app ?? null) ? `app:${String(service.app)}` : String(service.key);
    }

    static reference(): (attribute: string, value: unknown, fail: FailFn) => void {
        return (attribute, value, fail) => {
            if (!(typeof value === 'string' && phpTrim(value) !== '') && !(typeof value === 'number' && Number.isInteger(value))) {
                fail(`The ${attribute} must be an id, a key or a name.`);
            }
        };
    }

    static waitSchema(fallback = 0): JsonSchema {
        return Schema.integer(`Seconds to wait for the job to finish before answering (0–25, default ${fallback}). Jobs that take longer keep running: follow them with get_job.`, 0, McpContext.MAX_WAIT_SECONDS);
    }

    static waitRules(): string[] {
        return ['sometimes', 'integer', 'min:0', `max:${McpContext.MAX_WAIT_SECONDS}`];
    }

    static serviceArguments(): Record<string, unknown[]> {
        return {
            machine: ['required', ServiceWork.reference()],
            service: ['required', ServiceWork.reference()],
        };
    }
}
