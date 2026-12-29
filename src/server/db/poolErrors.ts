import type { Pool } from 'pg';

/**
 * PostgreSQL closing a connection (a restart, a dropped network) is an `error` event on its client, and
 * for an idle one on the pool too. Node ends the process on one nobody listens for. The pool drops the
 * client by itself: a query that was using it fails, and the next one connects again.
 */
export function logLostConnections(pool: Pool): Pool {
    pool.on('connect', (client) => {
        client.on('error', (error) => {
            void import('@/server/log').then(({ Log }) => Log.warning(`Database: a connection was lost (${error.message}).`));
        });
    });
    pool.on('error', () => {}); // logged above
    return pool;
}
