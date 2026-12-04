/** App\Mcp\Tools\Monitor\MonitorInput: the create/update arguments turned into MonitorSettings input. */
import { parseUrlHost } from '@/server/laravel/php';
import { Rule, Validator } from '@/server/laravel/validation';
import { Monitor } from '@/server/models/Monitor';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';

const mbSubstr = (value: string, length: number) => Array.from(value).slice(0, length).join('');
const isNumeric = (value: unknown) => (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));
const blank = (value: unknown) => value === null || value === undefined || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);

export const MonitorInput = {
    phpClass: 'App\\Mcp\\Tools\\Monitor\\MonitorInput',

    properties(): Record<string, JsonSchema> {
        return {
            name: Schema.string('What to call it, like “Shop” (up to 80 characters).', null, 80),
            type: Schema.string('http checks a URL; tcp checks that a port accepts connections. Taken from what you give when left out: url means http, host and port mean tcp.', [...Monitor.TYPES]),
            url: Schema.string('For http: the full address, starting with http:// or https://. It must be reachable from the internet: private and internal addresses are refused.', null, 2048),
            host: Schema.string('For tcp: a public hostname or IP address (private and internal addresses are refused).', null, 255),
            port: Schema.integer('For tcp: the port, 1–65535.', 1, 65535),
            interval: {
                ...Schema.integer('Seconds between checks: 30, 60, 180, 300, 600 or 1800, no shorter than the plan allows (list_monitors shows plan.minIntervalSeconds).'),
                enum: [...Monitor.INTERVALS],
            },
            timeout: Schema.integer('Seconds to wait for an answer before it counts as failed, 2–30 (never more than the interval).', 2, 30),
            expected_status: Schema.integer('For http: the exact status code that counts as up, like 200. Left out (or 0) any 2xx or 3xx counts; redirects aren’t followed.', 0, 599),
            keyword: Schema.string('For http: text the page must contain (any case) to count as up. An empty string clears it.', null, 200),
            machine: Schema.machine('The machine it belongs to, by id or name, so it shows on that machine and its alerts hold off while the machine is in maintenance. An empty string or “none” unlinks it.'),
            alerts: Schema.boolean('Send alerts when it goes down and comes back (default true). Where they go is the workspace’s alert settings.'),
        };
    },

    async from(context: McpContext, args: Record<string, unknown>, current: Monitor | null = null): Promise<Record<string, unknown>> {
        await Validator.make(
            args,
            {
                type: ['nullable', Rule.in([...Monitor.TYPES])],
                interval: ['nullable', 'integer', Rule.in([...Monitor.INTERVALS])],
                expected_status: ['nullable', 'integer'],
                machine: [
                    'nullable',
                    (_attribute: string, value: unknown, fail: (message: string) => void): void => {
                        if (typeof value !== 'string' && !(typeof value === 'number' && Number.isInteger(value))) {
                            fail('The machine must be an id or a name.');
                        }
                    },
                ],
            } as never,
            {
                'type.in': 'type must be http or tcp.',
                'interval.in': 'interval must be one of ' + Monitor.INTERVALS.join(', ') + ' seconds.',
            },
        ).validate();

        const given = (key: string) => Object.prototype.hasOwnProperty.call(args, key);
        const input: Record<string, unknown> =
            current !== null
                ? {
                      name: current.name,
                      type: current.type,
                      url: current.url,
                      host: current.host,
                      port: current.port,
                      interval: current.interval_seconds,
                      timeout: current.timeout_seconds,
                      expected_status: current.expected_status,
                      keyword: current.keyword,
                      machine_id: current.machine_id,
                      alerts: current.alerts,
                  }
                : {
                      interval: Math.max(60, context.workspace.minMonitorInterval()),
                      timeout: 10,
                      machine_id: null,
                      alerts: true,
                  };

        for (const key of ['name', 'url', 'host', 'port', 'interval', 'timeout', 'keyword', 'alerts']) {
            if (given(key)) input[key] = args[key];
        }

        if (given('expected_status')) {
            const value = args.expected_status;
            input.expected_status = value === null || value === 0 || value === '0' || value === '' ? null : value;
        }

        if (given('machine')) {
            const machine = String(args.machine ?? '').trim();
            input.machine_id = machine === '' || machine.toLowerCase() === 'none' ? null : (await context.machine(machine)).id;
        }

        if (given('type') && args.type !== null) {
            input.type = args.type;
        } else if (given('url') && !given('host') && !given('port')) {
            input.type = 'http';
        } else if ((given('host') || given('port')) && !given('url')) {
            input.type = 'tcp';
        }

        if (current === null && blank(input.name)) {
            const suggested = MonitorInput.suggestName(input);
            if (suggested !== null) input.name = suggested;
        }

        return input;
    },

    suggestName(input: Record<string, unknown>): string | null {
        if (input.type === 'tcp') {
            return typeof input.host === 'string' && input.host.trim() !== '' && isNumeric(input.port) ? mbSubstr(input.host.trim() + ':' + Math.trunc(Number(input.port)), 80) : null;
        }

        const host = typeof input.url === 'string' ? parseUrlHost(input.url.trim()) : null;

        return typeof host === 'string' && host !== '' ? mbSubstr(host.replace(/^www\./, ''), 80) : null;
    },
};
