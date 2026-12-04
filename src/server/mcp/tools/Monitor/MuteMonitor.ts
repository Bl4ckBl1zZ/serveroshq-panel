/** App\Mcp\Tools\Monitor\MuteMonitor (mute_monitor). */
import { MaintenanceController } from '@/server/http/controllers/MaintenanceController';
import { now } from '@/server/laravel/clock';
import { Rule } from '@/server/laravel/validation';
import type { Machine } from '@/server/models/Machine';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { Monitors } from './Monitors';

export class MuteMonitor extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\MuteMonitor';

    name(): string {
        return 'mute_monitor';
    }

    title(): string {
        return 'Mute a monitor’s alerts';
    }

    description(): string {
        return 'Mutes an uptime monitor’s alerts for the chosen minutes (30, 60 (default), 120, 240, 480 or 1440), for planned work: it’s still checked and its incidents recorded, but no alert email or webhook goes out and workflows waiting on it don’t start until the time is up (going down during the mute isn’t alerted later; a certificate warning waits). It unmutes on its own. Muting again replaces the current time. unmute_monitor ends it early. To stop checking altogether use pause_monitor; for a whole machine, start_maintenance. Returns the monitor and when the mute ends.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                monitor: Monitors.schema(),
                minutes: { ...Schema.integer('How long: 30, 60 (default), 120, 240, 480 or 1440 minutes.'), enum: [...MaintenanceController.DURATIONS] },
            },
            ['monitor'],
        );
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(
            { minutes: 60, ...args },
            {
                monitor: ['required', Monitors.reference()],
                minutes: ['required', 'integer', Rule.in([...MaintenanceController.DURATIONS])],
            } as never,
            { 'minutes.in': 'minutes must be one of ' + MaintenanceController.DURATIONS.join(', ') + '.' },
        );
        const monitor = await Monitors.find(context, data.monitor);
        await Monitors.throttle(context, 'mute', 20, 'That’s a lot of muting in a minute.');

        const minutes = Math.trunc(Number(data.minutes));
        await monitor.forceFill({ muted_until: now().addMinutes(minutes) }).save();
        await context.record('monitor.mute', monitor.name, await monitor.related<Machine | null>('machine'), { minutes });
        const until = monitor.muted_until!.toIso8601String();

        return {
            monitor: await Monitors.row(monitor, context),
            mutedUntil: until,
            note: `Alerts for ${monitor.name} are muted until ${until}. It’s still checked.`,
        };
    }
}
