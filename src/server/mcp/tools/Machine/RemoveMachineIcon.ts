/** App\Mcp\Tools\Machine\RemoveMachineIcon (app/Mcp/Tools/Machine/RemoveMachineIcon.php). */
import { Storage } from '@/server/storage';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

export class RemoveMachineIcon extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\RemoveMachineIcon';
    static override notAudited: string | null = "Cosmetic";

    name(): string {
        return "remove_machine_icon";
    }

    title(): string {
        return "Remove a machine’s icon";
    }

    description(): string {
        return "Removes the icon set for a machine, so the panel shows the default one again. Only the picture changes; set_machine_icon can give it a new one.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}}, "additionalProperties": false, "required": ["machine"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { machine: ['required', ServerWork.reference()] });
        const machine = await context.machine(data.machine);

        const had = machine.icon_path !== null && machine.icon_path !== undefined;
        if (had) {
            await Storage.disk('public').delete(machine.icon_path!);
            await machine.forceFill({ icon_path: null }).save();
        }

        return { machine: { id: machine.id, name: machine.name }, removed: had, note: had ? null : 'It had no icon of its own.' };
    }
}
