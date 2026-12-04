/** App\Mcp\Tools\Monitor\CreateMonitor (create_monitor). */
import { defer } from '@/server/laravel/defer';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import { MonitorRunner } from '@/server/support/Monitors/MonitorRunner';
import { MonitorSettings } from '@/server/support/Monitors/MonitorSettings';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { MonitorInput } from './MonitorInput';
import { Monitors } from './Monitors';

export class CreateMonitor extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\CreateMonitor';

    name(): string {
        return 'create_monitor';
    }

    title(): string {
        return 'Add an uptime monitor';
    }

    description(): string {
        return (
            'Adds an uptime monitor that ServerOS checks from outside your machines. type http checks a URL (up: any 2xx or 3xx answer, or exactly expected_status; keyword, if given, must be on the page); type tcp checks that host:port accepts connections. Give url for http, or host and port for tcp (type is taken from that when left out). ' +
            'interval defaults to every minute (or the plan’s shortest, if that’s longer), timeout to 10 s, alerts to on, and name to the URL’s hostname (or host:port). Two failed checks in a row count as down: an incident opens and alerts go out (see get_alert_settings); the first passing check closes it. The address must be reachable from the internet: private and internal addresses are refused, and the plan limits how many monitors there are and how often they’re checked. ' +
            'The first check runs within a few seconds of adding it: call get_monitor a little later to see it. Returns the new monitor.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object(MonitorInput.properties());
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        await Monitors.throttle(context, 'create', 30, 'That’s a lot of monitors added in a minute.');
        const workspace = context.workspace;
        const full = await MonitorSettings.limitReached(workspace);
        if (full !== null) throw new ToolError(full);

        const data = await MonitorSettings.make().validate(await MonitorInput.from(context, args), workspace);

        const monitor = (await workspace.monitors().create({
            ...data,
            status: 'pending',
            next_check_at: now(),
        })) as Monitor;
        await context.record('monitor.add', monitor.name, await monitor.related<Machine | null>('machine'), { target: monitor.target() });

        const runner = MonitorRunner.make();
        await defer(async () => {
            const fresh = await Monitor.query().with('workspace').find(monitor.id);
            if (fresh) await runner.run([fresh]);
        });

        const fresh = (await Monitor.query().with('machine').find(monitor.id)) as Monitor;

        return {
            monitor: await Monitors.detail(fresh, context),
            note: `Added ${monitor.name}. The first check runs within a few seconds: call get_monitor to see it.`,
        };
    }
}
