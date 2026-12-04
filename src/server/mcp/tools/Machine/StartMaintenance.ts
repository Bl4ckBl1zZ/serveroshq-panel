/** App\Mcp\Tools\Machine\StartMaintenance (app/Mcp/Tools/Machine/StartMaintenance.php). */
import { MaintenanceController } from '@/server/http/controllers/MaintenanceController';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Rule, ValidationException } from '@/server/laravel/validation';
import type { Machine } from '@/server/models/Machine';
import { MaintenanceWindow } from '@/server/models/MaintenanceWindow';
import { ScheduledMaintenance } from '@/server/support/Maintenance/ScheduledMaintenance';
import { ToolError } from '../../ToolError';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

const filled = (v: unknown): boolean => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '') && !(Array.isArray(v) && v.length === 0);
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true' || v === 'on' || v === 'yes';

export class StartMaintenance extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\StartMaintenance';

    name(): string {
        return "start_maintenance";
    }

    title(): string {
        return "Start maintenance on a machine";
    }

    description(): string {
        return "Puts a machine in maintenance for planned work: for the chosen minutes (30, 60, 120, 240, 480 or 1440), alerts about it and its monitors are held and event workflows about it don’t start, so reboots and restarts don’t page anyone; anything still wrong when the time is up is alerted then. Real outages in that time aren’t alerted either, so keep it to planned work the person knows about. reason says what’s happening (shown in the panel); public (default true) shows a maintenance notice on its status page instead of an outage. Starting again replaces the current window. Use end_maintenance to finish early. To plan it for later, give starts_at (ISO 8601, up to 60 days ahead): it shows as upcoming on the status page straight away and starts on time, and action can be \"reboot\" (ServerOS restarts the machine, then ends maintenance early once it’s back) or \"updates\" (installs every waiting update, restarts if they need it, ends early once back). Returns the window.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "minutes": {"type": "integer", "description": "How long: 30, 60 (default), 120, 240, 480 or 1440 minutes.", "enum": [30, 60, 120, 240, 480, 1440]}, "reason": {"type": "string", "description": "What’s happening, like “Upgrading Postgres to 17”.", "maxLength": 200}, "public": {"type": "boolean", "description": "Show a maintenance notice on its status page (default true)."}, "starts_at": {"type": "string", "description": "Plan it for later: when it starts, ISO 8601 (like 2026-10-10T04:00:00Z). Leave out to start now.", "maxLength": 40}, "action": {"type": "string", "description": "Planned only: what ServerOS does when it starts. none (default), reboot, or updates (then a restart if needed).", "enum": ["none", "reboot", "updates"]}}, "additionalProperties": false, "required": ["machine"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(
            { minutes: 60, public: true, ...ServerWork.trimmed(args, 'reason') },
            {
                machine: ['required', ServerWork.reference()],
                minutes: ['required', 'integer', Rule.in(MaintenanceController.DURATIONS)],
                reason: ['nullable', 'string', 'max:200'],
                public: ['required', 'boolean'],
            },
            { 'minutes.in': 'minutes must be one of ' + MaintenanceController.DURATIONS.join(', ') + '.' },
        );
        const machine = await context.machine(data.machine);
        await ServerWork.throttle(context, 'maintenance', 20);

        if (filled(args.starts_at)) {
            return this.plan(context, machine, args, data);
        }

        await machine
            .forceFill({
                maintenance_until: now().addMinutes(Math.trunc(Number(data.minutes))),
                maintenance_reason: filled(data.reason) ? String(data.reason).trim() : null,
                maintenance_public: bool(data.public),
            })
            .save();
        await context.record('machine.maintenance', machine.name, machine, { minutes: Math.trunc(Number(data.minutes)), reason: machine.maintenance_reason });

        return {
            machine: { id: machine.id, name: machine.name },
            maintenance: { until: machine.maintenance_until!.toIso8601String(), reason: machine.maintenance_reason ?? null, public: machine.maintenance_public },
        };
    }

    private async plan(context: McpContext, machine: Machine, args: Record<string, unknown>, data: Record<string, unknown>): Promise<ToolResult> {
        const plan = await this.validate(
            args,
            {
                starts_at: ['required', 'date', 'after:now', 'before:' + now().addDays(MaintenanceWindow.MAX_DAYS_AHEAD).toIso8601String()],
                action: ['nullable', Rule.in([...MaintenanceWindow.ACTIONS])],
            },
            { 'starts_at.after': 'starts_at must be in the future.', 'starts_at.before': 'starts_at can be up to ' + MaintenanceWindow.MAX_DAYS_AHEAD + ' days ahead.' },
        );

        let window: MaintenanceWindow;
        try {
            window = await context.within(() =>
                ScheduledMaintenance.make().schedule(
                    machine,
                    context.user,
                    Carbon.parse(String(plan.starts_at)),
                    Math.trunc(Number(data.minutes)),
                    data.reason === undefined || data.reason === null ? null : String(data.reason),
                    bool(data.public),
                    String(plan.action ?? 'none'),
                ),
            );
        } catch (e) {
            if (!(e instanceof ValidationException)) throw e;
            throw new ToolError(Object.values(e.errors).flat().join(' '));
        }

        return {
            machine: { id: machine.id, name: machine.name },
            planned: await window.toCard(),
            note: window.public ? 'It shows as upcoming on the status page now.' : null,
        };
    }
}
