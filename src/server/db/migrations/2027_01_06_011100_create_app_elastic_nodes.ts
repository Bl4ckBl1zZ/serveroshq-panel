/**
 * database/migrations/2026_12_31_011100_create_app_elastic_nodes.php: the cloud servers an app's
 * elastic scaling started for itself (ElasticNodes).
 *
 * A row is kept with machine_id null when the app's machine goes while its cloud server can't
 * be deleted yet, so the retry isn't lost. failed_at stays once its server is deleted, so
 * repeated failures pause new workers.
 *
 * An install that ran the PHP migration already has the table, so it's left alone (and so is a
 * database without the machines table, as the other migrations after the baseline do).
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { createTable, dropTableIfExists, hasTable } from './alter';
import type { TableSpec } from './blueprint';

export const APP_ELASTIC_NODES: TableSpec = {
    name: 'app_elastic_nodes',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'machine_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'service', type: 'string', length: 120 },
        { name: 'integration_id', type: 'bigInteger', unsigned: true },
        { name: 'integration_operation_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'node_machine_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'server_id', type: 'string', length: 120 },
        { name: 'name', type: 'string', length: 120 },
        { name: 'location', type: 'string', length: 80 },
        { name: 'server_type', type: 'string', length: 80 },
        { name: 'hourly_cost', type: 'decimal', precision: 10, scale: 4, nullable: true },
        { name: 'currency', type: 'string', length: 8, nullable: true },
        { name: 'state', type: 'string', length: 24, default: 'provisioning' },
        { name: 'error', type: 'string', length: 500, nullable: true },
        { name: 'failed_at', type: 'timestamp', nullable: true },
        { name: 'idle_since', type: 'timestamp', nullable: true },
        { name: 'ready_at', type: 'timestamp', nullable: true },
        { name: 'terminated_at', type: 'timestamp', nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'app_elastic_nodes_machine_id_service_state_index', columns: ['machine_id', 'service', 'state'] },
        { name: 'app_elastic_nodes_integration_id_server_id_index', columns: ['integration_id', 'server_id'] },
        { name: 'app_elastic_nodes_node_machine_id_index', columns: ['node_machine_id'] },
    ],
    foreign: [
        { name: 'app_elastic_nodes_machine_id_foreign', columns: ['machine_id'], on: 'machines', references: ['id'], onDelete: 'set null' },
        { name: 'app_elastic_nodes_integration_id_foreign', columns: ['integration_id'], on: 'integrations', references: ['id'], onDelete: 'cascade' },
        {
            name: 'app_elastic_nodes_integration_operation_id_foreign',
            columns: ['integration_operation_id'],
            on: 'integration_operations',
            references: ['id'],
            onDelete: 'set null',
        },
        { name: 'app_elastic_nodes_node_machine_id_foreign', columns: ['node_machine_id'], on: 'machines', references: ['id'], onDelete: 'set null' },
    ],
};

export const createAppElasticNodes: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'machines')) || !(await hasTable(db, 'integrations')) || !(await hasTable(db, 'integration_operations'))) return;
        if (!(await hasTable(db, APP_ELASTIC_NODES.name))) await createTable(db, APP_ELASTIC_NODES);
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        await dropTableIfExists(db, APP_ELASTIC_NODES.name);
    },
};
