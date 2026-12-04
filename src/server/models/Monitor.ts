/**
 * App\Models\Monitor (app/Models/Monitor.php), table `monitors`.
 *
 * `daily` keeps [checks, passed, total ms of passed checks] per 'Y-m-d' day for
 * the last DAYS days.
 */
import { Model } from '@/server/orm/Model';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import type { BelongsTo, HasMany, HasOne } from '@/server/orm/relations';
import { Machine } from './Machine';
import { MonitorCheck } from './MonitorCheck';
import { MonitorIncident } from './MonitorIncident';
import { Workspace } from './Workspace';

/** PHP round(): half away from zero, after pre-rounding to 15 significant digits. */
function phpRound(value: number, precision = 0): number {
    const f = 10 ** precision;
    const scaled = Number((value * f).toPrecision(15));
    return (Math.sign(scaled) * Math.round(Math.abs(scaled))) / f;
}

export interface MonitorAttributes {
    id: number;
    workspace_id: number;
    machine_id: number | null;
    name: string;
    type: string;
    url: string | null;
    host: string | null;
    port: number | null;
    interval_seconds: number;
    timeout_seconds: number;
    expected_status: number | null;
    keyword: string | null;
    paused: boolean;
    alerts: boolean;
    status: string;
    failures: number;
    next_check_at: Carbon | null;
    last_checked_at: Carbon | null;
    last_response_ms: number | null;
    last_error: string | null;
    status_changed_at: Carbon | null;
    ssl_expires_at: Carbon | null;
    ssl_checked_at: Carbon | null;
    ssl_alerted_at: Carbon | null;
    daily: Record<string, [number, number, number]> | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    muted_until: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface Monitor extends MonitorAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Monitor extends Model {
    static override table = 'monitors';
    static override phpClass = 'App\\Models\\Monitor';
    static override guarded = ['id', 'workspace_id', 'daily'];
    static override casts = {
        paused: 'boolean',
        alerts: 'boolean',
        next_check_at: 'datetime',
        last_checked_at: 'datetime',
        status_changed_at: 'datetime',
        ssl_expires_at: 'datetime',
        ssl_checked_at: 'datetime',
        ssl_alerted_at: 'datetime',
        muted_until: 'datetime',
        daily: 'array',
    } as const;

    static readonly TYPES = ['http', 'tcp'] as const;
    static readonly INTERVALS = [30, 60, 180, 300, 600, 1800] as const;
    static readonly CONFIRM_AFTER = 2;
    static readonly DAYS = 90;
    static readonly SSL_WARN_DAYS = 14;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    checks(): HasMany<MonitorCheck> {
        return this.hasMany(MonitorCheck, 'monitor_id', 'id');
    }

    incidents(): HasMany<MonitorIncident> {
        return this.hasMany(MonitorIncident, 'monitor_id', 'id');
    }

    openIncident(): HasOne<MonitorIncident> {
        return this.hasOne(MonitorIncident, 'monitor_id', 'id').whereNull('resolved_at').latest('started_at');
    }

    /** Async: reads the `machine` relation (Machine::inMaintenance). */
    async muted(): Promise<boolean> {
        if (this.muted_until != null && this.muted_until.isFuture()) return true;
        if (this.machine_id == null) return false;
        const machine = await this.related<Machine | null>('machine');
        return machine?.inMaintenance() === true;
    }

    target(): string {
        return this.type === 'tcp' ? `${this.host ?? ''}:${this.port ?? ''}` : String(this.url ?? '');
    }

    isHttps(): boolean {
        return this.type === 'http' && String(this.url ?? '').toLowerCase().startsWith('https://');
    }

    recordDay(ok: boolean, ms: number | null, at: Carbon | null = null): void {
        const when = at ?? now();
        const daily: Record<string, [number, number, number]> = { ...(this.daily ?? {}) };
        const day = when.toDateString();
        const [checks, passed, total] = daily[day] ?? [0, 0, 0];
        daily[day] = [checks + 1, passed + (ok ? 1 : 0), total + (ok ? Math.trunc(ms ?? 0) : 0)];

        const cutoff = when.copy().subDays(Monitor.DAYS - 1).toDateString();
        const kept = Object.keys(daily)
            .filter((d) => d >= cutoff)
            .sort();

        this.daily = Object.fromEntries(kept.map((d) => [d, daily[d]]));
    }

    uptime(days: number): number | null {
        const cutoff = now().subDays(days - 1).toDateString();
        let checks = 0;
        let ok = 0;

        for (const [day, [c, o]] of Object.entries(this.daily ?? {})) {
            if (day >= cutoff) {
                checks += c;
                ok += o;
            }
        }

        return checks === 0 ? null : phpRound((ok / checks) * 100, 3);
    }

    days(days: number): { day: string; percent: number | null }[] {
        const daily = this.daily ?? {};
        const out: { day: string; percent: number | null }[] = [];
        for (let i = days - 1; i >= 0; i--) {
            const day = now().subDays(i).toDateString();
            const [checks, ok] = daily[day] ?? [0, 0];
            out.push({ day, percent: checks === 0 ? null : phpRound((ok / checks) * 100, 2) });
        }
        return out;
    }

    toPageProps(): Record<string, unknown> {
        return {
            id: this.id,
            name: this.name,
            type: this.type,
            url: this.url,
            host: this.host,
            port: this.port,
            target: this.target(),
            machineId: this.machine_id,
            interval: this.interval_seconds,
            timeout: this.timeout_seconds,
            expectedStatus: this.expected_status,
            keyword: this.keyword,
            paused: this.paused,
            alerts: this.alerts,
            status: this.paused ? 'paused' : this.status,
            since: this.status_changed_at?.toIso8601String() ?? null,
            lastCheckedAt: this.last_checked_at?.toIso8601String() ?? null,
            responseMs: this.last_response_ms,
            error: this.last_error,
            sslExpiresAt: this.ssl_expires_at?.toIso8601String() ?? null,
            mutedUntil: this.muted_until?.isFuture() ? this.muted_until.toIso8601String() : null,
            uptime30: this.uptime(30),
            days: this.days(30).map((d) => d.percent),
        };
    }
}
