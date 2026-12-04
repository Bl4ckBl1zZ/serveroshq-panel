/** App\Mcp\Tools\Monitor\ResumeMonitor (resume_monitor). */
import type { Machine } from '@/server/models/Machine';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { MonitorSettings } from '@/server/support/Monitors/MonitorSettings';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { Monitors } from './Monitors';

export class ResumeMonitor extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\ResumeMonitor';

    name(): string {
        return 'resume_monitor';
    }

    title(): string {
        return 'Resume a monitor';
    }

    description(): string {
        return 'Resumes a paused uptime monitor: it’s checked at the next round (within a minute) and alerts again as usual. Call check_monitor_now to check it straight away. Returns the monitor.';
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

        if (!monitor.paused) {
            AuditContext.nothingChanged();

            return { monitor: await Monitors.row(monitor, context), note: `${monitor.name} isn’t paused.` };
        }

        await MonitorSettings.pause(monitor, false);
        await context.record('monitor.resume', monitor.name, await monitor.related<Machine | null>('machine'));

        return { monitor: await Monitors.row(monitor, context), note: `Resumed ${monitor.name}: it’s checked at the next round.` };
    }
}
