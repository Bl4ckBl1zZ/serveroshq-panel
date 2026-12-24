import type { Migration } from 'kysely/migration';
import { addColumns, dropColumns, hasColumn, hasTable } from './alter';
import { MACHINE_POLICIES_DOCKER_CLEANUP } from './laterColumns';

export const addDockerCleanupToMachinePolicies: Migration = {
    async up(db) {
        if (!(await hasTable(db, 'machine_policies')) || (await hasColumn(db, 'machine_policies', 'docker_cleanup'))) return;
        await addColumns(db, 'machine_policies', [MACHINE_POLICIES_DOCKER_CLEANUP]);
    },
    async down(db) {
        if (await hasColumn(db, 'machine_policies', 'docker_cleanup')) await dropColumns(db, 'machine_policies', ['docker_cleanup']);
    },
};
