/**
 * MySQL 8 signs users in with caching_sha2_password. Over plain TCP, PHP's mysqlnd fetches the
 * server's RSA key for the first login; mysql2 refuses unless asked, so a stock MySQL 8.4 would
 * reject the panel until something else had logged in. Both pool builders ask for the key.
 */
import { afterEach, expect, test, vi } from 'vitest';
import { createDb } from '@/server/db';
import { connectionDb, purgeConnection } from '@/server/db/connections';
import { config } from '@tests/harness';

const pools = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock('mysql2', () => {
    const createPool = (options: Record<string, unknown>) => {
        pools.push(options);
        return {
            getConnection: (cb: (error: Error) => void) => cb(new Error('no server in this test')),
            end: (cb?: () => void) => cb?.(),
            on: () => undefined,
        };
    };
    return { createPool, default: { createPool } };
});

afterEach(() => {
    pools.length = 0;
});

test('the default connection fetches the server key, from a URL or from parts', async () => {
    await createDb({ driver: 'mysql', database: 'serveros', url: 'mysql://root:secret@127.0.0.1:3306/serveros' });
    await createDb({ driver: 'mysql', database: 'serveros', host: '127.0.0.1', port: 3306, username: 'root', password: 'secret' });

    expect(pools).toHaveLength(2);
    for (const options of pools) expect(options.allowPublicKeyRetrieval).toBe(true);
});

test('a named connection fetches the server key', async () => {
    config({ 'database.connections.mysql_gate': { driver: 'mysql', host: '127.0.0.1', port: 3306, database: 'serveros', username: 'root', password: 'secret' } });

    await expect(connectionDb('mysql_gate').selectNoFrom((eb) => eb.lit(1).as('one')).execute()).rejects.toThrow('no server in this test');
    await purgeConnection('mysql_gate');

    expect(pools).toHaveLength(1);
    expect(pools[0].allowPublicKeyRetrieval).toBe(true);
});
