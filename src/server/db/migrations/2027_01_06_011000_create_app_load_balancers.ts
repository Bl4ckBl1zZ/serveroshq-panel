/**
 * database/migrations/2026_12_31_011000_create_app_load_balancers.php: load balancing state for
 * a scaled app. Which driver spreads traffic across its machines (the entry proxy, a Cloudflare
 * load balancer or proxied multi-origin DNS, dedicated edge proxies, a cloud provider's load
 * balancer, an external one, or a package's), the ids of what it made, the origins it last
 * synced and optional encrypted TLS material.
 *
 * A row is kept with machine_id null when its machine goes while a removal still fails, so
 * billed resources are never forgotten.
 *
 * An install that ran the PHP migration already has the table, so it's left alone (and so is a
 * database without the machines table, as the other migrations after the baseline do).
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { createTable, dropTableIfExists, hasTable } from './alter';
import type { TableSpec } from './blueprint';

export const APP_LOAD_BALANCERS: TableSpec = {
    name: 'app_load_balancers',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'machine_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'workspace_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'service', type: 'string', length: 255 },
        { name: 'driver', type: 'string', length: 60, default: 'entry_proxy' },
        { name: 'mode', type: 'string', length: 40, nullable: true },
        { name: 'integration_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'external_id', type: 'string', length: 255, nullable: true },
        { name: 'pool_id', type: 'string', length: 255, nullable: true },
        { name: 'monitor_id', type: 'string', length: 255, nullable: true },
        { name: 'region', type: 'string', length: 80, nullable: true },
        { name: 'hostname', type: 'string', length: 255, nullable: true },
        { name: 'address', type: 'string', length: 255, nullable: true },
        { name: 'origins', type: 'json', nullable: true },
        { name: 'config', type: 'json', nullable: true },
        { name: 'secrets', type: 'longText', nullable: true },
        { name: 'state', type: 'string', length: 24, default: 'idle' },
        { name: 'error', type: 'string', length: 500, nullable: true },
        { name: 'synced_at', type: 'timestamp', nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'app_lb_machine_service_unique', columns: ['machine_id', 'service'], unique: true },
        { name: 'app_lb_integration_index', columns: ['integration_id'] },
    ],
    foreign: [
        { name: 'app_load_balancers_machine_id_foreign', columns: ['machine_id'], on: 'machines', references: ['id'], onDelete: 'set null' },
        { name: 'app_load_balancers_workspace_id_foreign', columns: ['workspace_id'], on: 'workspaces', references: ['id'], onDelete: 'cascade' },
        { name: 'app_load_balancers_integration_id_foreign', columns: ['integration_id'], on: 'integrations', references: ['id'], onDelete: 'set null' },
    ],
};

export const createAppLoadBalancers: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'machines')) || !(await hasTable(db, 'integrations'))) return;
        if (!(await hasTable(db, APP_LOAD_BALANCERS.name))) await createTable(db, APP_LOAD_BALANCERS);
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        await dropTableIfExists(db, APP_LOAD_BALANCERS.name);
    },
};
