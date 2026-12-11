/**
 * database/migrations/2026_12_31_003000_create_netbird_tables.php: the peers on a connected
 * NetBird account as last seen, and the machine each one is.
 *
 *   netbird_peers  one per peer, unique by (integration_id, peer_id); machine_id is set
 *                  null when the machine goes.
 *
 * An install that ran the PHP migration already has the table, so it's left alone, and so is
 * a database without the integrations and machines tables it points at.
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { createTable, dropTableIfExists, hasTable } from './alter';
import type { TableSpec } from './blueprint';

export const NETBIRD_PEERS: TableSpec = {
    name: 'netbird_peers',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'integration_id', type: 'bigInteger', unsigned: true },
        { name: 'machine_id', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'peer_id', type: 'string', length: 64 },
        { name: 'name', type: 'string', length: 255 },
        { name: 'hostname', type: 'string', length: 255 },
        { name: 'ip', type: 'string', length: 45, nullable: true },
        { name: 'ipv6', type: 'string', length: 45, nullable: true },
        { name: 'dns_label', type: 'string', length: 255, nullable: true },
        { name: 'os', type: 'string', length: 40, nullable: true },
        { name: 'version', type: 'string', length: 80, nullable: true },
        { name: 'groups', type: 'json', nullable: true },
        { name: 'connection_ip', type: 'string', length: 45, nullable: true },
        { name: 'connected', type: 'boolean', nullable: true },
        { name: 'linked_by', type: 'string', length: 20, nullable: true },
        { name: 'created_at_peer', type: 'timestamp', nullable: true },
        { name: 'last_seen_at', type: 'timestamp', nullable: true },
        { name: 'synced_at', type: 'timestamp', nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'netbird_peers_integration_id_peer_id_unique', columns: ['integration_id', 'peer_id'], unique: true },
        { name: 'netbird_peers_machine_id_index', columns: ['machine_id'] },
    ],
    foreign: [
        { name: 'netbird_peers_integration_id_foreign', columns: ['integration_id'], on: 'integrations', references: ['id'], onDelete: 'cascade' },
        { name: 'netbird_peers_machine_id_foreign', columns: ['machine_id'], on: 'machines', references: ['id'], onDelete: 'set null' },
    ],
};

export const createNetbirdTables: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'integrations')) || !(await hasTable(db, 'machines'))) return;
        if (!(await hasTable(db, 'netbird_peers'))) await createTable(db, NETBIRD_PEERS);
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        await dropTableIfExists(db, 'netbird_peers');
    },
};
