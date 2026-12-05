/**
 * App\Support\Databases\DatabaseConsole (app/Support/Databases/DatabaseConsole.php): looks
 * inside a database container from the panel: its databases, its tables, and the result of a
 * query. Each runs as a `service_exec` job with the database's own command-line client (or,
 * for a database the machine runs itself, the daemon's own `database_query`).
 *
 * The result comes back as the job's log, marked with a per-job nonce, base64 so binary
 * columns survive. Everything here works on the bytes the client printed (latin1 strings, one
 * char per byte) until cell() decides between UTF-8 text and hex, as PHP does.
 */
import { DecryptException, decryptString, encryptString } from '@/server/laravel/encrypter';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import type { DaemonJob } from '@/server/models/DaemonJob';

type Bag = Record<string, unknown>;

export interface ConsoleResult {
    database: string | null;
    columns: string[];
    rows: (string | null)[][];
    truncated: boolean;
    changed: number | null;
    error: string | null;
}

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);
const valuesOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : []);

/** escapeshellarg() on Linux. */
const escapeshellarg = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** A latin1 string (one char per byte) as its bytes. */
const bytesOf = (binary: string): Buffer => Buffer.from(binary, 'latin1');

/** mb_check_encoding($bytes, 'UTF-8'). */
function validUtf8(bytes: Buffer): boolean {
    try {
        utf8.decode(bytes);
        return true;
    } catch {
        return false;
    }
}

/** mb_scrub($bytes, 'UTF-8'): invalid sequences become `?`. */
function scrub(bytes: Buffer): string {
    return new TextDecoder('utf-8').decode(bytes).replace(/�/g, '?');
}

/** PHP's trim(). */
const phpTrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

export class DatabaseConsole {
    static readonly phpClass = 'App\\Support\\Databases\\DatabaseConsole';

    static readonly ACTIONS = ['databases', 'tables', 'query'];

    static readonly MAX_ROWS = 200;

    static readonly MAX_QUERY = 20_000;

    private static readonly MAX_LINES = 400;

    private static readonly MAX_BYTES = 160_000;

    /** The daemon stops the job after this long; the client and the query stop first. */
    static readonly TIMEOUT = 60;

    private static readonly CLIENT_TIMEOUT = 55;

    private static readonly QUERY_TIMEOUT = 50;

    /** Marks a log entry the panel encrypted as it arrived. */
    private static readonly SEALED = 'sealed:';

    /** Base64 without its `=` padding or line breaks, in lines short enough to send. */
    private static readonly ENCODE = "base64 | tr -d '=\\n' | fold -w 3000";

    private static readonly DATABASES: Record<string, string> = {
        postgres: 'SELECT datname AS name FROM pg_database WHERE NOT datistemplate AND datallowconn ORDER BY datname',
        mysql: "SELECT schema_name AS name FROM information_schema.schemata WHERE schema_name NOT IN ('mysql', 'information_schema', 'performance_schema', 'sys') ORDER BY schema_name",
    };

    private static readonly TABLES: Record<string, string> = {
        postgres: "SELECT n.nspname AS schema, c.relname AS name,\n    CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'view' ELSE 'table' END AS kind,\n    CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END AS rows,\n    pg_total_relation_size(c.oid) AS bytes\nFROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace\nWHERE c.relkind IN ('r', 'p', 'v', 'm')\n    AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_toast%'\nORDER BY n.nspname = 'public' DESC, n.nspname, c.relname",
        mysql: "SELECT table_schema AS `schema`, table_name AS name,\n    IF(table_type = 'VIEW', 'view', 'table') AS kind,\n    table_rows AS `rows`, data_length + index_length AS bytes\nFROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name",
    };

    static engine(service: Bag): string | null {
        const details = isRecord(service.details) ? service.details : {};
        // A database the machine runs itself: the daemon backs it up with the same client the Database tab runs.
        if (DatabaseConsole.onHost(service)) {
            return details.backup === 'pg_dumpall' ? 'postgres' : details.backup === 'mysqldump' ? 'mysql' : null;
        }
        if (!String(service.key ?? '').startsWith('docker:')) return null;

        // The image's own name too, as the daemon checks it.
        const image = String(details.image ?? '');
        const base = image.replace(/\/+$/, '').split('/').pop() ?? '';
        const name = (base.split(/[:@]/)[0] ?? '').toLowerCase();
        const named = ['postgres', 'postgresql', 'postgis', 'pgvector', 'timescaledb', 'timescaledb-ha'].includes(name)
            ? 'postgres'
            : ['mysql', 'mysql-server', 'mariadb', 'percona', 'percona-server'].includes(name) ? 'mysql' : null;

        if (details.backup === 'pg_dumpall') return named === 'postgres' || image === '' ? 'postgres' : null;
        if (details.backup === 'mysqldump') return named === 'mysql' || image === '' ? 'mysql' : null;

        return null;
    }

    static onHost(service: Bag): boolean {
        return String(service.key ?? '').startsWith('systemd:');
    }

    static sql(engine: string, action: string, query: string | null): string {
        if (action === 'databases') return DatabaseConsole.DATABASES[engine];
        if (action === 'tables') return DatabaseConsole.TABLES[engine];

        return query ?? '';
    }

    /**
     * A query that switches its own session out of read-only mode (SET SESSION TRANSACTION
     * READ WRITE, default_transaction_read_only=off, ...). Read-only mode only guards against
     * mistakes, but a query shouldn't quietly turn it off while the log says it was read only.
     */
    static leavesReadOnly(query: string): boolean {
        return /read_only/i.test(query) || /\bread(?:\s|\/\*[\s\S]*?\*\/|--[^\n]*|#[^\n]*)+write\b/i.test(query);
    }

    private static guardReadOnly(action: string, query: string | null, write: boolean): void {
        if (write || action !== 'query' || query === null || !DatabaseConsole.leavesReadOnly(query)) return;
        throw ValidationException.withMessages({ query: [__('Turn on Allow changes to run a query that changes read-only mode.')] });
    }

    /** The daemon's own job for a database the machine runs itself. Only the query goes over. */
    static hostJob(engine: string, service: string, action: string, database: string | null, query: string | null, write: boolean, nonce: string): Bag {
        DatabaseConsole.guardReadOnly(action, query, write);
        return {
            type: 'database_query',
            service,
            engine,
            database: database === null || database === '' ? null : database,
            sql: DatabaseConsole.sql(engine, action, query),
            read_only: !write,
            count: action === 'query',
            nonce,
        };
    }

    /**
     * The shell command for an action. The database name and query go in as single-quoted
     * words: never as settings, whose values the daemon scrubs from everything it prints.
     */
    static command(engine: string, action: string, database: string | null, query: string | null, write: boolean, nonce: string): string {
        DatabaseConsole.guardReadOnly(action, query, write);
        const sql = DatabaseConsole.sql(engine, action, query);
        const db = database === null || database === '' ? "''" : escapeshellarg(database);
        // After a query, a line of its own says how many rows it changed.
        const count = action === 'query';
        const out = '"$O"';

        const run = engine === 'postgres'
            ? [
                'U="${POSTGRES_USER:-postgres}"',
                `D=${db}; [ -n "$D" ] || D="\${POSTGRES_DB:-$U}"`,
                `export PGPASSWORD="\${POSTGRES_PASSWORD:-}" PGCLIENTENCODING=UTF8 PGOPTIONS="-c statement_timeout=${DatabaseConsole.QUERY_TIMEOUT}s${write ? '' : ' -c default_transaction_read_only=on'}"`,
                `$T psql -X -q -v ON_ERROR_STOP=1 --csv -P null=NULL -U "$U" -d "$D" -c ${escapeshellarg(sql)}${count ? ` -c ${escapeshellarg(`\\echo ${nonce} :ROW_COUNT`)}` : ''} > ${out} 2> "$E"`,
                'code=$?',
            ].join('\n')
            : [
                'C=mysql; command -v mariadb >/dev/null 2>&1 && C=mariadb',
                `L="SET SESSION max_execution_time=${DatabaseConsole.QUERY_TIMEOUT * 1000};"`,
                `$C --version 2>/dev/null | grep -qi mariadb && L="SET SESSION max_statement_time=${DatabaseConsole.QUERY_TIMEOUT};"`,
                'export MYSQL_PWD="${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}"',
                `D=${db}; [ -n "$D" ] || D="\${MARIADB_DATABASE:-$MYSQL_DATABASE}"`,
                `$T $C -uroot --batch --unbuffered --binary-mode --default-character-set=utf8mb4 \${D:+-D "$D"} -e "SELECT CONNECTION_ID() AS id;$L"${escapeshellarg(`${write ? '' : 'SET SESSION TRANSACTION READ ONLY; '}${sql}${count ? `\n;SELECT CONCAT('${nonce} ', ROW_COUNT()) AS \`${nonce}\`` : ''}`)} > ${out} 2> "$E"`,
                'code=$?',
                'I=$(sed -n 2p "$O"); sed -i 1,2d "$O"',
                'case "$I" in *[!0-9]*|\'\') ;; *) [ "$code" = 124 ] && $C -uroot -e "KILL $I" >/dev/null 2>&1 ;; esac',
            ].join('\n');

        return [
            'O=$(mktemp) E=$(mktemp)',
            'trap \'rm -f "$O" "$E"\' EXIT',
            // Stops the client, and with it the query, before the daemon gives up on the job.
            `T=; command -v timeout >/dev/null 2>&1 && T="timeout ${DatabaseConsole.CLIENT_TIMEOUT}"`,
            run,
            `echo '${nonce} database' "$D"`,
            `echo '${nonce} result'`,
            `head -c ${DatabaseConsole.MAX_BYTES} "$O" | head -n ${DatabaseConsole.MAX_LINES} | ${DatabaseConsole.ENCODE}`,
            'echo',
            `echo '${nonce} error'`,
            `head -c 4000 "$E" | ${DatabaseConsole.ENCODE}`,
            'echo',
            `echo '${nonce} end' "$code" $(wc -c < "$O") $(wc -l < "$O")`,
        ].join('\n');
    }

    /** What a finished job found: a table of rows, or the database's error. */
    static result(job: DaemonJob): ConsoleResult | null {
        const command = isRecord(job.command) ? job.command : {};
        const sent: Bag = isRecord(command.job) ? command.job : {};
        let nonce: string;
        let engine: string;
        if ((sent.type ?? null) === 'database_query') {
            nonce = String(sent.nonce ?? '');
            engine = (sent.engine ?? null) === 'postgres' ? 'postgres' : 'mysql';
            if (!/^[0-9a-f]{32}$/.test(nonce)) return null;
        } else {
            // The command itself says which client ran and which nonce marks its output.
            const text = String(sent.command ?? '');
            const match = /^echo '([0-9a-f]{32}) result'$/m.exec(text);
            if (match === null) return null;
            nonce = match[1];
            engine = text.includes(' psql -X ') ? 'postgres' : 'mysql';
        }

        let section: string | null = null;
        const parts: Record<string, string[]> = { database: [], result: [], error: [], end: [] };
        const marker = new RegExp(`^${nonce} (database|result|error|end)(?: (.*))?$`);
        for (const line of DatabaseConsole.lines(job)) {
            const m = marker.exec(line);
            if (m !== null) {
                section = m[1];
                if (m[2] !== undefined) parts[section].push(m[2]);
                continue;
            }
            if (section !== null) parts[section].push(line);
        }

        if (parts.end.length === 0) return null;
        const counts = phpTrim(parts.end[0]).split(/\s+/);
        while (counts.length < 3) counts.push('0');
        const [code, bytes, lines] = counts.slice(0, 3).map((v) => Number.parseInt(v, 10) || 0);
        let text = DatabaseConsole.decode(parts.result);
        const errorBytes = DatabaseConsole.decode(parts.error);
        if (text === null || errorBytes === null) return null;
        const error = phpTrim(scrub(bytesOf(errorBytes)));
        let truncated = bytes > DatabaseConsole.MAX_BYTES || lines > DatabaseConsole.MAX_LINES;
        const end = text.lastIndexOf('\n');
        if (truncated && end !== -1) {
            // Cut at the last whole line, not inside a row or a character.
            text = text.slice(0, end + 1);
        }

        // The changed-rows line comes after the query's own output.
        let changed: number | null = null;
        const result = text.split('\n');
        for (let i = 0; i < result.length; i++) {
            if (result[i].startsWith(nonce)) {
                const counted = new RegExp(`^${nonce} (-?\\d+)$`);
                for (const after of result.slice(i)) {
                    const m = counted.exec(after);
                    if (m !== null) changed = Number.parseInt(m[1], 10);
                }
                text = result.slice(0, i).join('\n');
                break;
            }
        }

        const table = engine === 'postgres' ? DatabaseConsole.csv(text, truncated) : DatabaseConsole.tsv(text);
        truncated = truncated || table.rows.length > DatabaseConsole.MAX_ROWS;
        const database = parts.database[0] ?? '';

        return {
            database: database !== '' ? scrub(bytesOf(database)) : null,
            columns: table.columns,
            rows: table.rows.slice(0, DatabaseConsole.MAX_ROWS),
            truncated,
            changed: table.columns.length === 0 && changed !== null && changed >= 0 ? changed : null,
            error: code === 0
                ? null
                : code === 124
                    ? `The query ran for over ${DatabaseConsole.QUERY_TIMEOUT} seconds, so it was stopped.`
                    : error !== ''
                        ? Array.from(error).slice(0, 2000).join('')
                        : `The database client stopped (exit code ${code}).`,
        };
    }

    /** Lines as they arrive from the machine, encrypted: they can hold rows of the customer's data. */
    static seal(lines: string[]): string {
        return DatabaseConsole.SEALED + encryptString(lines.join('\n'));
    }

    /** base64_decode(..., strict) of lines split over base64, as a latin1 byte string; null when it isn't base64. */
    private static decode(lines: string[]): string | null {
        const joined = lines.join('').replace(/\s+/g, '');
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(joined)) return null;
        const bare = joined.replace(/=+$/, '');
        if (bare.length % 4 === 1) return null;

        return Buffer.from(bare, 'base64').toString('latin1');
    }

    /**
     * A value that isn't text (a BINARY id, a blob) shows as hex: bytes that aren't UTF-8, or
     * control characters text doesn't hold.
     */
    private static cell(value: string): string {
        const bytes = bytesOf(value);

        return validUtf8(bytes) && !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(value)
            ? bytes.toString('utf8')
            : `0x${bytes.toString('hex').toUpperCase()}`;
    }

    /** The job's log lines, unsealed, as latin1 byte strings. */
    private static lines(job: DaemonJob): string[] {
        const lines: string[] = [];
        for (const raw of valuesOf(job.log ?? [])) {
            let entry = String(raw);
            if (entry.startsWith(DatabaseConsole.SEALED)) {
                try {
                    entry = decryptString(entry.slice(DatabaseConsole.SEALED.length));
                } catch (e) {
                    if (e instanceof DecryptException) continue;
                    throw e;
                }
            }
            for (const line of Buffer.from(entry, 'utf8').toString('latin1').split('\n')) lines.push(line);
        }

        return lines;
    }

    /** psql's CSV (fgetcsv with no escape character): quoted fields may hold commas, quotes and line breaks. */
    private static csv(text: string, truncated: boolean): { columns: string[]; rows: (string | null)[][] } {
        const input = text.replace(/\n+$/, '');
        const records: string[][] = [];
        let i = 0;
        while (i < input.length) {
            const record: string[] = [];
            for (;;) {
                let value = '';
                if (input[i] === '"') {
                    i++;
                    for (;;) {
                        if (i >= input.length) break;
                        if (input[i] === '"') {
                            if (input[i + 1] === '"') {
                                value += '"';
                                i += 2;
                                continue;
                            }
                            i++;
                            break;
                        }
                        value += input[i++];
                    }
                    // What follows a closing quote, up to the next delimiter, is kept.
                    while (i < input.length && input[i] !== ',' && input[i] !== '\n' && !(input[i] === '\r' && input[i + 1] === '\n')) value += input[i++];
                } else {
                    while (i < input.length && input[i] !== ',' && input[i] !== '\n' && !(input[i] === '\r' && input[i + 1] === '\n')) value += input[i++];
                }
                record.push(value);
                if (input[i] === ',') {
                    i++;
                    continue;
                }
                if (input[i] === '\r') i++;
                i++;
                break;
            }
            // A blank line is fgetcsv's [null]: skipped.
            if (!(record.length === 1 && record[0] === '')) records.push(record);
        }

        return DatabaseConsole.table(records, truncated);
    }

    /** mysql --batch: tab-separated, with tabs, line breaks and backslashes escaped, so one row is one line. */
    private static tsv(text: string): { columns: string[]; rows: (string | null)[][] } {
        const records: string[][] = [];
        const unescape: Record<string, string> = { '\\': '\\', t: '\t', n: '\n', '0': '\0' };
        for (const line of text.replace(/\n+$/, '').split('\n')) {
            if (line !== '') records.push(line.split('\t').map((v) => v.replace(/\\([\\tn0])/g, (_all, c: string) => unescape[c])));
        }

        // result() already cut at a whole line, which is a whole row here.
        return DatabaseConsole.table(records, false);
    }

    /**
     * Both clients print NULL as the word NULL. A partial result drops its last record, which
     * in psql's CSV can be a quoted value cut mid-line.
     */
    private static table(records: string[][], partial: boolean): { columns: string[]; rows: (string | null)[][] } {
        const columns = records.shift() ?? [];
        if (partial && records.length > 0) records.pop();
        const width = columns.length;

        return {
            columns: columns.map((c) => DatabaseConsole.cell(c)),
            rows: records.map((row) => {
                const cells = row.slice(0, width);
                while (cells.length < width) cells.push('');

                return cells.map((v) => (v === 'NULL' ? null : DatabaseConsole.cell(v)));
            }),
        };
    }
}
