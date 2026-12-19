import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import { PANEL_UPDATES_RUN_AT } from './laterColumns';

export const addRunAtToPanelUpdates: Migration = {
    async up(db) {
        if (!(await hasTable(db, 'panel_updates')) || (await hasColumn(db, 'panel_updates', 'run_at'))) return;
        await addColumns(db, 'panel_updates', [PANEL_UPDATES_RUN_AT]);
    },
    async down(db) {
        if (await hasColumn(db, 'panel_updates', 'run_at')) await dropColumns(db, 'panel_updates', ['run_at']);
    },
};
