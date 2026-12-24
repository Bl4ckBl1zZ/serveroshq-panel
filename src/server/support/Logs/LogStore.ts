/**
 * App\Support\Logs\LogStore (app/Support/Logs/LogStore.php): where a workspace's log lines
 * live. Ours (the panel database), or the workspace's own Postgres registered at runtime as
 * the connection `logs_ws_{id}` (SQLite in tests).
 *
 *   LogStore.connection(workspace)          // 'sqlite' | 'logs_ws_5'
 *   await LogStore.entries(workspace).count()
 *   LogStore.counts(workspace)              // Kysely on log_counts of that connection
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { config, setConfig } from '@/server/laravel/config';
import { __ } from '@/server/laravel/translator';
import { app } from '@/server/laravel/container';
import { now } from '@/server/laravel/clock';
import { Log } from '@/server/log';
import { connectionDb, connectionDriver, defaultConnectionName, openedConnections, PrivateAddressError, purgeConnection } from '@/server/db/connections';
import { compileTable, type Dialect, type TableSpec } from '@/server/db/migrations/blueprint';
import { LogEntry } from '@/server/models/LogEntry';
import { Machine } from '@/server/models/Machine';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceLogStore } from '@/server/models/WorkspaceLogStore';
import { runningUnitTests } from '@/server/http/middleware/framework/PreventRequestForgery';
import type { Builder } from '@/server/orm/Builder';

interface Cached<T> {
    value: T;
    at: number;
}

interface Resolved {
    connections: Map<number, Cached<string>>;
    workspaces: Map<number, Cached<number>>;
}

// Each process caches where a workspace's lines go only briefly, so a store turned on, off or
// moved in another process (or a plan change) is picked up without a restart.
const RESOLVE_MS = 60_000;

const resolved = (): Resolved => app.make('logs.store.resolved', () => ({ connections: new Map(), workspaces: new Map() }));

const fresh = <T>(entry: Cached<T> | undefined): entry is Cached<T> => entry !== undefined && Date.now() - entry.at < RESOLVE_MS;

const idOf = (workspace: Workspace | number): number => (workspace instanceof Workspace ? workspace.id : workspace);

const ENTRIES: TableSpec = {
    name: 'log_entries',
    columns: [
        { name: 'id', type: 'bigIncrements' },
        { name: 'machine_id', type: 'bigInteger', unsigned: true },
        { name: 'service_key', type: 'string', length: 300 },
        { name: 'service', type: 'string', length: 200 },
        { name: 'logged_at', type: 'bigInteger', unsigned: true },
        { name: 'level', type: 'string', length: 5 },
        { name: 'stream', type: 'string', length: 7 },
        { name: 'message', type: 'text' },
    ],
    indexes: [
        { name: 'log_entries_machine_id_id_index', columns: ['machine_id', 'id'] },
        { name: 'log_entries_machine_id_service_id_index', columns: ['machine_id', 'service', 'id'] },
        { name: 'log_entries_logged_at_index', columns: ['logged_at'] },
        // Pruning deletes one workspace's old lines at a time.
        { name: 'log_entries_machine_id_logged_at_index', columns: ['machine_id', 'logged_at'] },
    ],
    foreign: [],
} as unknown as TableSpec;

const COUNTS: TableSpec = {
    name: 'log_counts',
    columns: [
        { name: 'machine_id', type: 'bigInteger', unsigned: true },
        { name: 'minute', type: 'bigInteger' },
        { name: 'service', type: 'string', length: 200 },
        { name: 'level', type: 'string', length: 10 },
        { name: 'n', type: 'integer', unsigned: true },
    ],
    indexes: [{ name: 'log_counts_machine_id_minute_service_level_unique', columns: ['machine_id', 'minute', 'service', 'level'], unique: true }],
    foreign: [],
} as unknown as TableSpec;

/** PHP's strtolower/str_contains helpers for explain(). */
const has = (haystack: string, needle: string) => haystack.includes(needle);

export class LogStore {
    static readonly MIN_POSTGRES = 13;

    static ours(): string {
        return defaultConnectionName();
    }

    static async connection(workspace: Workspace | number): Promise<string> {
        const id = idOf(workspace);
        const cache = resolved().connections;
        const known = cache.get(id);
        if (fresh(known)) return known.value;
        const name = await LogStore.resolve(id);
        cache.set(id, { value: name, at: Date.now() });
        return name;
    }

    static async connectionForMachine(machine: Machine | number): Promise<string> {
        if (machine instanceof Machine) return LogStore.connection(machine.workspace_id);
        const cache = resolved().workspaces;
        const known = cache.get(machine);
        let workspaceId: number;
        if (fresh(known)) {
            workspaceId = known.value;
        } else {
            workspaceId = Number((await Machine.query().whereKey(machine).value('workspace_id')) ?? 0);
            cache.set(machine, { value: workspaceId, at: Date.now() });
        }
        return LogStore.connection(workspaceId);
    }

    static async isExternal(workspace: Workspace | number): Promise<boolean> {
        return (await LogStore.connection(workspace)) !== LogStore.ours();
    }

    /** LogEntry::on(connection). */
    static async entries(workspace: Workspace | number): Promise<Builder<LogEntry>> {
        return LogEntry.query().onConnection(await LogStore.connection(workspace));
    }

    /** DB::connection(connection)->table('log_counts'): the Kysely connection to start from. */
    static async counts(workspace: Workspace | number): Promise<ReturnType<typeof connectionDb>> {
        return connectionDb(await LogStore.connection(workspace));
    }

    /** LogStore::flush(): forget every resolved store and close the workspace connections. */
    static async flush(): Promise<void> {
        for (const name of openedConnections()) {
            if (name.startsWith('logs_ws_')) await purgeConnection(name);
        }
        resolved().connections.clear();
        resolved().workspaces.clear();
    }

    private static async resolve(workspaceId: number): Promise<string> {
        const store = await WorkspaceLogStore.query().with('workspace').where('workspace_id', workspaceId).where('enabled', true).first();
        const workspace = store ? await store.related<Workspace>('workspace') : null;
        if (store === null || !workspace?.hasOwnLogStorage()) return LogStore.ours();

        return LogStore.register(store);
    }

    static async register(store: WorkspaceLogStore): Promise<string> {
        const name = `logs_ws_${store.workspace_id}`;
        const next = LogStore.config(store);
        // Re-resolving the same store keeps the open pool; only a changed store closes it.
        if (JSON.stringify(logStoreConfig(name)) === JSON.stringify(next)) return name;
        await purgeConnection(name);
        setConfig({ [`database.connections.${name}`]: next });

        return name;
    }

    /** Runs fn on a throwaway connection to the store, never the live `logs_ws_{id}` one. */
    private static async trial<T>(store: WorkspaceLogStore, fn: (name: string) => Promise<T>): Promise<T> {
        const name = `logs_trial_${randomUUID().replace(/-/g, '')}`;
        setConfig({ [`database.connections.${name}`]: LogStore.config(store) });
        try {
            return await fn(name);
        } finally {
            await purgeConnection(name);
            setConfig({ [`database.connections.${name}`]: undefined });
        }
    }

    private static config(store: WorkspaceLogStore): Record<string, unknown> {
        if (store.driver === 'sqlite') {
            if (!runningUnitTests()) throw new Error('Log stores are Postgres.');

            return { driver: 'sqlite', database: store.database, prefix: '', foreign_key_constraints: false };
        }

        return {
            driver: 'pgsql',
            host: store.host,
            port: store.port,
            database: store.database,
            username: store.username,
            password: store.password,
            charset: 'utf8',
            prefix: '',
            search_path: 'public',
            sslmode: 'require',
            // Checked again on every connect, so a name that later points inside is refused.
            public_only: true,
            options: { timeout: 5 },
        };
    }

    static async test(store: WorkspaceLogStore): Promise<string | null> {
        return LogStore.trial(store, async (name) => {
            try {
                const db = connectionDb(name);
                if (store.driver === 'pgsql') {
                    const versionRow = (await sql<{ server_version_num: string }>`show server_version_num`.execute(db)).rows[0];
                    const version = Math.trunc(Number(versionRow?.server_version_num ?? 0));
                    if (version < LogStore.MIN_POSTGRES * 10000) {
                        return `It’s Postgres ${Math.trunc(version / 10000)}. ServerOS needs ${LogStore.MIN_POSTGRES} or newer.`;
                    }
                    const okRow = (await sql<{ ok: boolean }>`select has_schema_privilege(current_user, 'public', 'CREATE') as ok`.execute(db)).rows[0];
                    if (!okRow?.ok) return 'The user can’t create tables in the public schema. Grant it CREATE there.';
                } else {
                    await sql`select 1`.execute(db);
                }

                return null;
            } catch (e) {
                // Not the server's words: they can repeat the password. Only the kind of error and its SQLSTATE.
                const kind = e instanceof Error ? e.constructor.name : typeof e;
                Log.info('Log store test failed', { workspace: store.workspace_id, error: kind, code: String((e as { code?: unknown } | null)?.code ?? '') });

                return LogStore.explain(e, store);
            }
        });
    }

    static async install(store: WorkspaceLogStore): Promise<void> {
        await LogStore.trial(store, async (name) => {
            const db = connectionDb(name);
            const dialect = (connectionDriver(name) === 'mariadb' ? 'mysql' : connectionDriver(name)) as Dialect;
            const tables = new Set((await db.introspection.getTables()).map((t) => t.name));
            for (const spec of [ENTRIES, COUNTS]) {
                if (tables.has(spec.name)) continue;
                for (const statement of compileTable(spec, dialect)) await sql.raw(statement).execute(db);
            }
        });
    }

    static async markOk(workspace: Workspace | number): Promise<void> {
        await WorkspaceLogStore.query()
            .where('workspace_id', idOf(workspace))
            .update({ status: 'ok', last_error: null, last_ok_at: now() });
    }

    static async markUnreachable(workspace: Workspace | number, e: unknown): Promise<void> {
        await WorkspaceLogStore.query()
            .where('workspace_id', idOf(workspace))
            .update({ status: 'unreachable', last_error: LogStore.reason(e) });
    }

    static explain(e: unknown, store: WorkspaceLogStore): string {
        const raw = messageOf(e).toLowerCase();
        const where = `${store.host}:${store.port}`;

        if (e instanceof PrivateAddressError) return __('That host doesn’t resolve to a public address.');
        if (has(raw, 'timeout expired') || has(raw, 'timed out') || has(raw, 'connection terminated due to connection timeout') || has(raw, 'etimedout')) {
            return `Timed out reaching ${where}. Check the host and port, and that your firewall lets in ServerOS’s address.`;
        }
        if (has(raw, 'connection refused') || has(raw, 'econnrefused')) {
            return `${where} refused the connection. Check Postgres is running and listening on that port.`;
        }
        if (has(raw, 'could not translate host name') || has(raw, 'name or service not known') || has(raw, 'nodename nor servname') || has(raw, 'enotfound') || has(raw, 'eai_again')) {
            return `Couldn’t find a server called ${store.host}. Check the host name.`;
        }
        if (has(raw, 'password authentication failed')) return 'The user or password isn’t right.';
        if (has(raw, 'role') && has(raw, 'does not exist')) return `There’s no user called ${store.username} on that server.`;
        if (has(raw, 'database') && has(raw, 'does not exist')) return `There’s no database called ${store.database} on that server.`;
        if (has(raw, 'ssl')) return 'The server doesn’t accept encrypted (SSL) connections. ServerOS only connects over SSL, so turn it on in Postgres.';
        if (has(raw, 'pg_hba.conf')) return 'Postgres turned ServerOS away. Add ServerOS’s address to pg_hba.conf for this database and user.';
        if (has(raw, 'permission denied')) return 'The user doesn’t have permission. It needs CREATE on the public schema.';

        // Not the server's own words for anything else: they can repeat what it was sent.
        return `Couldn’t connect to ${where}. Check the host, port, user and password.`;
    }

    static reason(e: unknown): string {
        const message = messageOf(e).replace(/password=\S+/gi, 'password=[redacted]');
        const first = message.split('\n').find((part) => part !== '') ?? message;

        return Array.from(first.trim()).slice(0, 300).join('');
    }
}

function messageOf(e: unknown): string {
    if (e instanceof Error) return e.message;
    return String(e);
}

/** The connection a test opened through config (for the harness). */
export function logStoreConfig(name: string): Record<string, unknown> | undefined {
    return config<Record<string, unknown> | undefined>(`database.connections.${name}`);
}
