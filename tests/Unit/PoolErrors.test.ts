/** Losing a database connection is logged, and never ends the process. */
import { EventEmitter } from 'node:events';
import type { Pool } from 'pg';
import { expect, test } from 'vitest';
import { logLostConnections } from '@/server/db/poolErrors';

test('a lost connection is survived, in use and idle', () => {
    const pool = new EventEmitter();
    logLostConnections(pool as unknown as Pool);
    const client = new EventEmitter();
    pool.emit('connect', client);
    const lost = new Error('terminating connection due to administrator command');
    // An `error` event with no listener throws.
    expect(() => client.emit('error', lost)).not.toThrow();
    expect(() => pool.emit('error', lost, client)).not.toThrow();
});
