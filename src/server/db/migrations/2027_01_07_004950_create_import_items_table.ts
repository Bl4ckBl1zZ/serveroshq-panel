/**
 * database/migrations/2026_12_31_004950_create_import_items_table.php: what moving an import
 * made in ServerOS, one row per Dokploy project, environment or service, so moving again picks
 * up only what isn't done; and when an import's services last started moving.
 *
 *   import_items        keyed by what it came from in Dokploy (project:<id>, environment:<id>,
 *                       <kind>:<id>), with the project, environment, node and deploy it made
 *   imports.moved_at
 *
 * An install that ran the PHP migration already has them, so each is left alone where it
 * exists (and a database without the imports table is left alone, as the other migrations
 * after the baseline do).
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumns, createTable, dropColumns, dropTableIfExists, hasColumn, hasTable } from './alter';
import type { TableSpec } from './blueprint';
import { IMPORTS_MOVED_AT } from './laterColumns';

export const IMPORT_ITEMS: TableSpec = {
    name: 'import_items',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'import_id', type: 'bigInteger', unsigned: true },
        { name: 'key', type: 'string', length: 160 },
        { name: 'project_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'environment_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'project_node_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'service', type: 'string', length: 63, nullable: true },
        { name: 'daemon_job_id', type: 'string', length: 36, nullable: true },
        { name: 'state', type: 'string', length: 16 },
        { name: 'error', type: 'text', nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'import_items_daemon_job_id_index', columns: ['daemon_job_id'] },
        { name: 'import_items_import_id_key_unique', columns: ['import_id', 'key'], unique: true },
    ],
    foreign: [
        { name: 'import_items_import_id_foreign', columns: ['import_id'], on: 'imports', references: ['id'], onDelete: 'cascade' },
        { name: 'import_items_project_id_foreign', columns: ['project_id'], on: 'projects', references: ['id'], onDelete: 'set null' },
        { name: 'import_items_environment_id_foreign', columns: ['environment_id'], on: 'project_environments', references: ['id'], onDelete: 'set null' },
        { name: 'import_items_project_node_id_foreign', columns: ['project_node_id'], on: 'project_nodes', references: ['id'], onDelete: 'set null' },
    ],
};

export const createImportItemsTable: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'imports'))) return;
        if (!(await hasTable(db, 'import_items'))) await createTable(db, IMPORT_ITEMS);
        if (!(await hasColumn(db, 'imports', 'moved_at'))) await addColumns(db, 'imports', [IMPORTS_MOVED_AT]);
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        if ((await hasTable(db, 'imports')) && (await hasColumn(db, 'imports', 'moved_at'))) await dropColumns(db, 'imports', ['moved_at']);
        await dropTableIfExists(db, 'import_items');
    },
};
