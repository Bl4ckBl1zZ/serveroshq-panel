/** App\Mcp\Tools\Monitor\CheckMonitorNow (check_monitor_now). */
import { Monitor } from '@/server/models/Monitor';
import type { MonitorCheck } from '@/server/models/MonitorCheck';
import { MonitorRunner } from '@/server/support/Monitors/MonitorRunner';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { Monitors } from './Monitors';

export class CheckMonitorNow extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Monitor\\CheckMonitorNow';

    static override notAudited = 'Runs the check now; what it finds is recorded as usual';

    name(): string {
        return 'check_monitor_now';
    }

    title(): string {
        return 'Check a monitor now';
    }

    description(): string {
        return 'Checks an uptime monitor straight away instead of waiting for its next round, and returns what it found (ok, response time, status code, error) and the monitor as it is after. The check counts like any other: two failed checks in a row take it down (an incident opens and alerts go out) and a passing one brings it back. Takes up to the monitor’s timeout. A paused monitor isn’t checked: resume_monitor first.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ monitor: Monitors.schema() }, ['monitor']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { monitor: ['required', Monitors.reference()] } as never);
        let monitor = await Monitors.find(context, data.monitor);
        if (monitor.paused) {
            throw new ToolError(`${monitor.name} is paused, so it isn’t checked. Resume it first (resume_monitor).`);
        }
        await Monitors.throttle(context, 'check', 20, 'That’s a lot of checks in a minute.');

        const last = Math.trunc(Number((await monitor.checks().max('id')) ?? 0));
        await MonitorRunner.make().run([await monitor.load('workspace')]);
        monitor = (await Monitor.query().with('machine').find(monitor.id)) as Monitor;
        const check = (await monitor.checks().where('id', '>', last).latest('id').first()) as MonitorCheck | null;

        return {
            check: check
                ? {
                      at: check.checked_at.toIso8601String(),
                      ok: check.ok,
                      ms: check.response_ms,
                      statusCode: check.status_code,
                      error: check.error,
                  }
                : null,
            monitor: await Monitors.row(monitor, context),
            note: this.note(monitor, check?.ok ?? null),
        };
    }

    private note(monitor: Monitor, ok: boolean | null): string {
        const left = Math.max(1, Monitor.CONFIRM_AFTER - monitor.failures);

        if (ok === null) return 'No result came back.';
        if (ok) return `${monitor.name} is up.`;
        if (monitor.status === 'down') return `${monitor.name} is down: ${monitor.last_error ?? ''}`;

        return `The check failed (${monitor.last_error ?? ''}). ${left} more failed ` + (left === 1 ? 'check' : 'checks') + ' in a row and it counts as down; it’s looked at again within ' + Math.min(30, monitor.interval_seconds) + ' s.';
    }
}
