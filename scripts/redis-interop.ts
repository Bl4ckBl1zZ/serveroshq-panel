/**
 * The Next port's side of the Redis interop check (port/oracle/probes/redis_interop.sh):
 *   write  puts cache values, takes a lock and queues a job;
 *   read   prints what Laravel wrote (cache values, its lock, its queued job) as JSON.
 */
import { loadEnvFiles } from '@/server/laravel/env';

async function main(): Promise<void> {
    loadEnvFiles();
    const { Cache } = await import('@/server/laravel/cache');
    const { Queue } = await import('@/server/queue');
    const { disconnectRedis } = await import('@/server/laravel/redis');
    const { SendNtfy } = await import('@/server/jobs/SendNtfy');
    const cache = Cache.store('redis');
    const mode = process.argv[2] ?? 'read';
    if (mode === 'write') {
        await cache.put('node-string', 'from node', 600);
        await cache.put('node-number', 9, 600);
        await cache.forever('node-array', { name: 'db-01', ports: [5432], ok: false });
        await cache.put('node-digits', '007', 600);
        await cache.lock('node-lock', 120, 'node-owner').get();
        await Queue.connection('redis').push(new SendNtfy('From Node', 'queued by the port'));
        console.log(JSON.stringify({ written: true }));
    } else {
        const job = await Queue.connection('redis').pop();
        console.log(
            JSON.stringify({
                string: await cache.get('php-string'),
                number: await cache.get('php-number'),
                array: await cache.get('php-array'),
                php_lock_taken: !(await cache.lock('php-lock', 10).get()),
                php_lock_released: await cache.restoreLock('php-lock', 'php-owner').release(),
                popped: job ? { name: job.resolveName(), attempts: job.attempts() } : null,
            }),
        );
        await job?.delete();
    }
    await disconnectRedis();
}

main().then(
    () => process.exit(0),
    (e: unknown) => {
        console.error(e);
        process.exit(1);
    },
);
