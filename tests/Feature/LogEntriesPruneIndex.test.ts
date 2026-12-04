/** tests/Feature/LogEntriesPruneIndexTest.php */
import { sql } from 'kysely';
import { expect, test } from 'vitest';
import { db } from '@/server/db';

test('log lines have an index on machine and time, so pruning one workspace reads only its own old lines', async () => {
    const indexes = (await sql<{ name: string }>`select name from pragma_index_list('log_entries')`.execute(db())).rows.map((row) => row.name);

    expect(indexes).toContain('log_entries_machine_id_logged_at_index');
});
