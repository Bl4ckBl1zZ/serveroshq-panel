/** App\Mcp\Tools\Monitor\DeleteMonitor (delete_monitor). */
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { Monitors } from './Monitors';

export class DeleteMonitor extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\DeleteMonitor';

    name(): string {
        return 'delete_monitor';
    }

    title(): string {
        return 'Delete a monitor';
    }

    description(): string {
        return 'Deletes an uptime monitor. Its checks, incidents and uptime history go with it, it drops off any status page that showed it, and workflows that wait on or check it will need another monitor. To stop checking but keep the history, use pause_monitor instead. Can’t be undone: ask the person first, then pass confirm set to the monitor’s name exactly.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ monitor: Monitors.schema(), confirm: Schema.confirm('the monitor’s name') }, ['monitor', 'confirm']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            monitor: ['required', Monitors.reference()],
            confirm: ['nullable', 'string', 'max:200'],
        } as never);
        const monitor = await Monitors.find(context, data.monitor);
        Monitors.confirm(data, monitor);

        const removed = { id: monitor.id, name: monitor.name, target: monitor.target() };
        await context.record('monitor.remove', monitor.name);
        await monitor.delete();

        return { removed, note: `Deleted ${removed.name} and its history.` };
    }
}
