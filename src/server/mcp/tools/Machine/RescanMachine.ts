/** App\Mcp\Tools\Machine\RescanMachine (app/Mcp/Tools/Machine/RescanMachine.php). */
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { Present } from '../../Present';
import { ToolError } from '../../ToolError';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Tool, type ToolResult } from '../../Tool';

export class RescanMachine extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\RescanMachine';

    name(): string {
        return "rescan_machine";
    }

    title(): string {
        return "Rescan a machine’s services";
    }

    description(): string {
        return "Asks a machine to scan its services and ports now (machines rescan on their own every hour and after deploys), so list_services and get_machine show what is running right now. Only reads the machine. A scan already under way is reused rather than started again. Takes a few seconds: pass wait (up to 25 seconds) to answer once it has finished, with the new service counts. If the machine is offline, says so and gives the time of the last scan.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "wait": {"type": "integer", "description": "Seconds to wait for the job to finish before answering (0–25, default 0). Jobs that take longer keep running: follow them with get_job.", "minimum": 0, "maximum": 25}}, "additionalProperties": false, "required": ["machine"]} as JsonSchema;
    }

    private readonly work = new ServerWork();

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { machine: ['required', ServerWork.reference()], wait: ServerWork.waitRules() });
        const machine = await context.machine(data.machine);
        await ServerWork.throttle(context, 'rescan', 20);
        const before = ((machine.inventory ?? {}) as Record<string, unknown>).scanned_at ?? null;

        const reason = await this.work.unavailable(machine);
        if (reason !== null) {
            return this.answer(context, machine, null, reason);
        }

        const running = await DaemonJob.query()
            .where('machine_id', machine.id)
            .where('kind', 'discover')
            .whereIn('state', ['queued', 'running'])
            .where('created_at', '>', now().subMinutes(2))
            .orderByDesc('created_at')
            .first();

        let job: DaemonJob;
        try {
            job = running ?? (await this.work.queue(context, machine, 'discover', { type: 'discover' }, 120));
        } catch (e) {
            // PHP catches RuntimeException, which ToolError extends there.
            if (!(e instanceof RuntimeException || e instanceof ToolError)) throw e;
            return this.answer(context, machine, null, 'Couldn’t reach the machine. Showing the last scan.');
        }

        job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));
        await machine.refresh();
        const after = ((machine.inventory ?? {}) as Record<string, unknown>).scanned_at ?? null;

        return this.answer(context, machine, job, null, running !== null, after !== before);
    }

    private async answer(context: McpContext, machine: Machine, job: DaemonJob | null, note: string | null, reused = false, updated = false): Promise<ToolResult> {
        const scanned = ((machine.inventory ?? {}) as Record<string, unknown>).scanned_at ?? null;
        const services = await context.services(machine);
        const byStatus = new Map<string, number>();
        for (const s of services) {
            const status = typeof s.status === 'string' ? s.status : 'unknown';
            byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
        }
        let shown: Record<string, unknown> | null = null;
        if (job !== null) {
            const { result: _result, ...rest } = await Present.job(job, 10);
            shown = rest;
        }

        return {
            machine: { id: machine.id, name: machine.name },
            started: job !== null && !reused,
            reusedRunningScan: reused,
            job: shown,
            scanUpdated: updated,
            lastScannedAt: typeof scanned === 'number' && Number.isInteger(scanned) ? Carbon.createFromTimestamp(scanned).toIso8601String() : null,
            services: { total: services.length, byStatus: Object.fromEntries([...byStatus.entries()].sort((a, b) => b[1] - a[1])) },
            note,
        };
    }
}
