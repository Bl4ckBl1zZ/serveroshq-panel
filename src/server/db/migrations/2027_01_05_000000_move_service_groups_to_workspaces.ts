/**
 * Service groups belong to the workspace, not to one machine, so a group can hold services
 * from several machines and external services. Not from the Laravel app.
 *
 *   service_groups.workspace_id   the machine's workspace, for the groups already there
 *   service_groups.machine_id     dropped
 *
 * A group's members say which machine each service is on: a key `docker:aaa` of machine 7
 * becomes `machine:7:docker:aaa`. `group:<id>` members stay as they are.
 *
 * Going down puts each group back on the machine of its first service and keeps only that
 * machine's services; a group with no service on a machine is deleted.
 *
 * A database without the service_groups table, or that already has workspace_id, is left alone.
 */
import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import { phpJsonEncode } from '@/server/httpClient/php';
import { addColumns, dropConstrainedForeignId, hasColumn, hasTable, withoutForeignKeys } from './alter';
import { compileColumn, wrap, type ColumnSpec, type TableSpec } from './blueprint';
import { dialectOf } from './dialect';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;
type Row = Record<string, unknown>;

const WORKSPACE_ID: ColumnSpec = { name: 'workspace_id', type: 'bigInteger', unsigned: true };
const MACHINE_ID: ColumnSpec = { name: 'machine_id', type: 'bigInteger', unsigned: true };

const columns = (first: ColumnSpec[], last: ColumnSpec[]): ColumnSpec[] => [
    { name: 'id', type: 'bigIncrements' },
    ...first,
    { name: 'name', type: 'string', length: 60 },
    { name: 'services', type: 'json' },
    { name: 'created_at', type: 'timestamp', nullable: true },
    { name: 'updated_at', type: 'timestamp', nullable: true },
    { name: 'icon_path', type: 'string', length: 255, nullable: true },
    ...last,
];

/** service_groups after this migration. workspace_id comes last, where adding it puts it. */
export const SERVICE_GROUPS: TableSpec = {
    name: 'service_groups',
    columns: columns([], [WORKSPACE_ID]),
    indexes: [],
    foreign: [{ name: 'service_groups_workspace_id_foreign', columns: ['workspace_id'], on: 'workspaces', references: ['id'], onDelete: 'cascade' }],
};

/** service_groups as the baseline made it. */
const BEFORE: TableSpec = {
    name: 'service_groups',
    columns: columns([MACHINE_ID], []),
    indexes: [],
    foreign: [{ name: 'service_groups_machine_id_foreign', columns: ['machine_id'], on: 'machines', references: ['id'], onDelete: 'cascade' }],
};

function members(raw: unknown): string[] {
    const value = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;

    return Array.isArray(value) ? value.map(String) : [];
}

/** A nullable column made NOT NULL in place (SQLite's rebuild already made it so). */
async function requireColumn(db: AnyDb, column: ColumnSpec): Promise<void> {
    const dialect = dialectOf(db);
    if (dialect === 'pgsql') {
        await sql.raw(`alter table ${wrap('service_groups', dialect)} alter column ${wrap(column.name, dialect)} set not null`).execute(db);
    } else if (dialect === 'mysql') {
        await sql.raw(`alter table ${wrap('service_groups', dialect)} modify ${compileColumn(column, dialect)}`).execute(db);
    }
}

export const moveServiceGroupsToWorkspaces: Migration = {
    async up(db: AnyDb): Promise<void> {
        if (!(await hasTable(db, 'service_groups')) || (await hasColumn(db, 'service_groups', 'workspace_id'))) return;

        await addColumns(db, 'service_groups', [{ ...WORKSPACE_ID, nullable: true }], SERVICE_GROUPS.foreign);

        const rows = (await db
            .selectFrom('service_groups')
            .innerJoin('machines', 'machines.id', 'service_groups.machine_id')
            .select(['service_groups.id as id', 'service_groups.machine_id as machine_id', 'service_groups.services as services', 'machines.workspace_id as workspace_id'])
            .orderBy('service_groups.id')
            .execute()) as Row[];
        for (const row of rows) {
            const machine = Number(row.machine_id);
            const services = members(row.services).map((member) => (member.startsWith('group:') ? member : `machine:${machine}:${member}`));
            await db
                .updateTable('service_groups')
                .set({ workspace_id: Number(row.workspace_id), services: phpJsonEncode(services) })
                .where('id', '=', Number(row.id))
                .execute();
        }
        await db.deleteFrom('service_groups').where('workspace_id', 'is', null).execute();

        await withoutForeignKeys(db, async () => {
            await dropConstrainedForeignId(db, 'service_groups', 'machine_id', SERVICE_GROUPS);
        });
        await requireColumn(db, WORKSPACE_ID);
    },

    async down(db: AnyDb): Promise<void> {
        if (!(await hasTable(db, 'service_groups')) || !(await hasColumn(db, 'service_groups', 'workspace_id'))) return;

        await addColumns(db, 'service_groups', [{ ...MACHINE_ID, nullable: true }], BEFORE.foreign);

        const rows = (await db.selectFrom('service_groups').select(['id', 'services']).orderBy('id').execute()) as Row[];
        for (const row of rows) {
            const list = members(row.services);
            const first = list.map((member) => /^machine:(\d+):/.exec(member)).find((match) => match !== null);
            if (!first) continue;
            const prefix = `machine:${first[1]}:`;
            const services = list.flatMap((member) => (member.startsWith('group:') ? [member] : member.startsWith(prefix) ? [member.slice(prefix.length)] : []));
            await db
                .updateTable('service_groups')
                .set({ machine_id: Number(first[1]), services: phpJsonEncode(services) })
                .where('id', '=', Number(row.id))
                .execute();
        }
        await db.deleteFrom('service_groups').where('machine_id', 'is', null).execute();

        await withoutForeignKeys(db, async () => {
            await dropConstrainedForeignId(db, 'service_groups', 'workspace_id', BEFORE);
        });
        await requireColumn(db, MACHINE_ID);
    },
};
