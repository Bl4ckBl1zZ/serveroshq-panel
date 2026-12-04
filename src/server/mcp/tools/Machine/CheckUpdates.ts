/** App\Mcp\Tools\Machine\CheckUpdates (app/Mcp/Tools/Machine/CheckUpdates.php). */
import { MachineView } from './MachineView';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

export class CheckUpdates extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\CheckUpdates';
    static override notAudited: string | null = "A check for updates; installing them is recorded";

    name(): string {
        return "check_updates";
    }

    title(): string {
        return "Check for operating system updates";
    }

    description(): string {
        return "Asks the machine’s package manager (apt, dnf or yum) which operating system updates are waiting. Installs nothing. Runs as a job on the machine and usually takes 10–60 seconds: pass wait (up to 25 seconds) to get the result in this answer, or call get_updates_result with the jobId. The result lists each package (name, from and to versions, whether it’s a security update) and whether a reboot is needed. The machine must be online.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "wait": {"type": "integer", "description": "Seconds to wait for the job to finish before answering (0–25, default 0). Jobs that take longer keep running: follow them with get_job.", "minimum": 0, "maximum": 25}}, "additionalProperties": false, "required": ["machine"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    private readonly work = new ServerWork();

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { machine: ['required', ServerWork.reference()], wait: ServerWork.waitRules() });
        const machine = await context.machine(data.machine);
        await ServerWork.throttle(context, 'check-updates', 10);

        let job = await this.work.queue(context, machine, 'package_updates', { type: 'package_updates', apply: false, security_only: false }, 300);
        job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));

        return { machine: { id: machine.id, name: machine.name }, ...MachineView.updatesJob(machine, job) };
    }
}
