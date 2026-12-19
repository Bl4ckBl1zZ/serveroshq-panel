import fs from 'node:fs';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { storagePath } from '@/server/laravel/paths';

export class Heartbeat {
    static readonly Scheduler = new Heartbeat('system:scheduler-heartbeat', 3);
    // A worker can spend 30 minutes on a single cleanup job.
    static readonly Worker = new Heartbeat('system:worker-heartbeat', 45);

    private constructor(readonly key: string, private readonly minutes: number) {}

    static queueNeedsWorker(): boolean {
        type Connection = { driver?: string; connections?: string[] };
        let queue = config<Connection>(`queue.connections.${config('queue.default')}`);
        if (queue?.driver === 'failover') queue = config<Connection>(`queue.connections.${queue.connections?.[0]}`);
        return !!queue?.driver && !['sync', 'deferred', 'background', 'null'].includes(queue.driver);
    }

    async record(): Promise<void> {
        await Cache.forever(this.key, now().getTimestamp());
    }

    async status() {
        const beat = await Cache.get<unknown>(this.key).catch(() => null);
        const at = typeof beat === 'number' || (typeof beat === 'string' && beat.trim()) ? Math.trunc(Number(beat)) : NaN;
        return {
            ok: Number.isFinite(at) && at > now().subMinutes(this.minutes).getTimestamp(),
            last_run: Number.isFinite(at) ? now().setTimestamp(at).toIso8601String() : null,
        };
    }

    async monitoredStatus() {
        if (this === Heartbeat.Worker && !Heartbeat.queueNeedsWorker()) return null;
        const status = await this.status();
        if (status.ok) return status;
        const marker = await fs.promises.stat(storagePath('framework/panel-started')).catch(() => null);
        let started = Math.floor((marker?.mtimeMs ?? 0) / 1000);
        if (this === Heartbeat.Worker && !status.last_run) {
            const first = await Cache.get<number>(this.key + ':started').catch(() => null);
            started = Math.max(started, first ?? now().getTimestamp());
        }
        return started > now().subMinutes(this.minutes).getTimestamp() ? null : status;
    }
}
