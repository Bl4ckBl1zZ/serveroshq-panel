/**
 * App\Support\Monitors\MonitorSettings (app/Support/Monitors/MonitorSettings.php): the
 * monitor form's rules, the plan's monitor limit, saving and pausing. Used by the
 * Monitors pages and the MCP monitor tools.
 *
 *   const data = await MonitorSettings.make().validate(input, workspace);
 *   await MonitorSettings.update(monitor, data);
 */
import { lookup } from 'node:dns/promises';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { filterIp } from '@/server/laravel/ip';
import { Rule, ValidationException, Validator } from '@/server/laravel/validation';
import { Monitor } from '@/server/models/Monitor';
import type { MonitorIncident } from '@/server/models/MonitorIncident';
import type { Workspace } from '@/server/models/Workspace';
import { Edition } from '@/server/support/Edition';
import { parseUrl } from '../Integrations/php';
import { type HostResolver, hostResolver } from './HostResolver';

export interface MonitorData {
    name: string;
    type: string;
    url: string | null;
    host: string | null;
    port: number | null;
    interval_seconds: number;
    timeout_seconds: number;
    expected_status: number | null;
    keyword: string | null;
    machine_id: number | null;
    alerts: boolean;
}

export class MonitorSettings {
    static readonly KEY = 'App\\Support\\Monitors\\MonitorSettings';

    constructor(private readonly resolver: HostResolver = hostResolver()) {}

    static make(): MonitorSettings {
        return app.make<MonitorSettings>(MonitorSettings.KEY, () => new MonitorSettings());
    }

    static async limitReached(workspace: Workspace): Promise<string | null> {
        const limit = workspace.monitorLimit();
        if ((await workspace.monitors().count()) < limit) return null;

        if (Edition.selfHosted()) {
            return `This install allows ${limit} monitors per workspace. Remove one, or ask whoever runs this install to raise SERVEROS_SELF_HOSTED_MONITORS.`;
        }

        return limit === 0 ? 'Choose a plan to add monitors.' : `Your plan includes ${limit} monitors. Remove one or upgrade to add more.`;
    }

    /** @throws ValidationException */
    async validate(input: Record<string, unknown>, workspace: Workspace): Promise<MonitorData> {
        const min = workspace.minMonitorInterval();
        const data = await Validator.make(
            input,
            {
                name: ['required', 'string', 'max:80'],
                type: ['required', Rule.in([...Monitor.TYPES])],
                url: ['nullable', 'required_if:type,http', 'string', 'max:2048', 'url:http,https'],
                host: ['nullable', 'required_if:type,tcp', 'string', 'max:255', 'regex:/^[A-Za-z0-9.:\\-\\[\\]]+$/'],
                port: ['nullable', 'required_if:type,tcp', 'integer', 'between:1,65535'],
                interval: ['required', 'integer', Rule.in([...Monitor.INTERVALS])],
                timeout: ['required', 'integer', 'between:2,30'],
                expected_status: ['nullable', 'integer', 'between:100,599'],
                keyword: ['nullable', 'string', 'max:200'],
                machine_id: ['nullable', 'integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
                alerts: ['required', 'boolean'],
            },
            {
                'url.url': 'Enter a full address, starting with http:// or https://.',
                'host.regex': 'Enter a hostname or an IP address.',
            },
        ).validate();

        const interval = Math.trunc(Number(data.interval));
        if (interval < min) {
            throw ValidationException.withMessages({
                interval: (Edition.selfHosted() ? 'This install checks at most every ' : 'Your plan checks at most every ') + (min >= 60 ? `${min / 60} minutes` : `${min} seconds`) + '.',
            });
        }

        const http = data.type === 'http';
        const host = http ? (parseUrl(String(data.url ?? ''))?.host ?? '') : String(data.host ?? '');
        if ((await this.resolver.resolve(host)).length === 0) {
            throw ValidationException.withMessages({
                [http ? 'url' : 'host']: filterIp(host.replace(/^\[+|\]+$/g, '')) || (await MonitorSettings.resolves(host)) ? 'Private and internal addresses can’t be monitored from the panel.' : `Couldn’t find ${host} in DNS.`,
            });
        }

        const keyword = typeof data.keyword === 'string' ? data.keyword.trim() : '';

        return {
            name: String(data.name).trim(),
            type: String(data.type),
            url: http ? String(data.url ?? '').trim() : null,
            host: http ? null : String(data.host ?? '').trim(),
            port: http ? null : Math.trunc(Number(data.port)),
            interval_seconds: interval,
            timeout_seconds: Math.min(Math.trunc(Number(data.timeout)), interval),
            expected_status: http && data.expected_status !== null && data.expected_status !== undefined ? Math.trunc(Number(data.expected_status)) : null,
            keyword: http && data.keyword !== null && data.keyword !== undefined && keyword !== '' ? keyword : null,
            machine_id: data.machine_id === null || data.machine_id === undefined ? null : Number(data.machine_id),
            alerts: Boolean(data.alerts) && data.alerts !== '0' && data.alerts !== 'false',
        };
    }

    static async update(monitor: Monitor, data: MonitorData): Promise<boolean> {
        const changedTarget = data.type !== monitor.type || data.url !== monitor.url || data.host !== monitor.host || data.port !== monitor.port;

        monitor.fill(data as unknown as Record<string, unknown>);
        if (changedTarget) {
            monitor.forceFill({ failures: 0, next_check_at: now(), ssl_checked_at: null, ssl_expires_at: null, ssl_alerted_at: null });
        }
        await monitor.save();

        return changedTarget;
    }

    static async pause(monitor: Monitor, paused: boolean): Promise<void> {
        if (paused) {
            const open = await monitor.openIncident().first();
            await (open as MonitorIncident | null)?.update({ resolved_at: now() });
            await monitor.forceFill({ paused: true, status: 'pending', failures: 0, status_changed_at: now() }).save();
        } else {
            await monitor.forceFill({ paused: false, next_check_at: now() }).save();
        }
    }

    /** dns_get_record($host, DNS_A | DNS_AAAA) ?: gethostbynamel($host): the host has an address at all. */
    private static async resolves(host: string): Promise<boolean> {
        try {
            return (await lookup(host, { all: true })).length > 0;
        } catch {
            return false;
        }
    }
}
