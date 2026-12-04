/** App\Mcp\Tools\Machine\ClosePort (app/Mcp/Tools/Machine/ClosePort.php). */
import { PortChange } from './PortChange';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

export class ClosePort extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\ClosePort';

    name(): string {
        return "close_port";
    }

    title(): string {
        return "Close a port to the internet";
    }

    description(): string {
        return "Stops the internet reaching a port on the machine; programs on the machine itself still can. Anything that connects to it from elsewhere (another server, someone’s laptop, a website’s visitors) is cut off, so ask the person first and pass confirm set to the machine’s name exactly. The machine removes the allow rule for exactly that port, or adds a deny ahead of broader rules, then checks the port really is closed. Refused for SSH (it could lock everyone out), for ports a Docker container publishes (the firewall doesn’t filter those; publish it on 127.0.0.1 instead), and when the firewall is off or not installed (get_firewall’s unavailable says why). Returns the job; with wait (seconds) it waits for the result.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "port": {"type": "integer", "description": "The port, 1–65535.", "minimum": 1, "maximum": 65535}, "proto": {"type": "string", "description": "tcp (the default) or udp.", "enum": ["tcp", "udp"]}, "wait": {"type": "integer", "description": "Seconds to wait for the job to finish before answering (0–25, default 0). Jobs that take longer keep running: follow them with get_job.", "minimum": 0, "maximum": 25}, "confirm": {"type": "string", "description": "Type the machine’s name exactly, to confirm. Ask the person first: this can’t be undone.", "maxLength": 200}}, "additionalProperties": false, "required": ["machine", "port", "confirm"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    private readonly work = new ServerWork();

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, PortChange.rules());
        const machine = await context.machine(data.machine);
        ServerWork.confirm(data, machine.name, 'machine', `Closing port ${data.port} cuts off anything that reaches it from outside the machine.`);

        return PortChange.run(context, this.work, machine, 'close', data);
    }
}
