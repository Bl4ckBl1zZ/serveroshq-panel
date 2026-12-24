/**
 * database/migrations/2026_12_19_000000_create_machine_moves_tables.php and the three after it
 * (destination_stopped and receiver_tries, then mode and clone): moving a machine's apps, or the whole
 * machine, onto another machine. The source is never changed until the switch, and never deleted.
 *
 *   machine_moves         one per move, with its state, the key data is sent with, and what it
 *                         stopped, opened and handed over
 *   machine_move_apps     the apps it moves
 *   machine_move_copies   the data of each app, sent over and restored
 *
 * An install that ran the PHP migrations already has them, so a table that exists is left alone,
 * and gets only the columns it's missing.
 */
import type { Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { addColumnAfter, createTable, dropTableIfExists, hasColumn, hasTable } from './alter';
import type { TableSpec } from './blueprint';

export const MACHINE_MOVES: TableSpec = {
    name: 'machine_moves',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'workspace_id', type: 'bigInteger', unsigned: true },
        { name: 'from_machine_id', type: 'bigInteger', unsigned: true },
        { name: 'to_machine_id', type: 'bigInteger', unsigned: true },
        { name: 'user_id', type: 'bigInteger', unsigned: true, nullable: true },
        // copying, ready, switching, switched, rolling_back, completed, rolled_back, cancelled or failed
        { name: 'state', type: 'string', length: 20 },
        // apps: the apps ServerOS deployed are deployed again on the
        // destination and their data copied. machine: everything on the
        // source is copied to a fresh destination as it is, then the two
        // machines' rows swap their hardware.
        { name: 'mode', type: 'string', length: 10, default: 'apps' },
        // A machine move's steps, the jobs it sent, what they copied and
        // stopped, the wait for the destination's restart and whether the
        // rows have swapped (MoveClone in models/MachineMove).
        { name: 'clone', type: 'json', nullable: true },
        // The source machine while the move is under way, null once it's
        // over: at most one move at a time from a machine, however many
        // people press start at once.
        { name: 'active_from', type: 'bigInteger', unsigned: true, nullable: true },
        // 1 while copying, 2 for the final copy at the switch-over
        { name: 'round', type: 'tinyInteger', unsigned: true, default: '1' },
        { name: 'error', type: 'text', nullable: true },
        // The key the source sends data with, allowed in on the
        // destination's backup receiver only while the move needs it.
        { name: 'private_key', type: 'text', nullable: true },
        { name: 'public_key', type: 'text', nullable: true },
        { name: 'host_key', type: 'string', length: 1000, nullable: true },
        // setting_up, ready, failed, revoking or revoked: revoked only
        // once the destination has confirmed the key is gone
        { name: 'receiver_state', type: 'string', length: 20, nullable: true },
        { name: 'receiver_job_id', type: 'uuid', nullable: true },
        // Jobs sent to take the move's key off the destination's
        // receiver: each one that fails waits longer before the next.
        { name: 'receiver_tries', type: 'smallInteger', unsigned: true, default: '0' },
        // Source containers stopped for the switch-over, recorded before
        // any stop is sent, and the jobs that start them on a rollback:
        // [{key, job, start, error}]
        { name: 'stopped', type: 'json', nullable: true },
        // The destination's containers the move stopped: at the
        // switch-over, everything but the databases the final copy
        // restores into, so nothing holds them open: [{key, job}]
        { name: 'destination_stopped', type: 'json', nullable: true },
        // Deploys on push and deploy hooks, held on the source at the
        // switch-over and handed to the destination once it has the
        // domains: {state, apps: {name: push}, hooks: [id], docker_hub: [id]}
        { name: 'handover', type: 'json', nullable: true },
        // Ports ServerOS opened on the source, opened on the destination too: [{rule, state, job, error}]
        { name: 'firewall', type: 'json', nullable: true },
        // The source's Cloudflare Tunnel, moved at the switch-over and
        // back on a rollback: {state, job, tries, error}
        { name: 'tunnel', type: 'json', nullable: true },
        // The tunnel's token, pasted at the switch-over. The panel keeps
        // no tunnel token once its job is done, so the move keeps this
        // one, encrypted, only until it's over.
        { name: 'tunnel_token', type: 'text', nullable: true },
        { name: 'switched_at', type: 'timestamp', nullable: true },
        { name: 'finished_at', type: 'timestamp', nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'machine_moves_from_machine_id_state_index', columns: ['from_machine_id', 'state'] },
        { name: 'machine_moves_state_index', columns: ['state'] },
        { name: 'machine_moves_active_from_unique', columns: ['active_from'], unique: true },
        { name: 'machine_moves_receiver_job_id_index', columns: ['receiver_job_id'] },
    ],
    foreign: [
        { name: 'machine_moves_workspace_id_foreign', columns: ['workspace_id'], on: 'workspaces', references: ['id'], onDelete: 'cascade' },
        { name: 'machine_moves_from_machine_id_foreign', columns: ['from_machine_id'], on: 'machines', references: ['id'], onDelete: 'cascade' },
        { name: 'machine_moves_to_machine_id_foreign', columns: ['to_machine_id'], on: 'machines', references: ['id'], onDelete: 'cascade' },
        { name: 'machine_moves_user_id_foreign', columns: ['user_id'], on: 'users', references: ['id'], onDelete: 'set null' },
    ],
};

export const MACHINE_MOVE_APPS: TableSpec = {
    name: 'machine_move_apps',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'machine_move_id', type: 'bigInteger', unsigned: true },
        { name: 'name', type: 'string', length: 63 },
        { name: 'source', type: 'string', length: 10 },
        // deploying, deployed, ready, deploying_domains, switched or failed;
        // on a rollback removing_domains then rolled_back; on a cancel
        // removing then removed
        { name: 'state', type: 'string', length: 20 },
        { name: 'deploy_job_id', type: 'uuid', nullable: true },
        // On a cancel, the jobs removing it from the destination: {jobs: [id], tries, complete}
        { name: 'removals', type: 'json', nullable: true },
        { name: 'error', type: 'text', nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'machine_move_apps_machine_move_id_name_unique', columns: ['machine_move_id', 'name'], unique: true },
        { name: 'machine_move_apps_deploy_job_id_index', columns: ['deploy_job_id'] },
    ],
    foreign: [{ name: 'machine_move_apps_machine_move_id_foreign', columns: ['machine_move_id'], on: 'machine_moves', references: ['id'], onDelete: 'cascade' }],
};

export const MACHINE_MOVE_COPIES: TableSpec = {
    name: 'machine_move_copies',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'machine_move_app_id', type: 'bigInteger', unsigned: true },
        // The source container's inventory key and name
        { name: 'service', type: 'string', length: 255 },
        { name: 'container', type: 'string', length: 255 },
        // pg_dumpall, mysqldump or tar
        { name: 'method', type: 'string', length: 20 },
        // waiting, sending, sent, restoring, copied or failed
        { name: 'state', type: 'string', length: 20 },
        { name: 'round', type: 'tinyInteger', unsigned: true, default: '1' },
        { name: 'backup_job_id', type: 'uuid', nullable: true },
        { name: 'restore_job_id', type: 'uuid', nullable: true },
        { name: 'snapshot', type: 'string', length: 80, nullable: true },
        { name: 'received', type: 'string', length: 500, nullable: true },
        { name: 'bytes', type: 'bigInteger', unsigned: true, nullable: true },
        { name: 'error', type: 'text', nullable: true },
        { name: 'created_at', type: 'timestamp', nullable: true },
        { name: 'updated_at', type: 'timestamp', nullable: true },
    ],
    indexes: [
        { name: 'machine_move_copies_backup_job_id_index', columns: ['backup_job_id'] },
        { name: 'machine_move_copies_restore_job_id_index', columns: ['restore_job_id'] },
    ],
    foreign: [{ name: 'machine_move_copies_machine_move_app_id_foreign', columns: ['machine_move_app_id'], on: 'machine_move_apps', references: ['id'], onDelete: 'cascade' }],
};

/** Columns the later PHP migrations added, with the column each comes after. */
const LATER: [column: string, after: string][] = [
    ['mode', 'state'],
    ['clone', 'mode'],
    ['receiver_tries', 'receiver_job_id'],
    ['destination_stopped', 'stopped'],
];

export const createMachineMovesTables: Migration = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async up(db: Kysely<any>): Promise<void> {
        if (!(await hasTable(db, 'workspaces')) || !(await hasTable(db, 'machines'))) return;
        for (const table of [MACHINE_MOVES, MACHINE_MOVE_APPS, MACHINE_MOVE_COPIES]) {
            if (!(await hasTable(db, table.name))) await createTable(db, table);
        }
        for (const [name, after] of LATER) {
            const column = MACHINE_MOVES.columns.find((c) => c.name === name);
            if (column !== undefined && !(await hasColumn(db, 'machine_moves', name))) await addColumnAfter(db, 'machine_moves', column, after);
        }
    },

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async down(db: Kysely<any>): Promise<void> {
        await dropTableIfExists(db, 'machine_move_copies');
        await dropTableIfExists(db, 'machine_move_apps');
        await dropTableIfExists(db, 'machine_moves');
    },
};
