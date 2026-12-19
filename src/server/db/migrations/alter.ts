/**
 * Schema changes after the baseline, per dialect (Laravel's Schema builder: `Schema::create`,
 * `Schema::table` adding and dropping columns, `dropConstrainedForeignId`, `dropIfExists`,
 * `hasTable`, `hasColumn`). Used by the ported Laravel migrations (db/laravelMigrations).
 *
 *   await createTable(db, spec);                       // create table, indexes, foreign keys
 *   await addColumns(db, 'machines', [{ name: 'labels', type: 'json', nullable: true }]);
 *   await dropConstrainedForeignId(db, 'machines', 'machine_group_id', machinesSpec);
 *   await hasColumn(db, 'machines', 'labels');
 *
 * SQLite can't drop a column that a foreign key uses: the table is rebuilt from its TableSpec
 * (Laravel's `__temp__` copy), with foreign keys off. Run that inside `withoutForeignKeys`.
 */
import { sql, type Kysely } from 'kysely';
import { compileColumn, compileForeignKeys, compileTable, resolveColumn, wrap, type ColumnSpec, type ForeignSpec, type TableSpec } from './blueprint';
import { dialectOf } from './dialect';
import { LATER_COLUMNS } from './laterColumns';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

async function run(db: AnyDb, statements: string[]): Promise<void> {
    for (const statement of statements) await sql.raw(statement).execute(db);
}

/** Schema::hasTable. */
export async function hasTable(db: AnyDb, table: string): Promise<boolean> {
    const dialect = dialectOf(db);
    const rows =
        dialect === 'sqlite'
            ? await sql<{ n: number }>`select count(*) as n from sqlite_master where type = 'table' and name = ${table}`.execute(db)
            : dialect === 'pgsql'
              ? await sql<{ n: number }>`select count(*)::int as n from pg_catalog.pg_tables where schemaname = current_schema() and tablename = ${table}`.execute(db)
              : await sql<{ n: number }>`select count(*) as n from information_schema.tables where table_schema = database() and table_name = ${table} and table_type = 'BASE TABLE'`.execute(db);
    return Number(rows.rows[0]?.n ?? 0) > 0;
}

/** Schema::getColumnListing. */
export async function columnListing(db: AnyDb, table: string): Promise<string[]> {
    const dialect = dialectOf(db);
    const rows =
        dialect === 'sqlite'
            ? await sql<{ name: string }>`select name from pragma_table_info(${table})`.execute(db)
            : dialect === 'pgsql'
              ? await sql<{ name: string }>`select column_name as name from information_schema.columns where table_schema = current_schema() and table_name = ${table} order by ordinal_position`.execute(db)
              : await sql<{ name: string }>`select column_name as name from information_schema.columns where table_schema = database() and table_name = ${table} order by ordinal_position`.execute(db);
    return rows.rows.map((r) => String(r.name));
}

/** Schema::hasColumn (case-insensitive, like Laravel). */
export async function hasColumn(db: AnyDb, table: string, column: string): Promise<boolean> {
    return (await columnListing(db, table)).some((name) => name.toLowerCase() === column.toLowerCase());
}

/** Schema::create: the table, its indexes and its foreign keys. */
export async function createTable(db: AnyDb, spec: TableSpec): Promise<void> {
    const dialect = dialectOf(db);
    await run(db, [...compileTable(spec, dialect), ...compileForeignKeys(spec, dialect)]);
}

/** Schema::dropIfExists. */
export async function dropTableIfExists(db: AnyDb, table: string): Promise<void> {
    await sql.raw(`drop table if exists ${wrap(table, dialectOf(db))}`).execute(db);
}

/** Schema::table(fn => $table->...()) adding columns, with the foreign keys on them. */
export async function addColumns(db: AnyDb, table: string, columns: ColumnSpec[], foreign: ForeignSpec[] = []): Promise<void> {
    const dialect = dialectOf(db);
    for (const spec of columns) {
        const column = resolveColumn(spec, dialect);
        if (column === null) continue;
        let definition = compileColumn(column, dialect);
        if (dialect === 'sqlite') {
            // SQLite adds a foreign key only with its column.
            const fk = foreign.find((f) => f.columns.length === 1 && f.columns[0] === column.name);
            if (fk) {
                definition += ` references ${wrap(fk.on, dialect)}(${fk.references.map((r) => wrap(r, dialect)).join(', ')})`;
                if (fk.onDelete) definition += ` on delete ${fk.onDelete}`;
                if (fk.onUpdate) definition += ` on update ${fk.onUpdate}`;
            }
        }
        await sql.raw(`alter table ${wrap(table, dialect)} add ${dialect === 'mysql' ? '' : 'column '}${definition}`).execute(db);
    }
    if (dialect !== 'sqlite') await run(db, compileForeignKeys({ name: table, columns: [], indexes: [], foreign }, dialect));
}

/**
 * $table->...->after($column): MySQL puts the new column after `after`, as Laravel's
 * `->after()` does; SQLite and PostgreSQL add it at the end, as Laravel's grammars do there.
 */
export async function addColumnAfter(db: AnyDb, table: string, column: ColumnSpec, after: string): Promise<void> {
    const dialect = dialectOf(db);
    if (dialect !== 'mysql') {
        await addColumns(db, table, [column]);
        return;
    }
    const resolved = resolveColumn(column, dialect);
    if (resolved === null) return;
    await sql.raw(`alter table ${wrap(table, dialect)} add ${compileColumn(resolved, dialect)} after ${wrap(after, dialect)}`).execute(db);
}

/** $table->dropColumn(...) for columns no index or foreign key uses. */
export async function dropColumns(db: AnyDb, table: string, columns: string[]): Promise<void> {
    const dialect = dialectOf(db);
    for (const column of columns) await sql.raw(`alter table ${wrap(table, dialect)} drop column ${wrap(column, dialect)}`).execute(db);
}

/**
 * $table->dropConstrainedForeignId($column): the `<table>_<column>_foreign` key, then the column.
 * On SQLite the table is rebuilt as `after` (the table's shape without the column).
 */
export async function dropConstrainedForeignId(db: AnyDb, table: string, column: string, after: TableSpec): Promise<void> {
    const dialect = dialectOf(db);
    if (dialect === 'sqlite') {
        await rebuildSqliteTable(db, after, [column]);
        return;
    }
    const constraint = wrap(`${table}_${column}_foreign`, dialect);
    await sql.raw(`alter table ${wrap(table, dialect)} ${dialect === 'mysql' ? 'drop foreign key' : 'drop constraint'} ${constraint}`).execute(db);
    await dropColumns(db, table, [column]);
}

/**
 * Rebuilds a SQLite table as `spec` (what Laravel's SQLite grammar does for an ALTER SQLite
 * can't run): a `__temp__` copy with the columns both shapes share, the old table dropped,
 * the copy renamed, then the indexes. Foreign keys must be off (withoutForeignKeys).
 * Columns a migration after the baseline added (laterColumns.ts) are kept when the table has them,
 * except those named in `without` (the ones being dropped).
 */
export async function rebuildSqliteTable(db: AnyDb, shape: TableSpec, without: string[] = []): Promise<void> {
    if (!(await foreignKeysOff(db))) throw new Error(`Rebuilding ${shape.name} needs foreign keys off (withoutForeignKeys).`);
    const existing = new Set(await columnListing(db, shape.name));
    const later = (LATER_COLUMNS[shape.name] ?? []).filter((c) => existing.has(c.name) && !without.includes(c.name) && !shape.columns.some((s) => s.name === c.name));
    const spec: TableSpec = later.length > 0 ? { ...shape, columns: [...shape.columns, ...later] } : shape;
    const temp = `__temp__${spec.name}`;
    const [create, ...indexes] = compileTable(spec, 'sqlite');
    // A tags rollback rebuilds machines from the baseline after the lookup indexes have been installed.
    if (shape.name === 'machines') {
        const added = await sql<{ sql: string }>`select sql from sqlite_master where type = 'index' and tbl_name = 'machines'
            and name in ('machines_workspace_id_index', 'machines_machine_policy_id_index', 'machines_backup_destination_id_index')`.execute(db);
        indexes.push(...added.rows.map((row) => row.sql));
    }
    const shared = spec.columns.map((c) => c.name).filter((name) => existing.has(name));
    const list = shared.map((name) => wrap(name, 'sqlite')).join(', ');
    await run(db, [
        create.replace(`create table ${wrap(spec.name, 'sqlite')}`, `create table ${wrap(temp, 'sqlite')}`),
        `insert into ${wrap(temp, 'sqlite')} (${list}) select ${list} from ${wrap(spec.name, 'sqlite')}`,
        `drop table ${wrap(spec.name, 'sqlite')}`,
        `alter table ${wrap(temp, 'sqlite')} rename to ${wrap(spec.name, 'sqlite')}`,
        ...indexes,
    ]);
}

async function foreignKeysOff(db: AnyDb): Promise<boolean> {
    const rows = await sql<{ foreign_keys: number }>`pragma foreign_keys`.execute(db);
    return Number(rows.rows[0]?.foreign_keys ?? 1) === 0;
}

/**
 * Schema::withoutForeignKeyConstraints. On SQLite the pragma is ignored inside a transaction,
 * so this checks it took effect, and checks every key again before turning them back on.
 * PostgreSQL and MySQL need nothing here: their columns are dropped in place.
 */
export async function withoutForeignKeys<T>(db: AnyDb, fn: () => Promise<T>): Promise<T> {
    if (dialectOf(db) !== 'sqlite') return fn();
    const wasOn = !(await foreignKeysOff(db));
    await sql`pragma foreign_keys = off`.execute(db);
    if (!(await foreignKeysOff(db))) throw new Error('Foreign keys could not be turned off (inside a transaction?).');
    try {
        const result = await fn();
        const broken = await sql<{ table: string; parent: string }>`pragma foreign_key_check`.execute(db);
        if (broken.rows.length > 0) {
            const first = broken.rows[0];
            throw new Error(`${broken.rows.length} rows break a foreign key (first: ${first.table} -> ${first.parent}).`);
        }
        return result;
    } finally {
        if (wasOn) await sql`pragma foreign_keys = on`.execute(db);
    }
}
