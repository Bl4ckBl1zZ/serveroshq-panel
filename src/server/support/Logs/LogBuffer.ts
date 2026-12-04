/**
 * App\Support\Logs\LogBuffer (app/Support/Logs/LogBuffer.php): log lines kept in the cache
 * while a workspace's own store can't be reached, in segments of 1000, at most 100k lines
 * for 7 days. `logs:flush-buffers` takes them out again every minute.
 *
 *   await LogBuffer.push(workspaceId, rows);
 *   const rows = await LogBuffer.take(workspaceId, 250);
 *
 * PHP keeps the segment counts as an int-keyed array in insertion order (head indexes can go
 * below zero); here they are a list of [index, count] pairs in that same order.
 */
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import type { LogRow } from './LogIngest';

interface Meta {
    head: number;
    tail: number;
    dropped: number;
    counts: [number, number][];
}

const SEGMENT = 1000;
const TTL_DAYS = 7;

const key = (workspaceId: number, what: string): string => `log-buffer:${workspaceId}:${what}`;
const sum = (counts: [number, number][]): number => counts.reduce((total, [, n]) => total + n, 0);
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
const isString = (value: unknown): value is string => typeof value === 'string';

export class LogBuffer {
    static readonly CAP = 100_000;

    static async push(workspaceId: number, rows: LogRow[]): Promise<void> {
        if (rows.length === 0) return;

        await LogBuffer.locked(workspaceId, async () => {
            const meta = await LogBuffer.meta(workspaceId);
            let rest = rows;

            const lastPair = meta.counts[meta.counts.length - 1];
            if (lastPair !== undefined && lastPair[1] < SEGMENT) {
                const index = meta.tail - 1;
                const segment = await LogBuffer.segment(workspaceId, index);
                const room = SEGMENT - segment.length;
                await LogBuffer.putSegment(workspaceId, index, [...segment, ...rest.slice(0, room)]);
                LogBuffer.setCount(meta, index, Math.min(SEGMENT, segment.length + rest.length));
                rest = rest.slice(room);
            }
            for (let i = 0; i < rest.length; i += SEGMENT) {
                const chunk = rest.slice(i, i + SEGMENT);
                await LogBuffer.putSegment(workspaceId, meta.tail, chunk);
                LogBuffer.setCount(meta, meta.tail, chunk.length);
                meta.tail++;
            }

            await LogBuffer.save(workspaceId, await LogBuffer.trim(workspaceId, meta));
        });
    }

    static async restore(workspaceId: number, rows: LogRow[]): Promise<void> {
        if (rows.length === 0) return;

        await LogBuffer.locked(workspaceId, async () => {
            const meta = await LogBuffer.meta(workspaceId);
            const chunks: LogRow[][] = [];
            for (let i = 0; i < rows.length; i += SEGMENT) chunks.push(rows.slice(i, i + SEGMENT));
            const added: [number, number][] = [];
            for (const chunk of chunks.reverse()) {
                meta.head--;
                await LogBuffer.putSegment(workspaceId, meta.head, chunk);
                added.unshift([meta.head, chunk.length]);
            }
            meta.counts = [...added, ...meta.counts.filter(([index]) => !added.some(([a]) => a === index))];

            await LogBuffer.save(workspaceId, await LogBuffer.trim(workspaceId, meta));
        });
    }

    static async take(workspaceId: number, limit: number): Promise<LogRow[]> {
        return LogBuffer.locked(workspaceId, async () => {
            const meta = await LogBuffer.meta(workspaceId);
            let taken: LogRow[] = [];

            while (meta.counts.length > 0 && taken.length < limit) {
                const index = meta.counts[0][0];
                const segment = await LogBuffer.segment(workspaceId, index);
                const want = limit - taken.length;
                taken = [...taken, ...segment.slice(0, want)];

                if (segment.length > want) {
                    const rest = segment.slice(want);
                    await LogBuffer.putSegment(workspaceId, index, rest);
                    meta.counts[0] = [index, rest.length];
                } else {
                    await Cache.forget(key(workspaceId, `seg:${index}`));
                    meta.counts.shift();
                    meta.head = index + 1;
                }
            }

            await LogBuffer.save(workspaceId, meta);

            return taken;
        });
    }

    static async size(workspaceId: number): Promise<number> {
        return sum((await LogBuffer.meta(workspaceId)).counts);
    }

    static async forgetMachine(workspaceId: number, machineId: number): Promise<number> {
        return LogBuffer.forget(workspaceId, (row) => row.machine_id === machineId);
    }

    static async forgetServices(workspaceId: number, machineId: number, services: string[]): Promise<number> {
        return LogBuffer.forget(workspaceId, (row) => row.machine_id === machineId && services.includes(row.service));
    }

    private static async forget(workspaceId: number, goes: (row: LogRow) => boolean): Promise<number> {
        if ((await LogBuffer.size(workspaceId)) === 0) return 0;

        return LogBuffer.locked(workspaceId, async () => {
            const meta = await LogBuffer.meta(workspaceId);
            let removed = 0;
            for (const pair of meta.counts) {
                const index = pair[0];
                const segment = await LogBuffer.segment(workspaceId, index);
                const kept = segment.filter((row) => !goes(row));
                if (kept.length === segment.length) continue;
                removed += segment.length - kept.length;
                await LogBuffer.putSegment(workspaceId, index, kept);
                pair[1] = kept.length;
            }
            await LogBuffer.save(workspaceId, meta);

            return removed;
        });
    }

    static async dropped(workspaceId: number): Promise<number> {
        return (await LogBuffer.meta(workspaceId)).dropped;
    }

    private static setCount(meta: Meta, index: number, count: number): void {
        const pair = meta.counts.find(([i]) => i === index);
        if (pair) pair[1] = count;
        else meta.counts.push([index, count]);
    }

    private static async trim(workspaceId: number, meta: Meta): Promise<Meta> {
        let over = sum(meta.counts) - LogBuffer.CAP;
        while (over > 0 && meta.counts.length > 0) {
            const [index, count] = meta.counts[0];

            if (count <= over) {
                await Cache.forget(key(workspaceId, `seg:${index}`));
                meta.counts.shift();
                meta.head = index + 1;
                meta.dropped += count;
                over -= count;
                continue;
            }

            await LogBuffer.putSegment(workspaceId, index, (await LogBuffer.segment(workspaceId, index)).slice(over));
            meta.counts[0] = [index, count - over];
            meta.dropped += over;
            over = 0;
        }

        return meta;
    }

    private static async locked<T>(workspaceId: number, callback: () => Promise<T>): Promise<T> {
        return Cache.lock(key(workspaceId, 'lock'), 30).block(10, callback);
    }

    private static async meta(workspaceId: number): Promise<Meta> {
        const meta = await Cache.get<unknown>(key(workspaceId, 'meta'));
        if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) return { head: 0, tail: 0, dropped: 0, counts: [] };
        const m = meta as Record<string, unknown>;
        const counts = Array.isArray(m.counts)
            ? (m.counts as unknown[]).filter((p): p is [number, number] => Array.isArray(p) && p.length === 2).map(([i, n]) => [Math.trunc(Number(i)), Math.trunc(Number(n))] as [number, number])
            : [];

        return {
            head: Math.trunc(Number(m.head ?? 0)),
            tail: Math.trunc(Number(m.tail ?? 0)),
            dropped: Math.trunc(Number(m.dropped ?? 0)),
            counts,
        };
    }

    private static async save(workspaceId: number, meta: Meta): Promise<void> {
        await Cache.put(key(workspaceId, 'meta'), meta as never, now().addDays(TTL_DAYS));
    }

    private static async segment(workspaceId: number, index: number): Promise<LogRow[]> {
        const stored = await Cache.get<unknown>(key(workspaceId, `seg:${index}`));
        const rows: LogRow[] = [];
        for (const row of Array.isArray(stored) ? stored : []) {
            if (row !== null && typeof row === 'object' && isInt(row.machine_id) && isInt(row.logged_at) && isString(row.service_key) && isString(row.service) && isString(row.level) && isString(row.stream) && isString(row.message)) {
                rows.push({ machine_id: row.machine_id, service_key: row.service_key, service: row.service, logged_at: row.logged_at, level: row.level, stream: row.stream, message: row.message });
            }
        }

        return rows;
    }

    private static async putSegment(workspaceId: number, index: number, rows: LogRow[]): Promise<void> {
        await Cache.put(key(workspaceId, `seg:${index}`), rows as never, now().addDays(TTL_DAYS));
    }
}
