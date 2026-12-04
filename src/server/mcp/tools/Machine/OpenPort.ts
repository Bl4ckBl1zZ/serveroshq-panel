/** App\Mcp\Tools\Machine\OpenPort (app/Mcp/Tools/Machine/OpenPort.php). */
import { PortChange } from './PortChange';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

export class OpenPort extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\OpenPort';

    name(): string {
        return "open_port";
    }

    title(): string {
        return "Open a port to the internet";
    }

    description(): string {
        return "Lets anyone on the internet connect to a port on the machine (for example 80 and 443 for a website). The machine removes rules that block exactly that port and adds an allow if one is still needed, then checks the port really is open. Don’t open databases or caches (see get_firewall’s what) unless the person asks for it. Refused when nftables rules outside ServerOS’s own block it. The machine must be online and its daemon recent enough to report its firewall. Returns the job; with wait (seconds) it waits for the result.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "port": {"type": "integer", "description": "The port, 1–65535.", "minimum": 1, "maximum": 65535}, "proto": {"type": "string", "description": "tcp (the default) or udp.", "enum": ["tcp", "udp"]}, "wait": {"type": "integer", "description": "Seconds to wait for the job to finish before answering (0–25, default 0). Jobs that take longer keep running: follow them with get_job.", "minimum": 0, "maximum": 25}}, "additionalProperties": false, "required": ["machine", "port"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    private readonly work = new ServerWork();

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, PortChange.rules());

        return PortChange.run(context, this.work, await context.machine(data.machine), 'open', data);
    }
}
