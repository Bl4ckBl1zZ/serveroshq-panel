/**
 * A declarative table spec and its per-dialect DDL compiler (Laravel's Blueprint
 * and Schema grammars, reduced to what the baseline needs).
 *
 *   const statements = compileSchema(baselineTables, 'pgsql');
 *   for (const s of statements) await sql.raw(s).execute(db);
 *
 * One logical column type per column (Laravel's names: `bigIncrements`,
 * `string`, `timestamp`, ...) maps to each dialect like Laravel's grammars do:
 *   - sqlite: `integer primary key autoincrement not null`, `varchar`, `tinyint(1)`,
 *     `datetime`, `text`, `float`, `numeric`; foreign keys inline in `create table`.
 *   - pgsql:  `bigserial`, `varchar(255)`, `boolean`, `timestamp(0) without time zone`,
 *     `json`, `uuid`; uniques as constraints, foreign keys added after all tables.
 *   - mysql:  `bigint unsigned auto_increment`, `tinyint(1)`, `timestamp null`, `json`,
 *     `char(36)` uuids, utf8mb4_unicode_ci tables; foreign keys added after all tables.
 * Where the Laravel migrations themselves branch on the driver (Pulse's key_hash,
 * MySQL's virtual columns instead of partial indexes) a column carries `dialects`
 * overrides or an `only` list.
 */

export type Dialect = 'sqlite' | 'pgsql' | 'mysql';

export type ColumnKind =
    | 'increments'
    | 'bigIncrements'
    | 'tinyInteger'
    | 'smallInteger'
    | 'mediumInteger'
    | 'integer'
    | 'bigInteger'
    | 'boolean'
    | 'string'
    | 'char'
    | 'uuid'
    | 'text'
    | 'mediumText'
    | 'longText'
    | 'json'
    | 'timestamp'
    | 'date'
    | 'float'
    | 'decimal';

export interface ColumnDef {
    name: string;
    type: ColumnKind;
    /** string / char length. */
    length?: number;
    /** decimal total digits, or timestamp fractional seconds. */
    precision?: number;
    scale?: number;
    unsigned?: boolean;
    nullable?: boolean;
    /** The default as Laravel's `->default(...)` value (always quoted in the DDL). */
    default?: string;
    /** `->useCurrent()`: default CURRENT_TIMESTAMP. */
    useCurrent?: boolean;
    /** Verbatim column type, only used in dialect overrides. */
    rawType?: string;
    virtualAs?: string;
    storedAs?: string;
}

export interface ColumnSpec extends ColumnDef {
    /** The column exists only on these dialects. */
    only?: Dialect[];
    /** Per-dialect changes (the Laravel migration branches on the driver). */
    dialects?: Partial<Record<Dialect, Partial<ColumnDef>>>;
}

export interface IndexSpec {
    name: string;
    columns: string[];
    unique?: boolean;
    /** Partial index predicate (raw SQL, emitted as Laravel's DB::statement did). */
    where?: string;
    only?: Dialect[];
}

export type ForeignAction = 'cascade' | 'set null' | 'restrict' | 'no action';

export interface ForeignSpec {
    name: string;
    columns: string[];
    on: string;
    references: string[];
    onDelete?: ForeignAction;
    onUpdate?: ForeignAction;
}

export interface TableSpec {
    name: string;
    columns: ColumnSpec[];
    /** Explicit primary key (tables without an auto-increment id). */
    primary?: string[];
    indexes: IndexSpec[];
    foreign: ForeignSpec[];
    /** Column order where a dialect differs (MySQL honours `->after()`). */
    columnOrder?: Partial<Record<Dialect, string[]>>;
}

/** The column as it is defined on one dialect, or null when it does not exist there. */
export function resolveColumn(col: ColumnSpec, dialect: Dialect): ColumnDef | null {
    if (col.only && !col.only.includes(dialect)) return null;
    const { only: _only, dialects, ...base } = col;
    void _only;
    return { ...base, ...(dialects?.[dialect] ?? {}) };
}

export function isIncrement(col: ColumnDef): boolean {
    return col.type === 'increments' || col.type === 'bigIncrements';
}

/** The column type keyword(s) for a dialect, without modifiers. */
export function columnType(col: ColumnDef, dialect: Dialect): string {
    if (col.rawType) return col.rawType;
    const t = col.type;
    if (dialect === 'sqlite') {
        switch (t) {
            case 'boolean':
                return 'tinyint(1)';
            case 'string':
            case 'char':
            case 'uuid':
                return 'varchar';
            case 'text':
            case 'mediumText':
            case 'longText':
            case 'json':
                return 'text';
            case 'timestamp':
                return 'datetime';
            case 'date':
                return 'date';
            case 'float':
                return 'float';
            case 'decimal':
                return 'numeric';
            default:
                return 'integer';
        }
    }
    if (dialect === 'pgsql') {
        switch (t) {
            case 'increments':
                return 'serial';
            case 'bigIncrements':
                return 'bigserial';
            case 'tinyInteger':
            case 'smallInteger':
                return 'smallint';
            case 'mediumInteger':
            case 'integer':
                return 'integer';
            case 'bigInteger':
                return 'bigint';
            case 'boolean':
                return 'boolean';
            case 'string':
                return `varchar(${col.length ?? 255})`;
            case 'char':
                return `char(${col.length ?? 255})`;
            case 'uuid':
                return 'uuid';
            case 'text':
            case 'mediumText':
            case 'longText':
                return 'text';
            case 'json':
                return 'json';
            case 'timestamp':
                return `timestamp(${col.precision ?? 0}) without time zone`;
            case 'date':
                return 'date';
            case 'float':
                return 'double precision';
            case 'decimal':
                return `decimal(${col.precision ?? 8}, ${col.scale ?? 2})`;
        }
    }
    const unsigned = col.unsigned ? ' unsigned' : '';
    switch (t) {
        case 'increments':
            return 'int unsigned';
        case 'bigIncrements':
            return 'bigint unsigned';
        case 'tinyInteger':
            return `tinyint${unsigned}`;
        case 'smallInteger':
            return `smallint${unsigned}`;
        case 'mediumInteger':
            return `mediumint${unsigned}`;
        case 'integer':
            return `int${unsigned}`;
        case 'bigInteger':
            return `bigint${unsigned}`;
        case 'boolean':
            return 'tinyint(1)';
        case 'string':
            return `varchar(${col.length ?? 255})`;
        case 'char':
            return `char(${col.length ?? 255})`;
        case 'uuid':
            return 'char(36)';
        case 'text':
            return 'text';
        case 'mediumText':
            return 'mediumtext';
        case 'longText':
            return 'longtext';
        case 'json':
            return 'json';
        case 'timestamp':
            return col.precision ? `timestamp(${col.precision})` : 'timestamp';
        case 'date':
            return 'date';
        case 'float':
            return 'double';
        case 'decimal':
            return `decimal(${col.precision ?? 8},${col.scale ?? 2})`;
    }
}

const quoteChar: Record<Dialect, string> = { sqlite: '"', pgsql: '"', mysql: '`' };

export function wrap(name: string, dialect: Dialect): string {
    const q = quoteChar[dialect];
    return `${q}${name.replaceAll(q, q + q)}${q}`;
}

function wrapList(names: string[], dialect: Dialect, sep = ', '): string {
    return names.map((n) => wrap(n, dialect)).join(sep);
}

function quoteValue(value: string): string {
    return `'${value.replaceAll("'", "''")}'`;
}

function defaultClause(col: ColumnDef): string {
    if (col.useCurrent) return ' default CURRENT_TIMESTAMP';
    if (col.default !== undefined) return ` default ${quoteValue(col.default)}`;
    return '';
}

/** One column definition, modifiers in the order of Laravel's grammar for the dialect. */
export function compileColumn(col: ColumnDef, dialect: Dialect): string {
    const head = `${wrap(col.name, dialect)} ${columnType(col, dialect)}`;
    if (dialect === 'sqlite') {
        if (isIncrement(col)) return `${head} primary key autoincrement not null`;
        let out = head;
        if (!col.nullable) out += ' not null';
        out += defaultClause(col);
        if (col.virtualAs) out += ` as (${col.virtualAs})`;
        if (col.storedAs) out += ` as (${col.storedAs}) stored`;
        return out;
    }
    if (dialect === 'pgsql') {
        let out = head + (col.nullable ? ' null' : ' not null') + defaultClause(col);
        if (col.storedAs) out += ` generated always as (${col.storedAs}) stored`;
        if (isIncrement(col)) out += ' primary key';
        return out;
    }
    let out = head;
    if (col.virtualAs) out += ` as (${col.virtualAs}) virtual`;
    if (col.storedAs) out += ` as (${col.storedAs}) stored`;
    // MySqlGrammar::modifyNullable: a generated column gets `not null` only when asked, never
    // `null` (MariaDB refuses NULL on a generated column).
    if (col.virtualAs || col.storedAs) out += col.nullable ? '' : ' not null';
    else out += col.nullable ? ' null' : ' not null';
    out += defaultClause(col);
    if (isIncrement(col)) out += ' auto_increment primary key';
    return out;
}

function foreignClause(fk: ForeignSpec, dialect: Dialect): string {
    let out = `references ${wrap(fk.on, dialect)}`;
    out += dialect === 'sqlite' ? `(${wrapList(fk.references, dialect)})` : ` (${wrapList(fk.references, dialect)})`;
    if (fk.onDelete) out += ` on delete ${fk.onDelete}`;
    if (fk.onUpdate) out += ` on update ${fk.onUpdate}`;
    return out;
}

function tableColumns(table: TableSpec, dialect: Dialect): ColumnDef[] {
    const cols = table.columns.map((c) => resolveColumn(c, dialect)).filter((c): c is ColumnDef => c !== null);
    const order = table.columnOrder?.[dialect];
    if (!order) return cols;
    const byName = new Map(cols.map((c) => [c.name, c]));
    return order.map((n) => {
        const c = byName.get(n);
        if (!c) throw new Error(`Column order for ${table.name} names unknown column ${n}`);
        return c;
    });
}

function tableIndexes(table: TableSpec, dialect: Dialect): IndexSpec[] {
    return table.indexes.filter((i) => !i.only || i.only.includes(dialect));
}

function compileIndex(table: string, index: IndexSpec, dialect: Dialect): string {
    const kind = index.unique ? 'create unique index' : 'create index';
    if (index.where !== undefined) {
        // Written as a raw DB::statement in the Laravel migration: unquoted names.
        return `${kind} ${index.name} on ${table} (${index.columns.join(', ')}) where ${index.where}`;
    }
    return `${kind} ${wrap(index.name, dialect)} on ${wrap(table, dialect)} (${wrapList(index.columns, dialect)})`;
}

/** `create table` plus the table's own index statements (no cross-table foreign keys on pgsql/mysql). */
export function compileTable(table: TableSpec, dialect: Dialect): string[] {
    const parts = tableColumns(table, dialect).map((c) => compileColumn(c, dialect));
    const indexes = tableIndexes(table, dialect);
    const out: string[] = [];
    if (dialect === 'sqlite') {
        for (const fk of table.foreign) parts.push(`foreign key(${wrapList(fk.columns, dialect)}) ${foreignClause(fk, dialect)}`);
        if (table.primary) parts.push(`primary key (${wrapList(table.primary, dialect)})`);
        out.push(`create table ${wrap(table.name, dialect)} (${parts.join(', ')})`);
        for (const index of indexes) out.push(compileIndex(table.name, index, dialect));
        return out;
    }
    if (dialect === 'pgsql') {
        if (table.primary) parts.push(`primary key (${wrapList(table.primary, dialect)})`);
        out.push(`create table ${wrap(table.name, dialect)} (${parts.join(', ')})`);
        for (const index of indexes) {
            if (index.unique && index.where === undefined) {
                out.push(`alter table ${wrap(table.name, dialect)} add constraint ${wrap(index.name, dialect)} unique (${wrapList(index.columns, dialect)})`);
            } else {
                out.push(compileIndex(table.name, index, dialect));
            }
        }
        return out;
    }
    if (table.primary) parts.push(`primary key (${wrapList(table.primary, dialect)})`);
    for (const index of indexes) {
        if (index.where !== undefined) throw new Error(`MySQL has no partial indexes (${index.name})`);
        parts.push(`${index.unique ? 'unique key' : 'key'} ${wrap(index.name, dialect)} (${wrapList(index.columns, dialect)})`);
    }
    out.push(`create table ${wrap(table.name, dialect)} (${parts.join(', ')}) default character set utf8mb4 collate 'utf8mb4_unicode_ci' engine = InnoDB`);
    return out;
}

/** The `alter table ... add constraint ... foreign key` statements (pgsql / mysql). */
export function compileForeignKeys(table: TableSpec, dialect: Dialect): string[] {
    if (dialect === 'sqlite') return [];
    return table.foreign.map(
        (fk) =>
            `alter table ${wrap(table.name, dialect)} add constraint ${wrap(fk.name, dialect)} foreign key (${wrapList(fk.columns, dialect)}) ${foreignClause(fk, dialect)}`,
    );
}

/** Every statement to create the tables, in order: tables and their indexes, then foreign keys. */
export function compileSchema(tables: readonly TableSpec[], dialect: Dialect): string[] {
    const out: string[] = [];
    for (const t of tables) out.push(...compileTable(t, dialect));
    for (const t of tables) out.push(...compileForeignKeys(t, dialect));
    return out;
}
