/** tests/Feature/MachineSamplesReadingsIndexTest.php */
import { sql } from 'kysely';
import { expect, test } from 'vitest';
import { db } from '@/server/db';

test('machine samples have an index on machine and time that carries the readings, so the machine page reads a month of traffic without visiting every table page', async () => {
    const { rows } = await sql<{ name: string }>`select name from pragma_index_info('machine_samples_machine_id_ts_readings_index')`.execute(db());

    expect(rows.map((row) => row.name)).toEqual(['machine_id', 'ts', 'cpu', 'cpu_max', 'mem_used', 'mem_max', 'disk_percent', 'net_rx', 'net_tx']);
});
