/**
 * Reads, through the port's cache (CACHE_STORE=redis), the values the PHP panel put in Redis
 * (seed.php), and prints them as JSON for verify.ts.
 */
import { loadEnvFiles } from '@/server/laravel/env';

async function main(): Promise<void> {
    loadEnvFiles();
    const { Cache } = await import('@/server/laravel/cache');
    const { disconnectRedis } = await import('@/server/laravel/redis');
    const out = {
        string: await Cache.get('upgrade-sim:string'),
        array: await Cache.get('upgrade-sim:array'),
        incremented: await Cache.increment('upgrade-sim:number'),
    };
    console.log(JSON.stringify(out));
    await disconnectRedis();
}

main().then(
    () => process.exit(0),
    (e: unknown) => {
        console.error(e);
        process.exit(1);
    },
);
