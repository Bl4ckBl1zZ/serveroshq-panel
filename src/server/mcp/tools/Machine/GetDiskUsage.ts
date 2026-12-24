/** App\Mcp\Tools\Machine\GetDiskUsage (app/Mcp/Tools/Machine/GetDiskUsage.php). */
import { DaemonJob } from '@/server/models/DaemonJob';
import { DiskUsage } from '@/server/support/Machines/DiskUsage';
import { ToolError } from '../../ToolError';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

export class GetDiskUsage extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\GetDiskUsage';
    static override notAudited: string | null = "A read-only scan of the disk";

    name(): string {
        return "get_disk_usage";
    }

    title(): string {
        return "See what’s using a machine’s disk";
    }

    description(): string {
        return "Scans a machine’s disk, read-only, like “See what’s using it” on its page: how full the filesystem is (total, used, available bytes), its biggest folders up to three levels deep (dirs, biggest first; partial is true when a huge disk took longer than 45 seconds and some were skipped), the systemd journal’s size, Docker’s usage and what it could reclaim, and suggestions: what looks safe to clear and the command that does it. It deletes nothing: show the person the suggestions and let them decide (or run the command on the machine if they ask). path scans one folder instead of the whole root filesystem, to look deeper. Runs as a job, usually 5–45 seconds: pass wait (up to 25 seconds), or follow it with get_job and call this again with job set to its id for the formatted answer. Needs the machine online, with daemon v0.1.1-pre.19 or newer.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "path": {"type": "string", "description": "A folder to scan instead of the whole root filesystem, like /var/lib. Absolute.", "maxLength": 500}, "job": {"type": "string", "description": "A disk scan already started (its jobId), to read its answer instead of starting another.", "maxLength": 64}, "wait": {"type": "integer", "description": "Seconds to wait for the job to finish before answering (0–25, default 0). Jobs that take longer keep running: follow them with get_job.", "minimum": 0, "maximum": 25}}, "additionalProperties": false, "required": ["machine"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    private readonly work = new ServerWork();

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(ServerWork.trimmed(args, 'path', 'job'), {
            machine: ['required', ServerWork.reference()],
            path: ['nullable', 'string', 'max:500', 'starts_with:/', 'not_regex:/(^|\\/)\\.\\.(\\/|$)/'],
            job: ['nullable', 'string', 'max:64'],
            wait: ServerWork.waitRules(),
        });
        const machine = await context.machine(data.machine);

        let job: DaemonJob;
        if (String(data.job ?? '') !== '') {
            const found = await DaemonJob.query().where('machine_id', machine.id).where('kind', 'disk_usage').whereKey(String(data.job)).first();
            if (found === null) throw new ToolError('No disk scan with that id on this machine.');
            job = found;
        } else {
            const reason = await DiskUsage.unavailable(machine);
            if (reason !== null) throw new ToolError(reason);
            await ServerWork.throttle(context, 'disk-usage', 10);
            const request: Record<string, unknown> = { type: 'disk_usage' };
            if (data.path !== null && data.path !== undefined && data.path !== '') request.path = data.path;
            job = await this.work.queue(context, machine, 'disk_usage', request, DiskUsage.TIMEOUT);
        }
        job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));

        return { machine: { id: machine.id, name: machine.name }, ...(await DiskUsage.present(job)) };
    }
}
