/**
 * The queue: sync and database connections, retries/backoff/failure, unique jobs,
 * PendingDispatch options, after-commit/after-response, and Queue.fake's assertions.
 */
import { AssertionError } from 'node:assert';
import { describe, expect, it } from 'vitest';
import { baseDb, db, transaction } from '@/server/db';
import { setConfig } from '@/server/laravel/config';
import { Cache } from '@/server/laravel/cache';
import { freezeTime, time, travel } from '@/server/laravel/clock';
import { Model, registerModels } from '@/server/orm/Model';
import { Bus, dispatch, dispatchSync, Job, Queue, Worker, calculateBackoff, createPayload } from '@/server/queue';
import { UniqueLock } from '@/server/queue/UniqueLock';
import type { QueueJobHandle } from '@/server/queue/QueueJob';

const log: string[] = [];

class Ping extends Job {
    static override phpClass = 'Tests\\Jobs\\Ping';
    constructor(
        public label: string,
        public extra: Record<string, unknown> = {},
    ) {
        super();
    }
    override handle(): void {
        log.push(`ping:${this.label}:${this.attempts()}`);
    }
}

class Boom extends Job {
    static override phpClass = 'Tests\\Jobs\\Boom';
    override tries: number | null = 3;
    override backoff: number | number[] | null = [10, 60];
    constructor(public label = 'boom') {
        super();
    }
    override handle(): void {
        log.push(`boom:${this.attempts()}`);
        throw new Error(`exploded ${this.label}`);
    }
    override failed(error: unknown): void {
        log.push(`failed:${(error as Error).message}`);
    }
}

class Releaser extends Job {
    static override phpClass = 'Tests\\Jobs\\Releaser';
    override tries: number | null = 2;
    override async handle(): Promise<void> {
        log.push(`release:${this.attempts()}`);
        await this.release(30);
    }
}

class Unique extends Job {
    static override phpClass = 'Tests\\Jobs\\Unique';
    static override shouldBeUnique = true;
    override uniqueFor = 300;
    constructor(public machineId: number) {
        super();
    }
    override uniqueId(): string {
        return String(this.machineId);
    }
    override handle(): void {
        log.push(`unique:${this.machineId}`);
    }
}

class NotQueued extends Job {
    static override phpClass = 'Tests\\Jobs\\NotQueued';
    static override shouldQueue = false;
    constructor(public kind: string) {
        super();
    }
    override handle(): void {
        log.push(`now:${this.kind}`);
    }
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
interface Widget {
    id: number;
    name: string;
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
class Widget extends Model {
    static override table = 'widgets';
    static override phpClass = 'Tests\\Models\\Widget';
    static override guarded = [];
    static override timestamps = false;
}
registerModels([Widget]);

class TouchWidget extends Job {
    static override phpClass = 'Tests\\Jobs\\TouchWidget';
    constructor(public widget: Widget) {
        super();
    }
    override handle(): void {
        log.push(`widget:${this.widget.name}`);
    }
}

async function database(): Promise<void> {
    setConfig({ 'queue.default': 'database' });
    log.length = 0;
}

async function jobRows(): Promise<{ id: number; queue: string; attempts: number; reserved_at: number | null; available_at: number; payload: string }[]> {
    // db(): inside transaction() this reads through the open transaction (SQLite has one connection).
    return (await db().selectFrom('jobs').selectAll().orderBy('id').execute()) as never;
}

describe('sync connection', () => {
    it('runs the job at once, through a serialised copy', async () => {
        log.length = 0;
        await Ping.dispatch('a', { n: 1 });
        await dispatch(new Ping('b'));
        await dispatchSync(new Ping('c'));
        expect(log).toEqual(['ping:a:1', 'ping:b:1', 'ping:c:1']);
    });

    it('rethrows a failing job after calling its failed() method, like Laravel', async () => {
        log.length = 0;
        await expect(Boom.dispatch('x')).rejects.toThrow('exploded x');
        expect(log).toEqual(['boom:1', 'failed:exploded x']);
        expect(await baseDb().selectFrom('failed_jobs').selectAll().execute()).toHaveLength(0);
    });

    it('re-fetches models it carries, by id', async () => {
        log.length = 0;
        await baseDb().schema.createTable('widgets').addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement()).addColumn('name', 'varchar').execute();
        const widget = await Widget.create({ name: 'old' });
        const job = new TouchWidget(widget);
        expect(createPayload(job).data.properties.widget).toEqual({ '@model': 'Tests\\Models\\Widget', id: widget.id });
        await Widget.query().where('id', widget.id).update({ name: 'new' });
        await dispatch(job);
        expect(log).toEqual(['widget:new']);
    });

    it('runs jobs that are not ShouldQueue right away', async () => {
        log.length = 0;
        await NotQueued.dispatch('x');
        expect(log).toEqual(['now:x']);
    });

    it('dispatches without being awaited, on the next microtask', async () => {
        log.length = 0;
        void Ping.dispatch('later');
        expect(log).toEqual([]);
        await new Promise((r) => setTimeout(r, 10));
        expect(log).toEqual(['ping:later:1']);
    });
});

describe('database connection', () => {
    it('stores the payload in jobs with the job options', async () => {
        await database();
        await Boom.dispatch('stored').onQueue('agents');
        const [row] = await jobRows();
        const payload = JSON.parse(row.payload);
        expect(row.queue).toBe('agents');
        expect(row.attempts).toBe(0);
        expect(row.reserved_at).toBeNull();
        expect(payload).toMatchObject({
            displayName: 'Tests\\Jobs\\Boom',
            job: 'Illuminate\\Queue\\CallQueuedHandler@call',
            maxTries: 3,
            backoff: '10,60',
            timeout: null,
            data: { class: 'Tests\\Jobs\\Boom', properties: { label: 'stored', queue: 'agents' } },
        });
        expect(payload.uuid).toMatch(/^[0-9a-f-]{36}$/);
        expect(log).toEqual([]);
    });

    it('delays a job until its time', async () => {
        await database();
        await Ping.dispatch('delayed').delay(60);
        const [row] = await jobRows();
        expect(row.available_at - time()).toBeGreaterThanOrEqual(59);
        const worker = new Worker();
        expect(await worker.runNextJob('database', 'default')).toBe(false);
        travel(61_000);
        expect(await worker.runNextJob('database', 'default')).toBe(true);
        expect(log).toEqual(['ping:delayed:1']);
        expect(await jobRows()).toHaveLength(0);
    });

    it('releases a failing job with its backoff, then fails it for good after its tries', async () => {
        await database();
        freezeTime();
        await Boom.dispatch('db');
        const worker = new Worker();
        const options = { maxTries: 1, backoff: 0 };

        expect(await worker.runNextJob('database', 'default', options)).toBe(true);
        let [row] = await jobRows();
        expect(row.attempts).toBe(1);
        expect(row.available_at - time()).toBe(10);

        travel(10_000);
        await worker.runNextJob('database', 'default', options);
        [row] = await jobRows();
        expect(row.attempts).toBe(2);
        expect(row.available_at - time()).toBe(60);

        travel(60_000);
        await worker.runNextJob('database', 'default', options);
        expect(await jobRows()).toHaveLength(0);
        expect(log).toEqual(['boom:1', 'boom:2', 'boom:3', 'failed:exploded db']);

        const failed = (await baseDb().selectFrom('failed_jobs').selectAll().execute()) as { connection: string; queue: string; payload: string; exception: string }[];
        expect(failed).toHaveLength(1);
        expect(failed[0].connection).toBe('database');
        expect(failed[0].queue).toBe('default');
        expect(JSON.parse(failed[0].payload).displayName).toBe('Tests\\Jobs\\Boom');
        expect(failed[0].exception).toContain('exploded db');
    });

    it('uses the worker tries for jobs that set none', async () => {
        await database();
        class Flaky extends Job {
            static override phpClass = 'Tests\\Jobs\\Flaky';
            override handle(): void {
                log.push(`flaky:${this.attempts()}`);
                throw new Error('nope');
            }
        }
        await Flaky.dispatch();
        const worker = new Worker();
        for (let i = 0; i < 3; i++) await worker.runNextJob('database', 'default', { maxTries: 3 });
        expect(log).toEqual(['flaky:1', 'flaky:2', 'flaky:3']);
        expect(await jobRows()).toHaveLength(0);
        expect(await baseDb().selectFrom('failed_jobs').selectAll().execute()).toHaveLength(1);
    });

    it('keeps a released job with its attempts, and fails it once it has been attempted too often', async () => {
        await database();
        freezeTime();
        await Releaser.dispatch();
        const worker = new Worker();
        await worker.runNextJob('database', 'default');
        let [row] = await jobRows();
        expect(row.attempts).toBe(1);
        expect(row.available_at - time()).toBe(30);
        travel(30_000);
        await worker.runNextJob('database', 'default');
        [row] = await jobRows();
        expect(row.attempts).toBe(2);
        travel(30_000);
        await worker.runNextJob('database', 'default');
        expect(log).toEqual(['release:1', 'release:2']);
        expect(await jobRows()).toHaveLength(0);
        const [failed] = (await baseDb().selectFrom('failed_jobs').selectAll().execute()) as { exception: string }[];
        expect(failed.exception).toContain('has been attempted too many times');
    });

    it('stops the worker after a job runs past its timeout, as PHP kills the worker', async () => {
        await database();
        class Hangs extends Job {
            static override phpClass = 'Tests\\Jobs\\Hangs';
            override timeout: number | null = 0.05;
            override async handle(): Promise<void> {
                log.push('hangs');
                await new Promise((resolve) => setTimeout(resolve, 2000));
            }
        }
        await Hangs.dispatch();
        await Ping.dispatch('after');
        const exit = await new Worker().daemon('database', 'default', { sleep: 0.01, maxTries: 3 });
        expect(exit).toBe('timeout');
        // The overrun job is released for another try; the next job waits for a fresh worker.
        expect(log).toEqual(['hangs']);
        const rows = await jobRows();
        expect(rows).toHaveLength(2);
        const hung = rows.find((r) => JSON.parse(r.payload).displayName === 'Tests\\Jobs\\Hangs');
        expect(hung?.attempts).toBe(1);
        expect(hung?.reserved_at).toBeNull();
        expect(rows.find((r) => JSON.parse(r.payload).displayName === 'Tests\\Jobs\\Ping')?.attempts).toBe(0);
    });

    it('hands out a reservation again once retry_after has passed', async () => {
        await database();
        await Ping.dispatch('stuck');
        const queue = Queue.connection('database');
        const first = await queue.pop('default');
        expect(first?.attempts()).toBe(1);
        expect(await queue.pop('default')).toBeNull();
        travel(91_000);
        const again = (await queue.pop('default')) as QueueJobHandle;
        expect(again.attempts()).toBe(2);
        expect(again.getJobId()).toBe(first?.getJobId());
    });

    it('drops a job pushed in a transaction that rolls back, and writes it once one commits', async () => {
        await database();
        await expect(
            transaction(async () => {
                await Ping.dispatch('rolled back');
                throw new Error('rollback');
            }),
        ).rejects.toThrow('rollback');
        expect(await jobRows()).toHaveLength(0);
        await transaction(async () => {
            await Ping.dispatch('committed').afterCommit();
            expect(await jobRows()).toHaveLength(0);
        });
        expect(await jobRows()).toHaveLength(1);
    });

    it('reports the size of a queue and clears it', async () => {
        await database();
        await Ping.dispatch('1');
        await Ping.dispatch('2').onQueue('other');
        expect(await Queue.size('default')).toBe(1);
        expect(await Queue.size('other')).toBe(1);
        expect(await Queue.connection().clear('other')).toBe(1);
        expect(await Queue.size('other')).toBe(0);
    });
});

describe('deferred, null and failover connections', () => {
    it('runs a deferred job after the response, at once outside a request', async () => {
        log.length = 0;
        setConfig({ 'queue.default': 'deferred', 'queue.connections.deferred': { driver: 'deferred' }, 'queue.connections.background': { driver: 'background' } });
        await Ping.dispatch('deferred');
        await Ping.dispatch('background').onConnection('background');
        expect(log).toEqual(['ping:deferred:1', 'ping:background:1']);
    });

    it('drops jobs on the null connection', async () => {
        log.length = 0;
        setConfig({ 'queue.default': 'null', 'queue.connections.null': { driver: 'null' } });
        await Ping.dispatch('nowhere');
        expect(log).toEqual([]);
        expect(await Queue.size()).toBe(0);
    });

    it('pushes to the next connection when one refuses, and throws when all do', async () => {
        log.length = 0;
        Queue.extend('refusing', (name) => ({
            connectionName: name,
            getQueue: (q) => q ?? 'default',
            push: async () => {
                throw new Error('queue down');
            },
            later: async () => {
                throw new Error('queue down');
            },
            pushRaw: async () => {
                throw new Error('queue down');
            },
            size: async () => 0,
            pop: async () => null,
            clear: async () => 0,
        }));
        setConfig({
            'queue.default': 'failover',
            'queue.connections.down': { driver: 'refusing' },
            'queue.connections.failover': { driver: 'failover', connections: ['down', 'database'] },
            'queue.connections.only-down': { driver: 'failover', connections: ['down'] },
        });
        await Ping.dispatch('failed over');
        expect(await jobRows()).toHaveLength(1);
        await expect(Ping.dispatch('lost').onConnection('only-down')).rejects.toThrow('queue down');
    });
});

describe('unique jobs', () => {
    it('skips a second dispatch while the first holds the lock, even under the fake', async () => {
        Queue.fake();
        await Unique.dispatch(7);
        await Unique.dispatch(7);
        await Unique.dispatch(8);
        Queue.assertPushed(Unique, 2);
        expect(await Cache.lock('laravel_unique_job:Tests\\Jobs\\Unique:7').isLocked()).toBe(true);
    });

    it('releases the lock once the job ran', async () => {
        log.length = 0;
        await Unique.dispatch(9);
        await Unique.dispatch(9);
        expect(log).toEqual(['unique:9', 'unique:9']);
        expect(UniqueLock.getKey(new Unique(9))).toBe('laravel_unique_job:Tests\\Jobs\\Unique:9');
    });
});

describe('backoff', () => {
    it('picks the n-th value for the n-th attempt and repeats the last', () => {
        const handle = (attempts: number, backoff: string | number | null) =>
            ({ attempts: () => attempts, backoff: () => backoff }) as unknown as QueueJobHandle;
        expect(calculateBackoff(handle(1, '10,60'), { backoff: 0 })).toBe(10);
        expect(calculateBackoff(handle(2, '10,60'), { backoff: 0 })).toBe(60);
        expect(calculateBackoff(handle(5, '10,60'), { backoff: 0 })).toBe(60);
        expect(calculateBackoff(handle(1, 60), { backoff: 0 })).toBe(60);
        expect(calculateBackoff(handle(1, null), { backoff: 3 })).toBe(3);
    });
});

describe('after the response', () => {
    it('runs at once outside a request', async () => {
        log.length = 0;
        await NotQueued.dispatchAfterResponse('outside');
        expect(log).toEqual(['now:outside']);
    });

    it('runs at once when tests turn after-response dispatching off', async () => {
        log.length = 0;
        Bus.withoutDispatchingAfterResponses();
        await NotQueued.dispatchAfterResponse('off');
        expect(log).toEqual(['now:off']);
    });
});

describe('Queue.fake', () => {
    it('records pushes instead of running them', async () => {
        log.length = 0;
        Queue.fake();
        await Ping.dispatch('a');
        await Ping.dispatch('b').onQueue('agents');
        expect(log).toEqual([]);
        expect(Queue.pushed(Ping).map((j) => j.label)).toEqual(['a', 'b']);
        expect(Queue.pushed('Tests\\Jobs\\Ping', (j) => j.label === 'b')).toHaveLength(1);
    });

    it('assertPushed passes and fails as Laravel does', async () => {
        Queue.fake();
        await Ping.dispatch('a');
        Queue.assertPushed(Ping);
        Queue.assertPushed('Tests\\Jobs\\Ping');
        Queue.assertPushed(Ping, (j) => j.label === 'a');
        Queue.assertPushed(Ping, 1);
        expect(() => Queue.assertPushed(Boom)).toThrow(new AssertionError({ message: 'The expected [Tests\\Jobs\\Boom] job was not pushed.' }));
        expect(() => Queue.assertPushed(Ping, (j) => j.label === 'z')).toThrow('The expected [Tests\\Jobs\\Ping] job was not pushed.');
        expect(() => Queue.assertPushed(Ping, 2)).toThrow('The expected [Tests\\Jobs\\Ping] job was pushed 1 times instead of 2 times.');
    });

    it('assertPushedOn checks the queue', async () => {
        Queue.fake();
        await Ping.dispatch('a').onQueue('agents');
        Queue.assertPushedOn('agents', Ping);
        expect(() => Queue.assertPushedOn('default', Ping)).toThrow('was not pushed');
    });

    it('assertPushedTimes, assertNotPushed, assertNothingPushed and assertCount', async () => {
        Queue.fake();
        Queue.assertNothingPushed();
        Queue.assertCount(0);
        await Ping.dispatch('a');
        await Ping.dispatch('b');
        Queue.assertPushedTimes(Ping, 2);
        expect(() => Queue.assertPushedTimes(Ping, 1)).toThrow('pushed 2 times instead of 1 times');
        Queue.assertNotPushed(Boom);
        Queue.assertNotPushed(Ping, (j) => j.label === 'c');
        expect(() => Queue.assertNotPushed(Ping)).toThrow('The unexpected [Tests\\Jobs\\Ping] job was pushed.');
        expect(() => Queue.assertNothingPushed()).toThrow('The following jobs were pushed unexpectedly:\n\n- Tests\\Jobs\\Ping');
        Queue.assertCount(2);
        expect(() => Queue.assertCount(3)).toThrow('Expected 3 jobs to be pushed, but found 2 instead.');
    });

    it('fakes only the given jobs when told which', async () => {
        log.length = 0;
        Queue.fake([Boom]);
        await Boom.dispatch('faked');
        await Ping.dispatch('real');
        Queue.assertPushed(Boom);
        Queue.assertNotPushed(Ping);
        expect(log).toEqual(['ping:real:1']);
    });

    it('records dispatchSync too, like Laravel', async () => {
        Queue.fake();
        await dispatchSync(new Ping('sync'));
        Queue.assertPushed(Ping);
    });

    it('assertions need the fake', () => {
        expect(() => Queue.assertPushed(Ping)).toThrow('Queue is not faked');
    });
});
