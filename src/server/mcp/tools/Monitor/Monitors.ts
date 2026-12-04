/**
 * App\Mcp\Tools\Monitor\Monitors: finding a monitor by id or name, and the rows the monitor
 * tools return. `muted()` reads the machine relation, so row(), detail() and alerts() are async.
 */
import { sql } from 'kysely';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import type { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { ToolError } from '../../ToolError';

type Fail = (message: string) => void;

const lower = (value: string) => value.toLowerCase();

export const Monitors = {
    phpClass: 'App\\Mcp\\Tools\\Monitor\\Monitors',

    STATUSES: ['up', 'down', 'pending', 'paused'],

    query(context: McpContext) {
        return Monitor.query().where('workspace_id', context.workspace.id).with('machine');
    },

    async find(context: McpContext, reference: unknown): Promise<Monitor> {
        const ref = String(reference ?? '').trim();
        if (ref === '') {
            throw new ToolError('Say which monitor: its id or name. list_monitors shows them.');
        }

        if (/^\d+$/.test(ref)) {
            const monitor = (await Monitors.query(context).find(Number(ref))) as Monitor | null;
            if (monitor !== null) return monitor;
        }

        const matches = (await Monitors.query(context).whereRaw(sql`lower(name) = ${lower(ref)}`).get()) as Monitor[];
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) {
            throw new ToolError(`Several monitors are called “${ref}”: ` + matches.map((m) => `#${m.id} (${m.target()})`).join(', ') + '. Use the id.');
        }

        const close = await Monitors.query(context)
            .whereRaw(sql`lower(name) like ${'%' + lower(ref) + '%'}`)
            .orderBy('name')
            .limit(5)
            .pluck<string>('name');

        throw new ToolError(`No monitor “${ref}” in ${context.workspace.name}.` + (close.length > 0 ? ' Did you mean: ' + close.join(', ') + '?' : ' list_monitors shows them.'));
    },

    async row(monitor: Monitor, context: McpContext): Promise<Record<string, unknown>> {
        return {
            id: monitor.id,
            name: monitor.name,
            type: monitor.type,
            target: monitor.target(),
            status: monitor.paused ? 'paused' : monitor.status,
            since: monitor.status_changed_at?.toIso8601String() ?? null,
            lastCheckedAt: monitor.last_checked_at?.toIso8601String() ?? null,
            responseMs: monitor.last_response_ms,
            error: monitor.last_error,
            uptime: {
                last7Days: monitor.uptime(7),
                last30Days: monitor.uptime(30),
            },
            intervalSeconds: monitor.interval_seconds,
            paused: monitor.paused,
            alerts: await Monitors.alerts(monitor),
            certificateExpiresAt: monitor.isHttps() ? (monitor.ssl_expires_at?.toIso8601String() ?? null) : null,
            machine: await Monitors.machine(monitor, context),
            url: context.url(`/monitors/${monitor.id}`),
        };
    },

    async detail(monitor: Monitor, context: McpContext): Promise<Record<string, unknown>> {
        return {
            ...(await Monitors.row(monitor, context)),
            settings: Monitors.settings(monitor),
            createdAt: monitor.created_at?.toIso8601String() ?? null,
        };
    },

    settings(monitor: Monitor): Record<string, unknown> {
        return {
            type: monitor.type,
            url: monitor.url,
            host: monitor.host,
            port: monitor.port,
            intervalSeconds: monitor.interval_seconds,
            timeoutSeconds: monitor.timeout_seconds,
            expectedStatus: monitor.expected_status,
            keyword: monitor.keyword,
            machineId: monitor.machine_id,
            alerts: monitor.alerts,
        };
    },

    async alerts(monitor: Monitor): Promise<{ enabled: boolean; muted: boolean; mutedUntil: string | null; machineMaintenanceUntil: string | null }> {
        const machine = monitor.machine_id !== null ? await monitor.related<Machine | null>('machine') : null;
        const maintenance = machine?.inMaintenance() === true;

        return {
            enabled: monitor.alerts,
            muted: await monitor.muted(),
            mutedUntil: monitor.muted_until?.isFuture() ? monitor.muted_until.toIso8601String() : null,
            machineMaintenanceUntil: maintenance ? (machine!.maintenance_until?.toIso8601String() ?? null) : null,
        };
    },

    async machine(monitor: Monitor, context: McpContext): Promise<{ id: number; name: string; url: string } | null> {
        const machine = monitor.machine_id !== null ? await monitor.related<Machine | null>('machine') : null;

        return machine ? { id: machine.id, name: machine.name, url: context.url(`/machines/${machine.id}`) } : null;
    },

    confirm(args: Record<string, unknown>, monitor: Monitor): void {
        const given = args.confirm;
        if (typeof given !== 'string' || given.trim() === '') {
            throw new ToolError(`This can’t be undone. Check with the person first, then call again with confirm set to the monitor’s name exactly: “${monitor.name}”.`);
        }
        if (given.trim() !== monitor.name) {
            throw new ToolError(`confirm doesn’t match. It must be the monitor’s name exactly: “${monitor.name}”. Nothing was changed.`);
        }
    },

    async throttle(context: McpContext, action: string, perMinute: number, message: string): Promise<void> {
        const key = `mcp-monitors:${action}:${context.workspace.id}:${context.user.id}`;
        if (await RateLimiter.tooManyAttempts(key, perMinute)) {
            throw new ToolError(message + ' Try again in ' + (await RateLimiter.availableIn(key)) + ' s.');
        }
        await RateLimiter.hit(key, 60);
    },

    reference(): (attribute: string, value: unknown, fail: Fail) => void {
        return (attribute, value, fail) => {
            const isInt = typeof value === 'number' && Number.isInteger(value);
            if (!(typeof value === 'string' && value.trim() !== '') && !isInt) {
                fail(`The ${attribute} must be an id or a name.`);
            }
        };
    },

    schema(): JsonSchema {
        return Schema.string('The monitor: its id or its name (as list_monitors shows).', null, 120);
    },
};
