/**
 * App\Support\Logs\LogQuota (app/Support/Logs/LogQuota.php): the lines a workspace may keep
 * per UTC day in our store. A workspace with its own store has no allowance.
 *
 *   const room = await LogQuota.take(workspace, rows.length);
 *   await LogQuota.today(workspace)   // { limit, kept, dropped, fullAt, resetsAt, exempt }
 */
import { Carbon } from '@/server/laravel/carbon';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Workspace } from '@/server/models/Workspace';
import { LogStore } from './LogStore';

export interface QuotaToday {
    limit: number;
    kept: number;
    dropped: number;
    fullAt: string | null;
    resetsAt: string;
    exempt: boolean;
}

const isNumeric = (value: unknown): boolean => (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));

export class LogQuota {
    static async take(workspace: Workspace, lines: number): Promise<number> {
        if (lines <= 0) return 0;
        if (await LogStore.isExternal(workspace)) return lines;

        const day = LogQuota.day();
        const kept = LogQuota.key(workspace, 'kept', day);
        await Cache.add(kept, 0, now().addDays(2));
        const total = Math.trunc(Number((await Cache.increment(kept, lines)) || 0));
        const room = Math.max(0, lines - Math.max(0, total - workspace.logLinesPerDay()));

        if (room < lines) {
            await Cache.decrement(kept, lines - room);
            const dropped = LogQuota.key(workspace, 'dropped', day);
            await Cache.add(dropped, 0, now().addDays(2));
            await Cache.increment(dropped, lines - room);
            await Cache.add(LogQuota.key(workspace, 'full-at', day), now().getTimestamp(), now().addDays(2));
        }

        return room;
    }

    static async today(workspace: Workspace): Promise<QuotaToday> {
        const day = LogQuota.day();
        const fullAt = await Cache.get(LogQuota.key(workspace, 'full-at', day));

        return {
            limit: workspace.logLinesPerDay(),
            kept: Math.trunc(Number((await Cache.get(LogQuota.key(workspace, 'kept', day), 0)) ?? 0)),
            dropped: Math.trunc(Number((await Cache.get(LogQuota.key(workspace, 'dropped', day), 0)) ?? 0)),
            fullAt: isNumeric(fullAt) ? Carbon.createFromTimestamp(Math.trunc(Number(fullAt))).toIso8601String() : null,
            resetsAt: now().addDays(1).startOfDay().toIso8601String(),
            exempt: await LogStore.isExternal(workspace),
        };
    }

    static async keptToday(workspace: Workspace | number): Promise<number> {
        return Math.trunc(Number((await Cache.get(LogQuota.key(workspace, 'kept', LogQuota.day()), 0)) ?? 0));
    }

    static async droppedToday(workspace: Workspace | number): Promise<number> {
        return Math.trunc(Number((await Cache.get(LogQuota.key(workspace, 'dropped', LogQuota.day()), 0)) ?? 0));
    }

    static async todayFor(ids: number[]): Promise<Record<number, { kept: number; dropped: number }>> {
        if (!ids.length) return {};
        const day = LogQuota.day();
        const keys = ids.map((id) => [LogQuota.key(id, 'kept', day), LogQuota.key(id, 'dropped', day)]);
        const values = await Cache.many(keys.flat());
        return Object.fromEntries(ids.map((id, i) => [id, { kept: Number(values[keys[i][0]] ?? 0), dropped: Number(values[keys[i][1]] ?? 0) }]));
    }

    private static day(): string {
        return now().format('Ymd');
    }

    private static key(workspace: Workspace | number, what: string, day: string): string {
        const id = workspace instanceof Workspace ? workspace.id : workspace;

        return `log-quota:${id}:${day}:${what}`;
    }
}
