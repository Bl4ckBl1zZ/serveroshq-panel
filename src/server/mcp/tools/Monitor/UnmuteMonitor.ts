/** App\Mcp\Tools\Monitor\UnmuteMonitor (unmute_monitor). */
import type { Machine } from '@/server/models/Machine';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { Monitors } from './Monitors';

export class UnmuteMonitor extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\UnmuteMonitor';

    name(): string {
        return 'unmute_monitor';
    }

    title(): string {
        return 'Unmute a monitor’s alerts';
    }

    description(): string {
        return 'Ends a mute_monitor mute early, so the monitor alerts again from its next check. It doesn’t end its machine’s maintenance, which holds alerts too (end_maintenance does that; the result says if it still applies). Returns the monitor.';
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
        const wasMuted = monitor.muted_until !== null && monitor.muted_until.isFuture();
        const machine = monitor.machine_id !== null ? await monitor.related<Machine | null>('machine') : null;

        if (wasMuted) {
            await monitor.forceFill({ muted_until: null }).save();
            await context.record('monitor.unmute', monitor.name, machine);
        } else {
            AuditContext.nothingChanged();
        }

        let note = wasMuted ? `Alerts for ${monitor.name} are on again.` : `${monitor.name} wasn’t muted.`;
        if (machine?.inMaintenance()) {
            note += ` Its machine ${machine.name} is in maintenance until ${machine.maintenance_until!.toIso8601String()}, so alerts stay held until then (end_maintenance ends it).`;
        }

        return { monitor: await Monitors.row(monitor, context), note };
    }
}
