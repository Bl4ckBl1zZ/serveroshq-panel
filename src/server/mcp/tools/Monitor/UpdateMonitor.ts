/** App\Mcp\Tools\Monitor\UpdateMonitor (update_monitor). */
import { isDeepStrictEqual } from 'node:util';
import type { Machine } from '@/server/models/Machine';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { MonitorSettings } from '@/server/support/Monitors/MonitorSettings';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { MonitorInput } from './MonitorInput';
import { Monitors } from './Monitors';

const FIELDS = ['name', 'type', 'url', 'host', 'port', 'interval', 'timeout', 'expected_status', 'keyword', 'machine', 'alerts'];

export class UpdateMonitor extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\UpdateMonitor';

    name(): string {
        return 'update_monitor';
    }

    title(): string {
        return 'Change a monitor';
    }

    description(): string {
        return (
            'Changes an uptime monitor’s settings, as its Edit dialog does: give only what changes, everything else stays. The same rules as create_monitor apply to the result (a public address, an interval the plan allows, a timeout of 2–30 s); a plan that now allows less than its current interval needs a longer one before anything else can change. ' +
            'Switching between http and tcp needs the new target (url, or host and port). expected_status 0 and keyword "" go back to “any 2xx or 3xx” and no keyword; machine "" unlinks it. A new target starts its record fresh (failure count and certificate details) and is checked at the next round. Pausing, muting and checking have their own tools. Returns the monitor and what changed.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ monitor: Monitors.schema(), ...MonitorInput.properties() }, ['monitor']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override idempotent(): boolean {
        return true;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        await this.validate(args, { monitor: ['required', Monitors.reference()] } as never);
        const monitor = await Monitors.find(context, args.monitor);

        if (!FIELDS.some((field) => Object.prototype.hasOwnProperty.call(args, field))) {
            throw new ToolError('Nothing to change: give at least one of ' + FIELDS.join(', ') + '.');
        }

        const data = await MonitorSettings.make().validate(await MonitorInput.from(context, args, monitor), context.workspace);
        const before: Record<string, unknown> = { ...Monitors.settings(monitor), name: monitor.name };

        const changedTarget = await MonitorSettings.update(monitor, data);
        await monitor.load('machine');
        const after: Record<string, unknown> = { ...Monitors.settings(monitor), name: monitor.name };
        const changed = Object.keys(after).filter((key) => !isDeepStrictEqual(before[key], after[key]));

        if (changed.length === 0) {
            AuditContext.nothingChanged();

            return {
                monitor: await Monitors.detail(monitor, context),
                changed: [],
                note: 'Nothing was different, so nothing changed.',
            };
        }

        await context.record('monitor.update', monitor.name, await monitor.related<Machine | null>('machine'));

        return {
            monitor: await Monitors.detail(monitor, context),
            changed,
            note: changedTarget
                ? `Saved. ${monitor.name} now checks ${monitor.target()}: it’s checked at the next round (check_monitor_now checks it straight away).`
                : `Saved ${monitor.name}.`,
        };
    }
}
