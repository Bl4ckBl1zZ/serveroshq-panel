import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import { DAEMON_JOBS_ACKNOWLEDGED_AT } from './laterColumns';

export const addAcknowledgedAtToDaemonJobs: Migration = {
    async up(db) {
        if (!(await hasTable(db, 'daemon_jobs')) || (await hasColumn(db, 'daemon_jobs', 'acknowledged_at'))) return;
        await addColumns(db, 'daemon_jobs', [DAEMON_JOBS_ACKNOWLEDGED_AT]);
    },
    async down(db) {
        if (await hasColumn(db, 'daemon_jobs', 'acknowledged_at')) await dropColumns(db, 'daemon_jobs', ['acknowledged_at']);
    },
};
