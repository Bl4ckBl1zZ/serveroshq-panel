import fs from 'node:fs';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { createSqliteDbFromHandle, type Database } from '@/server/db';
import { compileSchema, compileTable } from '@/server/db/migrations/blueprint';
import { baselineTables, LARAVEL_MIGRATIONS, LATEST_LARAVEL_MIGRATION } from '@/server/db/migrations/baseline.tables';
import { BASELINE_MIGRATION, migrations } from '@/server/db/migrations';
import { addRestartsToMachines } from '@/server/db/migrations/2027_01_02_000200_add_restarts_to_machines';
import { indexAppRemotesJobId } from '@/server/db/migrations/2027_01_02_000100_index_app_remotes_job_id';
import { addLoginsToExternalServices } from '@/server/db/migrations/2027_01_03_000100_add_logins_to_external_services';
import { createRailwayServices } from '@/server/db/migrations/2027_01_04_000000_create_railway_services';
import { moveServiceGroupsToWorkspaces } from '@/server/db/migrations/2027_01_05_000000_move_service_groups_to_workspaces';
import { addHostControlToWorkflows } from '@/server/db/migrations/2027_01_06_000000_add_host_control_to_workflows';
import { addOtherProcessesToMachines } from '@/server/db/migrations/2027_01_06_000100_add_other_processes_to_machines';
import { createSsoTables } from '@/server/db/migrations/2027_01_06_001000_create_sso_tables';
import { completeSso } from '@/server/db/migrations/2027_01_06_001100_complete_sso';
import { giveSsoConnectionsTheirOwnRedirectUri } from '@/server/db/migrations/2027_01_06_001300_give_sso_connections_their_own_redirect_uri';
import { addSessionsEndedAtToUsers } from '@/server/db/migrations/2027_01_06_001400_add_sessions_ended_at_to_users';
import { addCeilingToWorkspaceSsoConnections } from '@/server/db/migrations/2027_01_06_001500_add_ceiling_to_workspace_sso_connections';
import { addProvedTrustToWorkspaceSsoConnections } from '@/server/db/migrations/2027_01_06_001600_add_proved_trust_to_workspace_sso_connections';
import { createScimProvisioning } from '@/server/db/migrations/2027_01_06_002000_create_scim_provisioning';
import { addCeilingToWorkspaceScimTokens } from '@/server/db/migrations/2027_01_06_002100_add_ceiling_to_workspace_scim_tokens';
import { addAgentAccessToWorkflows } from '@/server/db/migrations/2027_01_06_003000_add_agent_access_to_workflows';
import { createAppLoadBalancers } from '@/server/db/migrations/2027_01_06_011000_create_app_load_balancers';
import { createAppElasticNodes } from '@/server/db/migrations/2027_01_06_011100_create_app_elastic_nodes';
import { addBackupKeepToMachines } from '@/server/db/migrations/2027_01_07_000000_add_backup_keep_to_machines';
import { createNetbirdTables } from '@/server/db/migrations/2027_01_07_000000_create_netbird_tables';
import { addBackupKeptFromToMachines } from '@/server/db/migrations/2027_01_07_000100_add_backup_kept_from_to_machines';
import { addDeploySecretsToMachines } from '@/server/db/migrations/2027_01_07_000100_add_deploy_secrets_to_machines';
import { addDeploySecretsPathToMachines } from '@/server/db/migrations/2027_01_07_000200_add_deploy_secrets_path_to_machines';
import { addKeepToBackups } from '@/server/db/migrations/2027_01_07_000200_add_keep_to_backups';
import { addFailedAfterSnapshotToBackups } from '@/server/db/migrations/2027_01_07_000300_add_failed_after_snapshot_to_backups';
import { addUpdateRestartsAndProtectedServices } from '@/server/db/migrations/2027_01_07_001100_add_update_restarts_and_protected_services';
import { createMachineMovesTables } from '@/server/db/migrations/2027_01_17_000000_create_machine_moves_tables';
import { addDashboardDesignToUsers } from '@/server/db/migrations/2027_01_18_000000_add_dashboard_design_to_users_table';
import { columnListing, dropColumns, hasColumn, hasTable } from '@/server/db/migrations/alter';
import { LATER_COLUMNS } from '@/server/db/migrations/laterColumns';

/** Every migration in name order: the baseline, then the ones made after the port. */
const ALL_MIGRATIONS = Object.keys(migrations).sort();
import { dropAllTables, laravelInstallState, listTables, migrateFresh, migrateToLatest, MigrationError, migrationStatus } from '@/server/db/migrator';

const repo = path.resolve(__dirname, '..', '..', '..');
const schemaSql = fs.readFileSync(path.join(repo, 'port/manifest/schema.sql'), 'utf8');
const laravelTables = [...schemaSql.matchAll(/^CREATE TABLE IF NOT EXISTS "(\w+)"/gm)].map((m) => m[1]);
/** The tables migrations made after the port add to schema.sql; the baseline has only Laravel's. */
const PORT_TABLES = [
    'external_service_links',
    'external_services',
    'railway_services',
    'sso_identities',
    'sso_sessions',
    'workspace_sso_connection_domains',
    'workspace_sso_connections',
    'workspace_sso_role_mappings',
    'workspace_scim_tokens',
    'scim_users',
    'scim_groups',
    'scim_group_members',
    'netbird_peers',
    'import_items',
    'app_load_balancers',
    'app_elastic_nodes',
    'log_count_hours',
    'machine_moves',
    'machine_move_apps',
    'machine_move_copies',
];

const open: Database[] = [];

function memoryDb(): { handle: BetterSqlite3.Database; db: Database } {
    const handle = new BetterSqlite3(':memory:');
    handle.pragma('foreign_keys = ON');
    const db = createSqliteDbFromHandle(handle);
    open.push(db);
    return { handle, db };
}

afterEach(async () => {
    while (open.length) await open.pop()!.destroy();
});

describe('baseline migration on sqlite', () => {
    it('creates every table in schema.sql, the 113 Laravel ones and the port’s own, and only those', async () => {
        const { db } = memoryDb();
        const results = await migrateToLatest(db);

        expect(results.map((r) => [r.migrationName, r.status])).toEqual(ALL_MIGRATIONS.map((name) => [name, 'Success']));
        expect(ALL_MIGRATIONS[0]).toBe(BASELINE_MIGRATION);
        expect(laravelTables).toHaveLength(133);
        const tables = (await listTables(db)).filter((t) => !t.startsWith('kysely_'));
        expect(tables.sort()).toEqual([...laravelTables].sort());
        expect(baselineTables.map((t) => t.name).sort()).toEqual(laravelTables.filter((t) => !PORT_TABLES.includes(t)).sort());
        expect(baselineTables).toHaveLength(113);
    });

    it('records every Laravel migration in the migrations table, like php artisan migrate', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);

        const rows = await sql<{ migration: string; batch: number }>`select migration, batch from migrations order by id`.execute(db);
        expect(rows.rows.map((r) => r.migration)).toEqual([...LARAVEL_MIGRATIONS]);
        expect(rows.rows.every((r) => r.batch === 1)).toBe(true);
        // database/migrations/*.php of the Laravel app, frozen by port/scripts/freeze-laravel-fixtures.mjs.
        const files = (JSON.parse(fs.readFileSync(path.join(repo, 'tests/fixtures/laravel-source/migrations.json'), 'utf8')) as { migrations: string[] }).migrations;
        expect(LARAVEL_MIGRATIONS).toEqual(files);
        expect(LATEST_LARAVEL_MIGRATION).toBe(files[files.length - 1]);
        expect(await laravelInstallState(db)).toBe('current');
    });

    it('runs once: a second migrate has nothing to do', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        expect(await migrateToLatest(db)).toEqual([]);
        expect(await migrationStatus(db)).toEqual(ALL_MIGRATIONS.map((name) => ({ name, ran: true, executedAt: expect.any(Date) })));
    });

    it('enforces foreign keys and their delete actions', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);

        await expect(sql`insert into passkeys (user_id, name, credential_id, credential) values (999, 'k', 'c', '{}')`.execute(db)).rejects.toThrow(/FOREIGN KEY/);
        await sql`insert into users (name, email, password) values ('Ada', 'ada@example.com', 'x')`.execute(db);
        await sql`insert into passkeys (user_id, name, credential_id, credential) values (1, 'k', 'c', '{}')`.execute(db);
        await sql`delete from users where id = 1`.execute(db);
        const left = await sql<{ n: number }>`select count(*) as n from passkeys`.execute(db);
        expect(left.rows[0].n).toBe(0);
    });

    it('applies Laravel column defaults', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        await sql`insert into users (name, email, password) values ('Ada', 'ada@example.com', 'x')`.execute(db);
        const user = await sql<{ is_admin: number }>`select is_admin from users`.execute(db);
        expect(user.rows[0].is_admin).toBe(0);
        await expect(sql`insert into users (name, email, password) values ('Ada', 'ada@example.com', 'x')`.execute(db)).rejects.toThrow(/UNIQUE/);
    });

    it('drops everything and builds it again on migrate:fresh', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        await sql`insert into users (name, email, password) values ('Ada', 'ada@example.com', 'x')`.execute(db);

        await migrateFresh(db);

        const users = await sql<{ n: number }>`select count(*) as n from users`.execute(db);
        expect(users.rows[0].n).toBe(0);
        expect((await listTables(db)).filter((t) => !t.startsWith('kysely_'))).toHaveLength(133);
        const fk = await sql<{ foreign_keys: number }>`pragma foreign_keys`.execute(db);
        expect(fk.rows[0].foreign_keys).toBe(1);

        await dropAllTables(db);
        expect(await listTables(db)).toEqual([]);
    });
});

describe('after the baseline', () => {
    const jobIdIndexes = async (db: Database) =>
        (await sql<{ name: string }>`select name from sqlite_master where type = 'index' and tbl_name = 'app_remotes' and name = 'app_remotes_job_id_index'`.execute(db)).rows;

    it('indexes app_remotes.job_id, and leaves an index a Laravel install already made', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        expect(await jobIdIndexes(db)).toHaveLength(1);

        // An install that ran upstream's PHP migration has the index already: the migration does nothing.
        await indexAppRemotesJobId.up(db);
        expect(await jobIdIndexes(db)).toHaveLength(1);
        await indexAppRemotesJobId.down!(db);
        expect(await jobIdIndexes(db)).toHaveLength(0);
        await indexAppRemotesJobId.up(db);
        expect(await jobIdIndexes(db)).toHaveLength(1);
    });
});

describe('existing Laravel installs', () => {
    async function laravelInstall(handle: BetterSqlite3.Database, latest: string): Promise<void> {
        handle.exec(`
            create table "migrations" ("id" integer primary key autoincrement not null, "migration" varchar not null, "batch" integer not null);
            create table "users" ("id" integer primary key autoincrement not null, "name" varchar not null);
            insert into "users" ("name") values ('Existing');
        `);
        const insert = handle.prepare('insert into migrations (migration, batch) values (?, ?)');
        insert.run('0001_01_01_000000_create_users_table', 1);
        insert.run(latest, 7);
    }

    it('marks the baseline as run without touching a schema that has the latest Laravel migration', async () => {
        const { handle, db } = memoryDb();
        await laravelInstall(handle, LATEST_LARAVEL_MIGRATION);
        expect(await laravelInstallState(db)).toBe('current');

        const results = await migrateToLatest(db);

        expect(results.map((r) => [r.migrationName, r.status])).toEqual(ALL_MIGRATIONS.map((name) => [name, 'Success']));
        expect(ALL_MIGRATIONS[0]).toBe(BASELINE_MIGRATION);
        expect((await listTables(db)).filter((t) => !t.startsWith('kysely_'))).toEqual(['migrations', 'users']);
        expect(handle.prepare('select migration, batch from migrations order by id').all()).toEqual([
            { migration: '0001_01_01_000000_create_users_table', batch: 1 },
            { migration: LATEST_LARAVEL_MIGRATION, batch: 7 },
        ]);
        expect(handle.prepare('select name from users').all()).toEqual([{ name: 'Existing' }]);
        expect((await migrationStatus(db))[0].ran).toBe(true);
    });

    it('refuses a Laravel install that has not run the latest Laravel migration', async () => {
        const { handle, db } = memoryDb();
        await laravelInstall(handle, '2026_12_31_005600_create_app_remotes');
        expect(await laravelInstallState(db)).toBe('outdated');

        const error = await migrateToLatest(db).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(MigrationError);
        expect((error as Error).message).toContain(`not its last migration (${LATEST_LARAVEL_MIGRATION})`);
        expect((await migrationStatus(db))[0].ran).toBe(false);
        expect((await listTables(db)).filter((t) => !t.startsWith('kysely_'))).toEqual(['migrations', 'users']);
    });

    it('treats a database without a migrations table as a fresh install', async () => {
        const { db } = memoryDb();
        expect(await laravelInstallState(db)).toBe('none');
    });
});

describe('migrations after the baseline', () => {
    it('adds restarts to machines, and leaves it alone when the PHP migration already did', async () => {
        const { db } = memoryDb();
        await migrations[BASELINE_MIGRATION].up(db);
        expect(await columnListing(db, 'machines')).not.toContain('restarts');

        await addRestartsToMachines.up(db);
        expect((await columnListing(db, 'machines')).filter((c) => c === 'restarts')).toHaveLength(1);

        // An install that ran database/migrations/2026_12_31_005800_add_restarts_to_machines.php.
        await addRestartsToMachines.up(db);
        expect((await columnListing(db, 'machines')).filter((c) => c === 'restarts')).toHaveLength(1);

        await addRestartsToMachines.down!(db);
        expect(await columnListing(db, 'machines')).not.toContain('restarts');
    });

    it('adds host_control to workflows and their runs, and leaves it alone when the PHP migration already did', async () => {
        const { db } = memoryDb();
        await migrations[BASELINE_MIGRATION].up(db);
        const tables = ['workflows', 'workflow_runs'];
        for (const table of tables) expect(await columnListing(db, table)).not.toContain('host_control');

        await addHostControlToWorkflows.up(db);
        // An install that ran database/migrations/2026_12_31_005900_add_host_control_to_workflows.php.
        await addHostControlToWorkflows.up(db);
        for (const table of tables) expect((await columnListing(db, table)).filter((c) => c === 'host_control')).toHaveLength(1);

        await addHostControlToWorkflows.down!(db);
        for (const table of tables) expect(await columnListing(db, table)).not.toContain('host_control');
    });

    it('adds other_processes to machines, and leaves it alone when the PHP migration already did', async () => {
        const { db } = memoryDb();
        await migrations[BASELINE_MIGRATION].up(db);
        expect(await columnListing(db, 'machines')).not.toContain('other_processes');

        await addOtherProcessesToMachines.up(db);
        expect((await columnListing(db, 'machines')).filter((c) => c === 'other_processes')).toHaveLength(1);

        // An install that ran database/migrations/2026_12_31_005900_add_other_processes_to_machines.php.
        await addOtherProcessesToMachines.up(db);
        expect((await columnListing(db, 'machines')).filter((c) => c === 'other_processes')).toHaveLength(1);

        await addOtherProcessesToMachines.down!(db);
        expect(await columnListing(db, 'machines')).not.toContain('other_processes');
    });

    it('adds what updates may restart and the protected services, and leaves them alone when the PHP migration already did', async () => {
        const columns: [string, string[]][] = [
            ['machine_package_updates', ['services']],
            ['machines', ['protected_services']],
            ['machine_policies', ['protected_services']],
            ['package_rollout_machines', ['held_back', 'restarts']],
        ];
        const { db } = memoryDb();
        await migrations[BASELINE_MIGRATION].up(db);
        for (const [table, names] of columns) expect((await columnListing(db, table)).filter((c) => names.includes(c))).toEqual([]);

        await addUpdateRestartsAndProtectedServices.up(db);
        // An install that ran database/migrations/2026_12_31_011100_add_update_restarts_and_protected_services.php.
        await addUpdateRestartsAndProtectedServices.up(db);
        for (const [table, names] of columns) expect((await columnListing(db, table)).filter((c) => names.includes(c))).toEqual(names);

        await addUpdateRestartsAndProtectedServices.down!(db);
        for (const [table, names] of columns) expect((await columnListing(db, table)).filter((c) => names.includes(c))).toEqual([]);
    });

    it('adds agent access to workflows, asking first for the ones made before, and leaves it alone when the PHP migration already did', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        await addAgentAccessToWorkflows.down!(db);
        expect(await columnListing(db, 'workflows')).not.toContain('agent_access');
        expect(await columnListing(db, 'workflow_runs')).not.toContain('agent');

        const stamp = '2026-12-01 10:00:00';
        await sql`insert into users (id, name, email, password, created_at, updated_at) values (1, 'Owner', 'owner@example.test', 'x', ${stamp}, ${stamp})`.execute(db);
        await sql`insert into workspaces (id, name, slug, owner_id, created_at, updated_at) values (3, 'Acme', 'acme', 1, ${stamp}, ${stamp})`.execute(db);
        await sql`insert into workflows (id, workspace_id, name, graph) values (1, 3, 'Old', '{"nodes":[],"edges":[]}')`.execute(db);

        await addAgentAccessToWorkflows.up(db);
        expect((await sql<{ agent_access: string }>`select agent_access from workflows`.execute(db)).rows).toEqual([{ agent_access: 'ask' }]);
        expect(await columnListing(db, 'workflow_runs')).toContain('agent');

        // An install that ran database/migrations/2026_12_31_020000_add_agent_access_to_workflows.php: nothing to do.
        await sql`update workflows set agent_access = 'off'`.execute(db);
        await addAgentAccessToWorkflows.up(db);
        expect((await sql<{ agent_access: string }>`select agent_access from workflows`.execute(db)).rows).toEqual([{ agent_access: 'off' }]);
        await sql`insert into workflows (id, workspace_id, name, graph) values (2, 3, 'New', '{"nodes":[],"edges":[]}')`.execute(db);
        expect((await sql<{ agent_access: string }>`select agent_access from workflows where id = 2`.execute(db)).rows).toEqual([{ agent_access: 'off' }]);
    });

    it('adds the sign-in columns to external_services once, and takes them out again', async () => {
        const logins = ['host', 'port', 'username', 'password', 'access_key', 'secret_key'];
        const { db } = memoryDb();
        await migrateToLatest(db);
        expect((await columnListing(db, 'external_services')).slice(-logins.length)).toEqual(logins);

        await addLoginsToExternalServices.up(db);
        expect((await columnListing(db, 'external_services')).filter((c) => logins.includes(c))).toEqual(logins);

        await addLoginsToExternalServices.down!(db);
        expect((await columnListing(db, 'external_services')).filter((c) => logins.includes(c))).toEqual([]);
    });

    it('creates railway_services once, drops it again, and leaves a database without external_services alone', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        expect(await columnListing(db, 'railway_services')).toEqual([
            'id',
            'workspace_id',
            'integration_id',
            'external_service_id',
            'railway_workspace_id',
            'project_id',
            'project_name',
            'environment_id',
            'environment_name',
            'service_id',
            'service_name',
            'details',
            'metrics',
            'cost',
            'sync_error',
            'synced_at',
            'created_at',
            'updated_at',
        ]);

        // Already there: nothing to do.
        await createRailwayServices.up(db);
        expect(await hasTable(db, 'railway_services')).toBe(true);

        await createRailwayServices.down!(db);
        expect(await hasTable(db, 'railway_services')).toBe(false);
        await createRailwayServices.down!(db);

        await sql`drop table external_service_links`.execute(db);
        await sql`drop table external_services`.execute(db);
        await createRailwayServices.up(db);
        expect(await hasTable(db, 'railway_services')).toBe(false);
    });

    it('moves service groups from machines to their workspaces, and back', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        await moveServiceGroupsToWorkspaces.down!(db);
        expect(await columnListing(db, 'service_groups')).toEqual(['id', 'machine_id', 'name', 'services', 'created_at', 'updated_at', 'icon_path']);

        const stamp = '2026-12-01 10:00:00';
        await sql`insert into users (id, name, email, password, created_at, updated_at) values (1, 'Owner', 'owner@example.test', 'x', ${stamp}, ${stamp})`.execute(db);
        await sql`insert into workspaces (id, name, slug, owner_id, created_at, updated_at) values (3, 'Acme', 'acme', 1, ${stamp}, ${stamp})`.execute(db);
        await sql`insert into machines (id, workspace_id, name, ip_address, provider, environment, created_at, updated_at) values (7, 3, 'web-1', '192.0.2.10', 'other', 'production', ${stamp}, ${stamp})`.execute(db);
        await sql`insert into service_groups (id, machine_id, name, services) values (1, 7, 'Shop', '["docker:aaa","app:shop","group:2"]'), (2, 7, 'Inner', '[]')`.execute(db);

        await moveServiceGroupsToWorkspaces.up(db);
        expect(await columnListing(db, 'service_groups')).toEqual(['id', 'name', 'services', 'created_at', 'updated_at', 'icon_path', 'workspace_id']);
        const moved = await sql<{ id: number; workspace_id: number; services: string }>`select id, workspace_id, services from service_groups order by id`.execute(db);
        expect(moved.rows.map((r) => [r.id, r.workspace_id, JSON.parse(r.services)])).toEqual([
            [1, 3, ['machine:7:docker:aaa', 'machine:7:app:shop', 'group:2']],
            [2, 3, []],
        ]);

        // Already moved: nothing to do.
        await moveServiceGroupsToWorkspaces.up(db);

        // Back on the machine of its first service; one with no service on a machine goes.
        await sql`update service_groups set services = '["external:4","machine:7:docker:aaa","machine:8:docker:bbb","group:2"]' where id = 1`.execute(db);
        await moveServiceGroupsToWorkspaces.down!(db);
        const back = await sql<{ id: number; machine_id: number; services: string }>`select id, machine_id, services from service_groups order by id`.execute(db);
        expect(back.rows.map((r) => [r.id, r.machine_id, JSON.parse(r.services)])).toEqual([[1, 7, ['docker:aaa', 'group:2']]]);
    });

    it('creates the SSO tables once, lets a workspace have more than one connection, and gives existing ones their verified domains', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        await completeSso.down!(db);
        expect(await hasTable(db, 'sso_sessions')).toBe(false);
        expect(await columnListing(db, 'workspace_sso_connections')).not.toContain('sp_encryption_certificate');

        const stamp = '2026-12-01 10:00:00';
        await sql`insert into users (id, name, email, password, created_at, updated_at) values (1, 'Owner', 'owner@example.test', 'x', ${stamp}, ${stamp})`.execute(db);
        await sql`insert into workspaces (id, name, slug, owner_id, created_at, updated_at) values (3, 'Acme', 'acme', 1, ${stamp}, ${stamp})`.execute(db);
        await sql`insert into workspace_email_domains (id, workspace_id, domain, token, verified_at) values (5, 3, 'acme.com', 't1', ${stamp}), (6, 3, 'acme.dev', 't2', null)`.execute(db);
        await sql`insert into workspace_sso_connections (id, workspace_id, uid, type, name) values (1, 3, 'aaaaaaaaaaaaaaaaaaaaaaaa', 'oidc', 'Okta')`.execute(db);
        await expect(sql`insert into workspace_sso_connections (workspace_id, uid, type, name) values (3, 'bbbbbbbbbbbbbbbbbbbbbbbb', 'saml', 'Entra')`.execute(db)).rejects.toThrow(/UNIQUE/);

        await completeSso.up(db);
        await sql`insert into workspace_sso_connections (workspace_id, uid, type, name) values (3, 'bbbbbbbbbbbbbbbbbbbbbbbb', 'saml', 'Entra')`.execute(db);
        const domains = await sql<{ connection_id: number; email_domain_id: number }>`select connection_id, email_domain_id from workspace_sso_connection_domains`.execute(db);
        expect(domains.rows).toEqual([{ connection_id: 1, email_domain_id: 5 }]);
        const saml = await sql<{ require_encrypted_assertions: number }>`select require_encrypted_assertions from workspace_sso_connections where type = 'saml'`.execute(db);
        expect(saml.rows[0].require_encrypted_assertions).toBe(1);

        // An install that ran the PHP migrations: nothing to do.
        await createSsoTables.up(db);
        await completeSso.up(db);
        expect((await columnListing(db, 'workspaces')).filter((c) => c === 'require_sso')).toHaveLength(1);

        await sql`delete from workspace_sso_connections where type = 'saml'`.execute(db);
        await completeSso.down!(db);
        await createSsoTables.down!(db);
        expect(await hasTable(db, 'workspace_sso_connections')).toBe(false);
        expect(await columnListing(db, 'workspaces')).not.toContain('require_sso');
    });

    it('keeps the OIDC connections made before their own redirect URIs on the shared one', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        await giveSsoConnectionsTheirOwnRedirectUri.down!(db);
        expect(await columnListing(db, 'workspace_sso_connections')).not.toContain('shared_redirect_uri');

        const stamp = '2026-12-01 10:00:00';
        await sql`insert into users (id, name, email, password, created_at, updated_at) values (1, 'Owner', 'owner@example.test', 'x', ${stamp}, ${stamp})`.execute(db);
        await sql`insert into workspaces (id, name, slug, owner_id, created_at, updated_at) values (3, 'Acme', 'acme', 1, ${stamp}, ${stamp})`.execute(db);
        await sql`insert into workspace_sso_connections (id, workspace_id, uid, type, name, issuer) values (1, 3, 'aaaaaaaaaaaaaaaaaaaaaaaa', 'oidc', 'Set up', 'https://idp.example.test'), (2, 3, 'bbbbbbbbbbbbbbbbbbbbbbbb', 'oidc', 'Not set up', null), (3, 3, 'cccccccccccccccccccccccc', 'saml', 'SAML', null)`.execute(db);

        await giveSsoConnectionsTheirOwnRedirectUri.up(db);
        const rows = await sql<{ id: number; shared_redirect_uri: number }>`select id, shared_redirect_uri from workspace_sso_connections order by id`.execute(db);
        expect(rows.rows).toEqual([
            { id: 1, shared_redirect_uri: 1 },
            { id: 2, shared_redirect_uri: 0 },
            { id: 3, shared_redirect_uri: 0 },
        ]);

        // An install that ran the PHP migration: nothing to do.
        await sql`update workspace_sso_connections set shared_redirect_uri = 0`.execute(db);
        await giveSsoConnectionsTheirOwnRedirectUri.up(db);
        expect((await sql<{ n: number }>`select count(*) as n from workspace_sso_connections where shared_redirect_uri = 1`.execute(db)).rows[0].n).toBe(0);
    });

    it('adds users.sessions_ended_at once', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        expect(await columnListing(db, 'users')).toContain('sessions_ended_at');

        // An install that ran the PHP migration: nothing to do.
        await addSessionsEndedAtToUsers.up(db);
        expect((await columnListing(db, 'users')).filter((c) => c === 'sessions_ended_at')).toHaveLength(1);

        await addSessionsEndedAtToUsers.down!(db);
        expect(await columnListing(db, 'users')).not.toContain('sessions_ended_at');
    });

    it('puts the accounts it finds on the new dashboard, once, and leaves later choices alone', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        await addDashboardDesignToUsers.down!(db);
        expect(await columnListing(db, 'users')).not.toContain('dashboard_design');
        await sql`insert into users (name, email, password) values ('A', 'a@example.com', 'x'), ('B', 'b@example.com', 'x')`.execute(db);

        await addDashboardDesignToUsers.up(db);
        const designs = async () => (await sql<{ dashboard_design: string | null }>`select dashboard_design from users order by id`.execute(db)).rows.map((row) => row.dashboard_design);
        expect(await designs()).toEqual(['new', 'new']);

        // An install that had the column: someone's switch back to classic stays.
        await sql`update users set dashboard_design = null where email = 'a@example.com'`.execute(db);
        await addDashboardDesignToUsers.up(db);
        expect(await designs()).toEqual([null, 'new']);
    });

    it('adds workspace_sso_connections.ceiling once', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        expect(await columnListing(db, 'workspace_sso_connections')).toContain('ceiling');

        // An install that ran the PHP migration: nothing to do.
        await addCeilingToWorkspaceSsoConnections.up(db);
        expect((await columnListing(db, 'workspace_sso_connections')).filter((c) => c === 'ceiling')).toHaveLength(1);

        await addCeilingToWorkspaceSsoConnections.down!(db);
        expect(await columnListing(db, 'workspace_sso_connections')).not.toContain('ceiling');
    });

    it('adds workspace_sso_connections.proved_trust once', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        expect(await columnListing(db, 'workspace_sso_connections')).toContain('proved_trust');

        // An install that ran the PHP migration: nothing to do.
        await addProvedTrustToWorkspaceSsoConnections.up(db);
        expect((await columnListing(db, 'workspace_sso_connections')).filter((c) => c === 'proved_trust')).toHaveLength(1);

        await addProvedTrustToWorkspaceSsoConnections.down!(db);
        expect(await columnListing(db, 'workspace_sso_connections')).not.toContain('proved_trust');
    });

    it('creates the SCIM tables and workspace columns once, keeps the workspaces on the way down, and leaves a database without workspaces alone', async () => {
        const scim = ['workspace_scim_tokens', 'scim_users', 'scim_groups', 'scim_group_members'];
        const { db } = memoryDb();
        await migrateToLatest(db);
        for (const table of scim) expect(await hasTable(db, table)).toBe(true);
        expect((await columnListing(db, 'workspaces')).slice(-2)).toEqual(['scim_default_role', 'scim_default_custom_role_id']);

        // An install that ran database/migrations/2026_11_20_000000_create_scim_provisioning.php.
        await createScimProvisioning.up(db);
        expect((await columnListing(db, 'workspaces')).filter((c) => c.startsWith('scim_'))).toEqual(['scim_default_role', 'scim_default_custom_role_id']);

        const stamp = '2026-12-01 10:00:00';
        await sql`insert into users (id, name, email, password, created_at, updated_at) values (1, 'Owner', 'owner@example.test', 'x', ${stamp}, ${stamp})`.execute(db);
        await sql`insert into workspaces (id, name, slug, owner_id, created_at, updated_at) values (3, 'Acme', 'acme', 1, ${stamp}, ${stamp})`.execute(db);
        const role = await sql<{ scim_default_role: string }>`select scim_default_role from workspaces where id = 3`.execute(db);
        expect(role.rows[0].scim_default_role).toBe('member');

        await createScimProvisioning.down!(db);
        for (const table of scim) expect(await hasTable(db, table)).toBe(false);
        expect((await columnListing(db, 'workspaces')).filter((c) => c.startsWith('scim_'))).toEqual([]);
        const kept = await sql<{ name: string }>`select name from workspaces where id = 3`.execute(db);
        expect(kept.rows.map((r) => r.name)).toEqual(['Acme']);
        await createScimProvisioning.down!(db);

        await createScimProvisioning.up(db);
        expect((await columnListing(db, 'workspaces')).filter((c) => c.startsWith('scim_'))).toEqual(['scim_default_role', 'scim_default_custom_role_id']);

        const { db: bare } = memoryDb();
        await createScimProvisioning.up(bare);
        expect(await hasTable(bare, 'scim_users')).toBe(false);
    });
    it('adds the ceiling to SCIM tokens once, takes it away on the way down, and leaves a database without SCIM tokens alone', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        expect((await columnListing(db, 'workspace_scim_tokens')).slice(-1)).toEqual(['ceiling']);

        // An install that ran database/migrations/2026_12_31_010300_add_ceiling_to_workspace_scim_tokens.php.
        await addCeilingToWorkspaceScimTokens.up(db);
        expect((await columnListing(db, 'workspace_scim_tokens')).filter((c) => c === 'ceiling')).toEqual(['ceiling']);

        await addCeilingToWorkspaceScimTokens.down!(db);
        expect(await columnListing(db, 'workspace_scim_tokens')).not.toContain('ceiling');
        await addCeilingToWorkspaceScimTokens.down!(db);

        const { db: bare } = memoryDb();
        await addCeilingToWorkspaceScimTokens.up(bare);
        expect(await hasTable(bare, 'workspace_scim_tokens')).toBe(false);
    });

    it('adds how many backups are kept to machines and backups once, and takes them out again', async () => {
        const added: [typeof addBackupKeepToMachines, string, string][] = [
            [addBackupKeepToMachines, 'machines', 'backup_keep'],
            [addBackupKeptFromToMachines, 'machines', 'backup_kept_from'],
            [addKeepToBackups, 'backups', 'keep'],
            [addFailedAfterSnapshotToBackups, 'backups', 'failed_after_snapshot'],
        ];
        const { db } = memoryDb();
        await migrations[BASELINE_MIGRATION].up(db);

        for (const [migration, table, column] of added) {
            expect(await columnListing(db, table)).not.toContain(column);
            await migration.up(db);
            // An install that ran the PHP migration: nothing to do.
            await migration.up(db);
            expect((await columnListing(db, table)).filter((c) => c === column)).toEqual([column]);
        }

        const stamp = '2026-12-01 10:00:00';
        await sql`insert into users (id, name, email, password, created_at, updated_at) values (1, 'Owner', 'owner@example.test', 'x', ${stamp}, ${stamp})`.execute(db);
        await sql`insert into workspaces (id, name, slug, owner_id, created_at, updated_at) values (3, 'Acme', 'acme', 1, ${stamp}, ${stamp})`.execute(db);
        await sql`insert into machines (id, workspace_id, name, ip_address, provider, environment) values (5, 3, 'game-box', '203.0.113.5', 'hetzner', 'production')`.execute(db);
        expect((await sql<{ backup_keep: number; backup_kept_from: string | null }>`select backup_keep, backup_kept_from from machines`.execute(db)).rows).toEqual([{ backup_keep: 7, backup_kept_from: null }]);

        for (const [migration, table, column] of [...added].reverse()) {
            await migration.down!(db);
            expect(await columnListing(db, table)).not.toContain(column);
        }

        const { db: bare } = memoryDb();
        for (const [migration, table] of added) {
            await migration.up(bare);
            expect(await hasTable(bare, table)).toBe(false);
        }
    });

    it('creates netbird_peers once, drops it again, and leaves a database without integrations alone', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        expect(await columnListing(db, 'netbird_peers')).toEqual([
            'id',
            'integration_id',
            'machine_id',
            'peer_id',
            'name',
            'hostname',
            'ip',
            'ipv6',
            'dns_label',
            'os',
            'version',
            'groups',
            'connection_ip',
            'connected',
            'linked_by',
            'created_at_peer',
            'last_seen_at',
            'synced_at',
            'created_at',
            'updated_at',
        ]);

        // Already there (the PHP migration ran): nothing to do.
        await createNetbirdTables.up(db);
        expect(await hasTable(db, 'netbird_peers')).toBe(true);

        await createNetbirdTables.down!(db);
        expect(await hasTable(db, 'netbird_peers')).toBe(false);
        await createNetbirdTables.down!(db);

        const { db: bare } = memoryDb();
        await createNetbirdTables.up(bare);
        expect(await hasTable(bare, 'netbird_peers')).toBe(false);
    });

    it('adds machines.deploy_secrets once, and drops it again', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        expect(await hasColumn(db, 'machines', 'deploy_secrets')).toBe(true);

        // Already there (the PHP migration ran): nothing to do.
        await addDeploySecretsToMachines.up(db);
        expect(await hasColumn(db, 'machines', 'deploy_secrets')).toBe(true);

        await addDeploySecretsToMachines.down!(db);
        expect(await hasColumn(db, 'machines', 'deploy_secrets')).toBe(false);
        await addDeploySecretsToMachines.down!(db);
        await addDeploySecretsToMachines.up(db);
        expect(await hasColumn(db, 'machines', 'deploy_secrets')).toBe(true);

        const { db: bare } = memoryDb();
        await addDeploySecretsToMachines.up(bare);
        expect(await hasTable(bare, 'machines')).toBe(false);
    });

    it('adds machines.deploy_secrets_path once, and drops it again', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        expect(await hasColumn(db, 'machines', 'deploy_secrets_path')).toBe(true);

        // Already there (the PHP migration ran): nothing to do.
        await addDeploySecretsPathToMachines.up(db);
        expect(await hasColumn(db, 'machines', 'deploy_secrets_path')).toBe(true);

        await addDeploySecretsPathToMachines.down!(db);
        expect(await hasColumn(db, 'machines', 'deploy_secrets_path')).toBe(false);
        await addDeploySecretsPathToMachines.down!(db);
        await addDeploySecretsPathToMachines.up(db);
        expect(await hasColumn(db, 'machines', 'deploy_secrets_path')).toBe(true);

        const { db: bare } = memoryDb();
        await addDeploySecretsPathToMachines.up(bare);
        expect(await hasTable(bare, 'machines')).toBe(false);
    });

    it('creates app_load_balancers and app_elastic_nodes once, drops them again, and leaves a database without machines alone', async () => {
        const { db } = memoryDb();
        await migrateToLatest(db);
        expect(await columnListing(db, 'app_load_balancers')).toEqual(expect.arrayContaining(['machine_id', 'workspace_id', 'service', 'driver', 'origins', 'config', 'secrets', 'state']));
        expect(await columnListing(db, 'app_elastic_nodes')).toEqual(expect.arrayContaining(['machine_id', 'node_machine_id', 'integration_id', 'integration_operation_id', 'hourly_cost', 'state']));

        // An install that ran database/migrations/2026_12_31_011000_create_app_load_balancers.php and its elastic nodes one.
        await createAppLoadBalancers.up(db);
        await createAppElasticNodes.up(db);
        expect(await hasTable(db, 'app_load_balancers')).toBe(true);

        // A machine's service has one load balancer.
        const stamp = '2026-12-01 10:00:00';
        await sql`insert into users (id, name, email, password, created_at, updated_at) values (1, 'Owner', 'owner@example.test', 'x', ${stamp}, ${stamp})`.execute(db);
        await sql`insert into workspaces (id, name, slug, owner_id, created_at, updated_at) values (3, 'Acme', 'acme', 1, ${stamp}, ${stamp})`.execute(db);
        await sql`insert into machines (id, workspace_id, name, ip_address, provider, environment, created_at, updated_at) values (5, 3, 'web-1', '203.0.113.10', 'other', 'production', ${stamp}, ${stamp})`.execute(db);
        await sql`insert into app_load_balancers (machine_id, workspace_id, service, driver) values (5, 3, 'shop', 'external')`.execute(db);
        await expect(sql`insert into app_load_balancers (machine_id, workspace_id, service, driver) values (5, 3, 'shop', 'external')`.execute(db)).rejects.toThrow(/UNIQUE/);

        await createAppElasticNodes.down!(db);
        await createAppLoadBalancers.down!(db);
        expect(await hasTable(db, 'app_load_balancers')).toBe(false);
        expect(await hasTable(db, 'app_elastic_nodes')).toBe(false);

        const { db: bare } = memoryDb();
        await createAppLoadBalancers.up(bare);
        await createAppElasticNodes.up(bare);
        expect(await hasTable(bare, 'app_load_balancers')).toBe(false);
        expect(await hasTable(bare, 'app_elastic_nodes')).toBe(false);
    });

    it('creates the machine move tables once, adds the columns an older PHP install is missing, and leaves a database without machines alone', async () => {
        const tables = ['machine_moves', 'machine_move_apps', 'machine_move_copies'];
        const later = ['mode', 'clone', 'receiver_tries', 'destination_stopped'];
        const { db } = memoryDb();
        await migrations[BASELINE_MIGRATION].up(db);
        await createMachineMovesTables.up(db);
        const columns = (await columnListing(db, 'machine_moves')).sort();
        expect(columns).toEqual(expect.arrayContaining(later));

        // An install that ran only the first of the PHP migrations, 2026_12_19_000000_create_machine_moves_tables.php.
        await dropColumns(db, 'machine_moves', later);
        await createMachineMovesTables.up(db);
        await createMachineMovesTables.up(db);
        expect((await columnListing(db, 'machine_moves')).sort()).toEqual(columns);

        await createMachineMovesTables.down!(db);
        for (const table of tables) expect(await hasTable(db, table)).toBe(false);

        const { db: bare } = memoryDb();
        await createMachineMovesTables.up(bare);
        for (const table of tables) expect(await hasTable(bare, table)).toBe(false);
    });
});

describe('schema compiler', () => {
    const users = baselineTables.find((t) => t.name === 'users')!;

    it('writes the same create table statement as Laravel on sqlite', () => {
        const line = schemaSql.split('\n').find((l) => l.startsWith('CREATE TABLE IF NOT EXISTS "users"'))!;
        // schema.sql also has the columns later migrations add to users (laterColumns.ts), at the end.
        expect(compileTable({ ...users, columns: [...users.columns, ...LATER_COLUMNS.users] }, 'sqlite')[0]).toBe(line.replace('CREATE TABLE IF NOT EXISTS', 'create table').replace(/;$/, ''));
        expect(compileTable(users, 'sqlite')[1]).toBe('create unique index "users_email_unique" on "users" ("email")');
    });

    it('maps column types like the pgsql and mysql grammars', () => {
        const pg = compileTable(users, 'pgsql');
        expect(pg[0]).toContain('"id" bigserial not null primary key');
        expect(pg[0]).toContain('"email_verified_at" timestamp(0) without time zone null');
        expect(pg[0]).toContain(`"is_admin" boolean not null default '0'`);
        expect(pg[0]).toContain('"signup_source" json null');
        expect(pg[1]).toBe('alter table "users" add constraint "users_email_unique" unique ("email")');

        const mysql = compileTable(users, 'mysql')[0];
        expect(mysql).toContain('`id` bigint unsigned not null auto_increment primary key');
        expect(mysql).toContain('`is_admin` tinyint(1) not null default \'0\'');
        expect(mysql).toContain('`email_verified_at` timestamp null');
        expect(mysql).toContain("unique key `users_email_unique` (`email`)");
        // MySQL keeps the column order of ->after() in the Laravel migrations.
        expect(mysql.indexOf('`avatar_path`')).toBeLessThan(mysql.indexOf('`email_verified_at`'));
    });

    it('adds foreign keys after every table on pgsql and mysql, inline on sqlite', () => {
        for (const dialect of ['pgsql', 'mysql'] as const) {
            const statements = compileSchema(baselineTables, dialect);
            const firstFk = statements.findIndex((s) => s.includes(' foreign key '));
            const lastCreate = statements.map((s) => s.startsWith('create table')).lastIndexOf(true);
            expect(firstFk).toBeGreaterThan(lastCreate);
        }
        expect(compileSchema(baselineTables, 'sqlite').some((s) => s.startsWith('alter table'))).toBe(false);
    });

    it('keeps driver branches of the Laravel migrations', () => {
        const pulse = baselineTables.find((t) => t.name === 'pulse_entries')!;
        expect(compileTable(pulse, 'sqlite')[0]).toContain('"key_hash" varchar not null');
        expect(compileTable(pulse, 'pgsql')[0]).toContain('"key_hash" uuid not null generated always as ((md5(key))::uuid) stored');
        // MySqlGrammar::modifyNullable adds nothing to a generated column that isn't nullable(false); MariaDB refuses `null` there.
        expect(compileTable(pulse, 'mysql')[0]).toContain('`key_hash` binary(16) as (unhex(md5(`key`))) virtual, ');

        const domains = baselineTables.find((t) => t.name === 'workspace_email_domains')!;
        expect(compileTable(domains, 'sqlite')).toContain('create unique index workspace_email_domains_verified_unique on workspace_email_domains (domain) where verified_at is not null');
        expect(compileTable(domains, 'mysql')[0]).toContain('unique key `workspace_email_domains_verified_unique` (`verified_domain`)');
        expect(compileTable(domains, 'sqlite')[0]).not.toContain('verified_domain');
    });
});
