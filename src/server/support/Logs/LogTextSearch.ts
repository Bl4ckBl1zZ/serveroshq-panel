import { config } from '@/server/laravel/config';
import { LogEntry } from '@/server/models/LogEntry';

const FIRST_SLICE = 50_000;
type Slice = (lower: number, upper: number, limit: number) => Promise<LogEntry[]>;

/** Search unindexed filters newest first, leaving a cursor even if a slice has no matches. */
export class LogTextSearch {
    static async newest(connection: string, slice: Slice, limit: number, before: number | null, floor: number): Promise<[LogEntry[], number | null]> {
        let upper = before ?? Number(await LogEntry.query().onConnection(connection).max('id')) + 1;
        const deadline = performance.now() + Number(config('serveros.log_search_budget_ms', 2500));
        let size = FIRST_SLICE;
        const found: LogEntry[] = [];
        while (upper > floor) {
            const lower = Math.max(floor, upper - size);
            found.push(...await slice(lower, upper, limit - found.length));
            upper = lower;
            if (found.length >= limit) break;
            if (upper > floor && performance.now() >= deadline) return [found, upper];
            size = Math.min(2_000_000, size * 2);
        }
        return [found, null];
    }

    static async floor(connection: string, since: number): Promise<number | null> {
        const id = await LogEntry.query().onConnection(connection).where('logged_at', '>=', since).orderBy('logged_at').value('id');
        return id == null ? null : Math.max(0, Number(id) - FIRST_SLICE);
    }
}
