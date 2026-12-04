/** App\Mcp\Tools\Machine\RebootMachine (app/Mcp/Tools/Machine/RebootMachine.php). */
import { now } from '@/server/laravel/clock';
import { Present } from '../../Present';
import { ToolError } from '../../ToolError';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

const QUIET_MINUTES = 10;
const filled = (v: unknown): boolean => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');

export class RebootMachine extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\RebootMachine';

    name(): string {
        return "reboot_machine";
    }

    title(): string {
        return "Reboot a machine";
    }

    description(): string {
        return "Restarts the machine. Every service on it goes offline for a minute or two, so ask the person first and pass confirm set to the machine’s name exactly. Refused while updates are being installed on it (wait for install_updates to finish); if a deploy or backup is running (get_machine’s recentJobs), wait for that too. Unless it is already in maintenance, it is put in maintenance for 10 minutes (not shown on its status page) so the restart doesn’t page anyone or start workflows; reason sets what that window says. The machine must be online. Returns the reboot job; with wait (seconds) it waits for the daemon to take it. get_machine shows when it reports again.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "confirm": {"type": "string", "description": "Type the machine’s name exactly, to confirm. Ask the person first: this can’t be undone.", "maxLength": 200}, "reason": {"type": "string", "description": "What the maintenance window says while it restarts (default “Restarting after updates”).", "maxLength": 200}, "wait": {"type": "integer", "description": "Seconds to wait for the job to finish before answering (0–25, default 0). Jobs that take longer keep running: follow them with get_job.", "minimum": 0, "maximum": 25}}, "additionalProperties": false, "required": ["machine", "confirm"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    private readonly work = new ServerWork();

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(ServerWork.trimmed(args, 'reason'), {
            machine: ['required', ServerWork.reference()],
            confirm: ['nullable', 'string', 'max:200'],
            reason: ['nullable', 'string', 'max:200'],
            wait: ServerWork.waitRules(),
        });
        const machine = await context.machine(data.machine);
        ServerWork.confirm(data, machine.name, 'machine', 'Restarting takes every service on it offline for a minute or two.');
        const installing = await ServerWork.installing(machine);
        if (installing !== null) {
            throw new ToolError(
                `Updates are being installed on ${machine.name} (job ${installing.id}). Restarting now could leave packages half-installed: wait for it to finish (get_updates_result), then reboot. Nothing was changed.`,
            );
        }
        await ServerWork.throttle(context, 'reboot', 3);

        const job = await this.work.queue(context, machine, 'reboot', { type: 'reboot' }, 60);
        const held = !machine.inMaintenance();
        if (held) {
            await machine
                .forceFill({
                    maintenance_until: now().addMinutes(QUIET_MINUTES),
                    maintenance_reason: filled(data.reason) ? String(data.reason).trim() : 'Restarting after updates',
                    maintenance_public: false,
                })
                .save();
        }
        await context.record('machine.reboot', machine.name, machine);

        return {
            job: await Present.job(await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)))),
            maintenance: { until: machine.maintenance_until!.toIso8601String(), reason: machine.maintenance_reason ?? null, startedNow: held },
            note: `Restarting ${machine.name}. Alerts are held until ` + machine.maintenance_until!.toIso8601String() + '.',
        };
    }
}
