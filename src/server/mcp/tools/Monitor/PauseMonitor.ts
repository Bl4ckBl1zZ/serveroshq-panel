/** App\Mcp\Tools\Monitor\PauseMonitor (pause_monitor). */
import type { Machine } from '@/server/models/Machine';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { MonitorSettings } from '@/server/support/Monitors/MonitorSettings';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { Monitors } from './Monitors';

export class PauseMonitor extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\PauseMonitor';

    name(): string {
        return 'pause_monitor';
    }

    title(): string {
        return 'Pause a monitor';
    }

    description(): string {
        return 'Pauses an uptime monitor: it isn’t checked and doesn’t alert until resume_monitor, and its history is kept. Paused on purpose isn’t down: an open incident is closed, its status shows paused, and status pages leave it out. To keep checking but hold alerts for a while (planned work), use mute_monitor instead. Returns the monitor.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ monitor: Monitors.schema() }, ['monitor']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { monitor: ['required', Monitors.reference()] } as never);
        const monitor = await Monitors.find(context, data.monitor);

        if (monitor.paused) {
            AuditContext.nothingChanged();

            return { monitor: await Monitors.row(monitor, context), note: `${monitor.name} was already paused.` };
        }

        await MonitorSettings.pause(monitor, true);
        await context.record('monitor.pause', monitor.name, await monitor.related<Machine | null>('machine'));

        return { monitor: await Monitors.row(monitor, context), note: `Paused ${monitor.name}. resume_monitor starts checking it again.` };
    }
}
