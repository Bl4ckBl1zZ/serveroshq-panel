/**
 * Saves or restores every key of every Redis database (DUMP / RESTORE with the TTL), so the
 * upgrade simulation's checks can start again from the state the PHP panel left.
 *
 *   node --import tsx e2e/upgrade/redis-snapshot.ts save    <file.json>
 *   node --import tsx e2e/upgrade/redis-snapshot.ts restore <file.json>
 */
import fs from 'node:fs';
import Redis from 'ioredis';

const [mode, file] = process.argv.slice(2);
const options = { host: process.env.REDIS_HOST ?? '127.0.0.1', port: Number(process.env.REDIS_PORT ?? 6379), password: process.env.REDIS_PASSWORD || undefined };

async function main(): Promise<void> {
    if (mode === 'save') {
        const out: { db: number; key: string; ttl: number; value: string }[] = [];
        for (let db = 0; db < 16; db++) {
            const r = new Redis({ ...options, db });
            for (const key of await r.keys('*')) {
                const value = await r.dumpBuffer(key);
                if (!value) continue;
                out.push({ db, key, ttl: Math.max(0, await r.pttl(key)), value: value.toString('base64') });
            }
            r.disconnect();
        }
        fs.writeFileSync(file, JSON.stringify(out));
        console.log(`saved ${out.length} redis keys`);
        return;
    }
    const keys = JSON.parse(fs.readFileSync(file, 'utf8')) as { db: number; key: string; ttl: number; value: string }[];
    const admin = new Redis(options);
    await admin.flushall();
    admin.disconnect();
    for (let db = 0; db < 16; db++) {
        const mine = keys.filter((k) => k.db === db);
        if (!mine.length) continue;
        const r = new Redis({ ...options, db });
        for (const k of mine) await r.restore(k.key, k.ttl, Buffer.from(k.value, 'base64'), 'REPLACE');
        r.disconnect();
    }
    console.log(`restored ${keys.length} redis keys`);
}

main().then(
    () => process.exit(0),
    (e: unknown) => {
        console.error(e);
        process.exit(1);
    },
);
