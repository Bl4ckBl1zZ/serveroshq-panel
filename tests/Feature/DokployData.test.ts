/** tests/Feature/DokployDataTest.php */
import { randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { artisan } from '@/server/console/kernel';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Http, type Request as HttpRequest } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { config as appConfig } from '@/server/laravel/config';
import { Scopes } from '@/server/mcp/Scopes';
import { CopyImportData } from '@/server/mcp/tools/Import/CopyImportData';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import { Import } from '@/server/models/Import';
import { ImportItem } from '@/server/models/ImportItem';
import type { Machine } from '@/server/models/Machine';
import { McpToken } from '@/server/models/McpToken';
import { Project } from '@/server/models/Project';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { Builder } from '@/server/orm/Builder';
import type { Model } from '@/server/orm/Model';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DokployData } from '@/server/support/Imports/Dokploy/DokployData';
import { DokploySnapshot } from '@/server/support/Imports/Dokploy/DokploySnapshot';
import { Imports } from '@/server/support/Imports/Imports';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, getJson, matchArray, mcpCall, mcpKey, mcpRequest, pestTest, travel, withHeader, withHeaders } from '@tests/harness';
import { ownerOf } from './Projects.helpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Bag = Record<string, any>;

const randomUid = (): string => randomBytes(6).toString('hex');

/**
 * A machine running Dokploy's Postgres, MySQL and Redis containers, and an import whose
 * databases have moved next to them, into ServerOS containers the machine reports.
 */
async function dokployCopyImport(managed = false, copy = true): Promise<[Workspace, Machine, Import]> {
    if (copy) {
        config({ 'imports.dokploy.copy': true });
    }
    config({
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'old-box' });
    await machine
        .forceFill({
            uid: randomUUID(),
            last_seen_at: now(),
            daemon_version: '0.1.1-pre.53',
            facts: { docker_version: '28.5.0', interfaces: [{ name: 'docker0', addresses: ['172.17.0.1/16'] }] },
            inventory: {
                services: [
                    // Swarm keeps a task that exited before the running one.
                    { key: 'docker:pg0', name: 'shop-db-k2j8x1.1.old999', manager: 'docker', status: 'exited', details: [] },
                    { key: 'docker:pg1', name: 'shop-db-k2j8x1.1.abc123', manager: 'docker', status: 'running', details: managed ? { managed: 'true' } : [] },
                    { key: 'docker:my1', name: 'blog-db-q9w8e7.1.def456', manager: 'docker', details: [] },
                    // The moved copies, as ServerOS runs them.
                    { key: 'docker:aaaaaaaaaaaa', name: 'serveros-shop-db-1a2b3c4', manager: 'docker', status: 'running', details: { managed: 'true' } },
                    { key: 'docker:bbbbbbbbbbbb', name: 'serveros-blog-db-5d6e7f8', manager: 'docker', status: 'running', details: { managed: 'true' } },
                ],
            },
        })
        .save();

    const snapshot = DokploySnapshot.make([
        {
            project: { projectId: 'prj', name: 'Shop' },
            environments: [{ environmentId: 'env', name: 'production' }],
            services: [
                {
                    kind: 'postgres',
                    postgresId: 'pg',
                    environmentId: 'env',
                    name: 'shop-db',
                    appName: 'shop-db-k2j8x1',
                    databaseName: 'shop',
                    databaseUser: 'shop',
                    databasePassword: 'pg-secret',
                },
                {
                    kind: 'mysql',
                    mysqlId: 'my',
                    environmentId: 'env',
                    name: 'blog-db',
                    appName: 'blog-db-q9w8e7',
                    databaseName: 'blog',
                    databaseUser: 'blog',
                    databasePassword: 'my-secret',
                    databaseRootPassword: 'root-secret',
                },
                { kind: 'redis', redisId: 'rd', environmentId: 'env', name: 'cache', appName: 'cache-z1', databasePassword: 'rd-secret' },
                { kind: 'mariadb', mariadbId: 'gone', environmentId: 'env', name: 'old-db', appName: 'old-db-x0', databaseName: 'old', databaseRootPassword: 'x' },
                { kind: 'application', applicationId: 'web', environmentId: 'env', name: 'web', appName: 'web-a1' },
            ],
        },
    ]);
    const record = await Import.query().forceCreate({
        workspace_id: workspace.id,
        user_id: workspace.owner_id,
        machine_id: machine.id,
        platform: 'dokploy',
        source: 'api',
        label: 'https://dokploy.example.com',
        status: Import.READY,
        snapshot,
    });
    const project = await Project.query().forceCreate({ workspace_id: workspace.id, uid: randomUid(), name: 'Shop' });
    const moved: Record<string, [string, number]> = {
        'postgres:pg': ['shop-db', 5433],
        'mysql:my': ['blog-db', 3306],
        'redis:rd': ['cache', 6379],
        'mariadb:gone': ['old-db', 3307],
        'application:web': ['web', 3000],
    };
    for (const [key, [service, port]] of Object.entries(moved)) {
        const job = await DaemonJob.query().create({
            id: randomUUID(),
            machine_id: machine.id,
            user_id: workspace.owner_id,
            kind: 'deploy',
            service,
            state: 'succeeded',
            finished_at: now(),
            command: { job: { type: 'deploy', service, port } },
        });
        await ImportItem.query().forceCreate({ import_id: record.id, key, project_id: project.id, service, state: ImportItem.DONE, daemon_job_id: job.id });
    }

    return [workspace, machine, record];
}

/** The jobs sent to the gateway, in order. */
function dokployCopyJobsSent(): Bag[] {
    return Http.recorded()
        .map(([request]) => request)
        .filter((request) => request.url().endsWith('/commands'))
        .map((request) => (JSON.parse(request.body()) as Bag).command?.job ?? null)
        .filter((job): job is Bag => Boolean(job));
}

async function finishCopyJob(id: string, state: string, result: Bag = {}, log: string[] = []): Promise<DaemonJob> {
    const job = await DaemonJob.query().findOrFail(id);
    await job.forceFill({ state, finished_at: now(), result, log }).save();
    await DokployData.make().jobFinished(job);

    return job;
}

async function copyJobOf(key: string): Promise<string> {
    return String((await ImportItem.query().where('key', key).value('data_job_id')) ?? '');
}

const dataUrl = (workspace: Workspace, record: Import): string => `${workspace.url()}/imports/${record.id}/data`;
const pageUrl = (workspace: Workspace, record: Import): string => `${workspace.url()}/imports/${record.id}`;
const movesOf = async (record: Import): Promise<Bag> => (await Imports.moves(record)) as Bag;
const itemOf = async (key: string): Promise<ImportItem> => ImportItem.query().where('key', key).sole();
const adoptedOf = async (key: string): Promise<unknown> => ImportItem.query().where('key', key).value('data_adopted');
const typesAndServices = (): [unknown, unknown][] => dokployCopyJobsSent().map((job) => [job.type, job.service]);
const toolNames = (tools: unknown): string[] => ((tools ?? []) as Bag[]).map((tool) => tool.name as string);
const deployWithDomain = async (workspace: Workspace, machine: Machine, service: string, domains: string[]): Promise<DaemonJob> =>
    DaemonJob.query().create({
        id: randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service,
        state: 'succeeded',
        finished_at: now(),
        created_at: now().addMinute(),
        command: { job: { type: 'deploy', service, port: 3000, domains } },
    });

test('Copy data is off unless switched on: its route, API endpoint, MCP tool and button aren’t there', async () => {
    expect(appConfig('imports.dokploy.copy')).toBe(false);
    const [workspace, , record] = await dokployCopyImport(false, false);
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(dataUrl(workspace, record))).assertNotFound();
    (await actingAs(owner).get(pageUrl(workspace, record))).assertOk().assertInertia((page) => page.where('canCopyData', false));

    const key = await mcpKey(workspace);
    const listed = toolNames((await mcpRequest(workspace, key, 'tools/list')).json('result.tools'));
    expect(listed).not.toContain('copy_import_data');
    expect(listed).toContain('move_import');
    expect((await mcpCall(workspace, key, 'copy_import_data', { import: record.id, confirm: 'old-box' })).text).toContain('That tool isn’t available here.');

    const [, api] = await McpToken.issueKey(workspace, owner, 'CI', [...Scopes.ALL], McpToken.API);
    (await withHeader('Authorization', `Bearer ${api}`).postJson(`/api/v1/imports/${record.id}/data`, { confirm: 'old-box' })).assertNotFound();
    (await withHeader('Authorization', `Bearer ${api}`).postJson('/api/v1/tools/copy_import_data', { import: record.id, confirm: 'old-box' })).assertNotFound();
    const apiTools = toolNames((await withHeader('Authorization', `Bearer ${api}`).getJson('/api/v1/tools')).assertOk().json('data'));
    expect(apiTools).not.toContain('copy_import_data');
    expect(apiTools).toContain('move_import');
    expect(Object.keys((await getJson('/api/v1/openapi.json')).assertOk().json('paths') as Bag)).not.toContain('/imports/{import}/data');
    expect(dokployCopyJobsSent()).toEqual([]);
    expect(await ImportItem.query().whereNotNull('data_state').count()).toBe(0);

    // Switched on, the page offers it and agents see the tool.
    config({ 'imports.dokploy.copy': true });
    (await actingAs(owner).get(pageUrl(workspace, record))).assertInertia((page) => page.where('canCopyData', true));
    expect(toolNames((await mcpRequest(workspace, key, 'tools/list')).json('result.tools'))).toContain('copy_import_data');
});

test('a Coolify import’s copy names Coolify, and says which databases start empty', async () => {
    const [workspace, , record] = await dokployCopyImport();
    const snapshot = structuredClone(record.snapshot) as Bag;
    const services = snapshot.projects[0].environments[0].services as Bag[];
    services.find((service) => service.id === 'rd')!.kind = 'valkey';
    services.push({ ...services.find((service) => service.id === 'gone')!, id: 'ch', kind: 'clickhouse' });
    await record.forceFill({ platform: 'coolify', snapshot }).save();
    await ImportItem.query().where('key', 'redis:rd').update({ key: 'valkey:rd' });
    const gone = await itemOf('mariadb:gone');
    await ImportItem.query().forceCreate({ import_id: record.id, key: 'clickhouse:ch', project_id: gone.project_id, service: 'events', state: ImportItem.DONE });

    (await actingAs(await ownerOf(workspace)).post(dataUrl(workspace, record))).assertSessionHasNoErrors();

    const moves = await movesOf(record);
    matchArray(moves['valkey:rd'].data, { state: 'skipped', note: 'Valkey starts empty: it’s a cache. Copy it yourself if it holds more.' });
    matchArray(moves['clickhouse:ch'].data, { state: 'skipped', note: 'ClickHouse starts empty: ServerOS doesn’t copy its data yet. Copy it yourself.' });
    matchArray(moves['mariadb:gone'].data, { state: 'failed', note: 'Coolify’s old-db isn’t running on old-box, so there’s nothing to copy from.' });

    await finishCopyJob(await copyJobOf('postgres:pg'), 'succeeded');
    await finishCopyJob(await copyJobOf('postgres:pg'), 'succeeded', { exit_code: 0 }, ['serveros-copy rows 1']);
    const note = 'Rows match in 1 table. Counts are from the dump: Coolify keeps taking writes.';
    matchArray((await movesOf(record))['postgres:pg'].data, { state: 'copied', note });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'import.data').sole())).toContain(`copied the data of shop-db from Coolify (${note})`);
});

test('copying adopts Dokploy’s database container, copies into the ServerOS one the machine reports, checks the rows and lets go after', async () => {
    const [workspace, , record] = await dokployCopyImport();
    const owner = await ownerOf(workspace);

    (await actingAs(owner).post(dataUrl(workspace, record))).assertSessionHasNoErrors();

    // Dokploy's containers aren't ServerOS's yet: they're adopted first, which changes nothing about them.
    expect(typesAndServices()).toEqual([
        ['adopt', 'docker:pg1'],
        ['adopt', 'docker:my1'],
    ]);
    const moves = await movesOf(record);
    expect(moves['postgres:pg'].data.state).toBe('adopting');
    matchArray(moves['redis:rd'].data, { state: 'skipped', note: 'Redis starts empty: it’s a cache. Copy it yourself if it holds more.' });
    matchArray(moves['mariadb:gone'].data, { state: 'failed', note: 'Dokploy’s old-db isn’t running on old-box, so there’s nothing to copy from.' });

    // Once adopted, the copy runs in Dokploy's container, with both logins as settings, and the ServerOS container it must reach.
    await finishCopyJob(await copyJobOf('postgres:pg'), 'succeeded');
    const exec = dokployCopyJobsSent().at(-1)!;
    matchArray(exec, { type: 'service_exec', service: 'docker:pg1', timeout_secs: 3600 });
    expect(exec.env).toEqual({
        TARGET_HOST: '172.17.0.1',
        TARGET_PORT: '5433',
        TARGET_ID: 'aaaaaaaaaaaa',
        SOURCE_USER: 'shop',
        SOURCE_PASSWORD: 'pg-secret',
        SOURCE_DB: 'shop',
        TARGET_USER: 'shop',
        TARGET_PASSWORD: 'pg-secret',
        TARGET_DB: 'shop',
    });
    expect(exec.command).toContain('pg_dump');
    expect(exec.command).not.toContain('pg-secret');
    expect((await movesOf(record))['postgres:pg'].data.state).toBe('copying');

    await finishCopyJob(await copyJobOf('postgres:pg'), 'succeeded', { exit_code: 0 }, [
        '$ sh',
        'serveros-copy other analytics',
        'serveros-copy other logs',
        'serveros-copy rows 3',
    ]);
    const note =
        'Rows match in 3 tables. Counts are from the dump: Dokploy keeps taking writes. Not copied: analytics, logs, also on Dokploy’s server. Move them yourself if apps use them.';
    matchArray((await movesOf(record))['postgres:pg'].data, { state: 'copied', note });
    expect(await ActivityLine.sentence(await Activity.query().where('action', 'import.data').sole())).toContain(`copied the data of shop-db from Dokploy (${note})`);
    // Dokploy's container is let go of again, once the machine says so.
    expect(dokployCopyJobsSent().at(-1)).toEqual({ type: 'unadopt', service: 'docker:pg1' });
    expect(await adoptedOf('postgres:pg')).toBe('docker:pg1');
    const unadopt = await DaemonJob.query().where('kind', 'unadopt').sole();
    await unadopt.forceFill({ state: 'succeeded', finished_at: now() }).save();
    await DokployData.make().jobFinished(unadopt);
    expect(await adoptedOf('postgres:pg')).toBeNull();

    // A copy whose rows don't match fails, saying which, and lets go too.
    await finishCopyJob(await copyJobOf('mysql:my'), 'succeeded');
    await finishCopyJob(await copyJobOf('mysql:my'), 'succeeded', { exit_code: 3 }, [
        'serveros-copy other analytics',
        'The row counts differ. In Dokploy’s dump:',
        'posts 2',
        'In ServerOS:',
        'posts 1',
    ]);
    matchArray((await movesOf(record))['mysql:my'].data, {
        state: 'failed',
        note: 'The row counts differ. In Dokploy’s dump:\nposts 2\nIn ServerOS:\nposts 1\nServerOS’s blog-db may now be empty or hold only part of the data. Copy the data again.',
    });
    expect(dokployCopyJobsSent().at(-1)).toEqual({ type: 'unadopt', service: 'docker:my1' });

    expect(await ActivityLine.sentence(await Activity.query().where('action', 'import.copy').sole())).toContain(
        `${owner.name} started copying the databases’ data from https://dokploy.example.com`,
    );
});

pestTest(
    'a copy’s note says its counts are the dump’s, and how far MySQL’s and MongoDB’s dumps are one moment',
    {
        Postgres: ['postgres:pg', 'serveros-copy rows 4', 'Rows match in 4 tables. Counts are from the dump: Dokploy keeps taking writes.'],
        MySQL: [
            'mysql:my',
            'serveros-copy rows 4',
            'Rows match in 4 tables. Counts are from the dump: Dokploy keeps taking writes. Only InnoDB tables are dumped at a single moment.',
        ],
        MariaDB: [
            'mariadb:gone',
            'serveros-copy rows 1',
            'Rows match in 1 table. Counts are from the dump: Dokploy keeps taking writes. Only InnoDB tables are dumped at a single moment.',
        ],
        MongoDB: [
            'mongo:mg',
            'serveros-copy rows 2',
            'Documents match in 2 collections. Counts are from the dump: Dokploy keeps taking writes. Each collection is dumped at its own moment.',
        ],
    },
    async (key: string, rows: string, note: string) => {
        const [workspace, machine, record] = await dokployCopyImport();
        const job = await DaemonJob.query().create({
            id: randomUUID(),
            machine_id: machine.id,
            user_id: workspace.owner_id,
            kind: 'service_exec',
            service: 'docker:x',
            state: 'running',
            command: { timeout_secs: 3660, job: { type: 'service_exec', timeout_secs: 3600 } },
        });
        await ImportItem.query().updateOrCreate({ import_id: record.id, key }, { service: 'db', state: ImportItem.DONE, data_state: 'copying', data_job_id: job.id });
        await finishCopyJob(job.id, 'succeeded', { exit_code: 0 }, [rows]);

        const item = await itemOf(key);
        expect(item.data_state).toBe('copied');
        expect(item.data_note).toBe(note);
    },
);

test('a container ServerOS already managed copies straight away, isn’t let go of after, and copying again replaces the data', async () => {
    const [workspace, , record] = await dokployCopyImport(true);
    const owner = await ownerOf(workspace);

    await actingAs(owner).post(dataUrl(workspace, record));
    expect(typesAndServices()).toEqual([
        ['service_exec', 'docker:pg1'],
        ['adopt', 'docker:my1'],
    ]);
    await finishCopyJob(await copyJobOf('postgres:pg'), 'succeeded', { exit_code: 0 }, ['serveros-copy rows 1']);
    expect((await movesOf(record))['postgres:pg'].data.note).toBe('Rows match in 1 table. Counts are from the dump: Dokploy keeps taking writes.');
    expect(dokployCopyJobsSent().map((job) => job.type)).not.toContain('unadopt');

    // While one copy runs, another isn't started for it.
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    await actingAs(owner).post(dataUrl(workspace, record));
    expect(typesAndServices()).toEqual([['service_exec', 'docker:pg1']]);
});

test('nothing is copied into a ServerOS copy the machine doesn’t report running, and the port is its latest deploy’s', async () => {
    const [workspace, machine, record] = await dokployCopyImport(true);
    const owner = await ownerOf(workspace);
    const inventory = structuredClone(machine.inventory) as Bag;
    // Stopped, then gone.
    inventory.services[3].status = 'exited';
    inventory.services.splice(4, 1);
    await machine.forceFill({ inventory }).save();

    await actingAs(owner).post(dataUrl(workspace, record));
    await finishCopyJob(await copyJobOf('mysql:my'), 'succeeded');
    matchArray((await movesOf(record))['postgres:pg'].data, { state: 'failed', note: 'ServerOS’s shop-db isn’t running on old-box. Start it, then copy the data again.' });
    matchArray((await movesOf(record))['mysql:my'].data, { state: 'failed', note: 'ServerOS’s blog-db isn’t running on old-box. Start it, then copy the data again.' });
    expect(dokployCopyJobsSent().map((job) => job.type)).not.toContain('service_exec');

    // Running again, on the port it was deployed with since.
    inventory.services[3].status = 'running';
    await machine.forceFill({ inventory }).save();
    await DaemonJob.query().create({
        id: randomUUID(),
        machine_id: machine.id,
        user_id: workspace.owner_id,
        kind: 'deploy',
        service: 'shop-db',
        state: 'succeeded',
        finished_at: now(),
        created_at: now().addMinute(),
        command: { job: { type: 'deploy', service: 'shop-db', port: 5544 } },
    });
    await DokployData.make().start((await record.fresh())!, owner);
    matchArray(
        dokployCopyJobsSent()
            .filter((job) => job.type === 'service_exec')
            .at(-1)!.env,
        { TARGET_PORT: '5544', TARGET_ID: 'aaaaaaaaaaaa' },
    );
});

test('a database whose apps serve from ServerOS with a domain isn’t copied over', async () => {
    const [workspace, machine, record] = await dokployCopyImport(true);
    await deployWithDomain(workspace, machine, 'web', ['shop.example.com']);

    (await actingAs(await ownerOf(workspace)).post(dataUrl(workspace, record))).assertSessionHasErrors({ import: 'No copy started. Each database’s row says why.' });
    matchArray((await movesOf(record))['postgres:pg'].data, {
        state: 'skipped',
        note: 'Not copied: web serve from ServerOS with a domain, so ServerOS’s copy may hold newer data than Dokploy’s. Copying would replace it.',
    });
    expect(dokployCopyJobsSent()).toEqual([]);
});

test('a database an app of another project uses isn’t copied over once that app serves from ServerOS with a domain', async () => {
    const [workspace, machine, record] = await dokployCopyImport(true);
    // Moving pointed "storefront" at shop-db, since its env names it; "docs" names no database.
    const store = DokploySnapshot.make([
        {
            project: { projectId: 'prj2', name: 'Store' },
            environments: [{ environmentId: 'env2', name: 'production', env: 'DB=postgres://shop:pg-secret@shop-db-k2j8x1:5432/shop' }],
            services: [
                { kind: 'application', applicationId: 'store', environmentId: 'env2', name: 'storefront', appName: 'store-b2', env: 'DATABASE_URL=${{environment.DB}}' },
                { kind: 'application', applicationId: 'docs', environmentId: 'env2', name: 'docs', appName: 'docs-c3', env: 'SITE=docs' },
            ],
        },
    ]) as Bag;
    const snapshot = structuredClone(record.snapshot) as Bag;
    snapshot.projects.push(store.projects[0]);
    await record.forceFill({ snapshot }).save();
    const other = await Project.query().forceCreate({ workspace_id: workspace.id, uid: randomUid(), name: 'Store' });
    for (const [key, service] of Object.entries({ 'application:store': 'storefront', 'application:docs': 'docs' })) {
        await ImportItem.query().forceCreate({ import_id: record.id, key, project_id: other.id, service, state: ImportItem.DONE });
        // Both serve from ServerOS with a domain now.
        await deployWithDomain(workspace, machine, service, [`${service}.example.com`]);
    }

    await DokployData.make().start((await record.fresh())!, await ownerOf(workspace));

    matchArray((await movesOf(record))['postgres:pg'].data, {
        state: 'skipped',
        note: 'Not copied: storefront serve from ServerOS with a domain, so ServerOS’s copy may hold newer data than Dokploy’s. Copying would replace it.',
    });
    // MySQL's isn't named by either app, so it copies.
    expect(dokployCopyJobsSent().map((job) => job.service)).toEqual(['docker:my1']);
});

test('an older daemon is told to update before copying, and a copy already claimed isn’t started twice', async () => {
    const [workspace, machine, record] = await dokployCopyImport();
    const owner = await ownerOf(workspace);
    await machine.forceFill({ daemon_version: '0.1.1-pre.30' }).save();
    (await actingAs(owner).post(dataUrl(workspace, record))).assertSessionHasErrors({
        import: 'old-box’s daemon is too old to copy data. It updates itself, or run “sudo serverosd update” on the machine.',
    });
    expect(dokployCopyJobsSent()).toEqual([]);

    await machine.forceFill({ daemon_version: '0.1.1-pre.53' }).save();
    // Another request claimed Postgres a moment ago.
    await ImportItem.query().where('key', 'postgres:pg').update({ data_state: 'copying' });
    await DokployData.make().start((await record.fresh())!, owner);
    expect(dokployCopyJobsSent().map((job) => job.service)).toEqual(['docker:my1']);
});

test('an adopt the machine and settle() both report starts one copy', async () => {
    const [workspace, , record] = await dokployCopyImport();
    await DokployData.make().start(record, await ownerOf(workspace));
    const adopt = await DaemonJob.query().findOrFail(await copyJobOf('postgres:pg'));
    await adopt.forceFill({ state: 'succeeded', finished_at: now() }).save();

    // The other one's word comes in after this one has read the item, still adopting, and before it moves it on.
    const data = DokployData.make();
    let raced = false;
    ImportItem.retrieved(async (item: ImportItem) => {
        if (!raced && item.data_job_id === adopt.id) {
            raced = true;
            await data.jobFinished(adopt);
        }
    });
    try {
        await data.jobFinished(adopt);
    } finally {
        ImportItem.flushEventListeners();
    }

    // The other word came in while this one ran (models fire retrieved as they're read).
    expect(raced).toBe(true);
    expect(dokployCopyJobsSent().filter((job) => job.type === 'service_exec' && job.service === 'docker:pg1')).toHaveLength(1);
});

test('a request that ends right after a copy’s job is sent leaves the item tracking it, so the machine’s word and imports:tidy settle it and let go after', async () => {
    const [workspace, , record] = await dokployCopyImport();
    // The gateway takes Postgres's adopt, then its copy, and each time the request ends before anything after it runs.
    const sent: [string, string, string][] = [];
    let dies = ['adopt', 'service_exec'];
    Http.fake({
        '127.0.0.1:8090/*': (request: HttpRequest) => {
            const body = JSON.parse(request.body() || '{}') as Bag;
            const job = body.command?.job ?? null;
            if (request.url().endsWith('/commands') && job !== null && typeof job === 'object') {
                sent.push([job.type, job.service, body.id]);
                if (job.service === 'docker:pg1' && dies.includes(job.type)) {
                    dies = dies.filter((type) => type !== job.type);
                    throw new Error('The request ended.');
                }
            }

            return Http.response({ queued: true }, 202);
        },
    });

    await expect(DokployData.make().start(record, await ownerOf(workspace))).rejects.toThrow('The request ended.');
    const [type, service, adopt] = sent[0];
    expect([type, service]).toEqual(['adopt', 'docker:pg1']);
    let item = await itemOf('postgres:pg');
    expect(item.data_state).toBe('adopting');
    expect(item.data_job_id).toBe(adopt);

    // The machine's word on the adopt finds the item and starts the copy, whose request ends the same way.
    await expect(finishCopyJob(adopt, 'succeeded')).rejects.toThrow('The request ended.');
    const [copyType, , copy] = sent[1];
    expect(copyType).toBe('service_exec');
    item = await itemOf('postgres:pg');
    expect(item.data_state).toBe('copying');
    expect(item.data_job_id).toBe(copy);
    expect(item.data_adopted).toBe('docker:pg1');

    // The copy finished without word reaching the panel: imports:tidy settles it and lets go of Dokploy's container.
    await (await DaemonJob.query().findOrFail(copy)).forceFill({ state: 'succeeded', finished_at: now(), result: { exit_code: 0 }, log: ['serveros-copy rows 2'] }).save();
    await ImportItem.query()
        .where('key', 'postgres:pg')
        .update({ updated_at: now().subMinutes(20) });
    await artisan('imports:tidy').assertSuccessful();
    expect((await movesOf(record))['postgres:pg'].data.state).toBe('copied');
    expect(sent.at(-1)!.slice(0, 2)).toEqual(['unadopt', 'docker:pg1']);
});

test('a copy’s job goes to the machine only once the item links it, and one the gateway turns away fails the copy', async () => {
    const [workspace, , record] = await dokployCopyImport(true);
    const owner = await ownerOf(workspace);
    // Saving Postgres's link fails once: nothing reaches the machine, so nothing runs untracked.
    let failed = false;
    const update = Builder.prototype.update;
    const spy = vi.spyOn(Builder.prototype, 'update').mockImplementation(async function (this: Builder<Model>, values: Record<string, unknown>) {
        if (!failed && values.data_state === 'copying' && typeof values.data_job_id === 'string') {
            failed = true;
            throw new RuntimeException('The database went away.');
        }

        return update.call(this, values);
    });
    try {
        await DokployData.make().start(record, owner);
    } finally {
        spy.mockRestore();
    }
    expect(failed).toBe(true);
    matchArray((await movesOf(record))['postgres:pg'].data, { state: 'failed', note: 'The database went away.' });
    expect(await ImportItem.query().where('key', 'postgres:pg').value('data_job_id')).toBeNull();
    expect(await DaemonJob.query().where('kind', 'service_exec').exists()).toBe(false);
    expect(dokployCopyJobsSent().map((job) => job.service)).toEqual(['docker:my1']);

    // The job can't be sent: it never ran, so the copy fails saying why, and nothing is said to be partial.
    config({ 'daemon.gateway_secret': '' });
    await DokployData.make().start((await record.fresh())!, owner);
    matchArray((await movesOf(record))['postgres:pg'].data, { state: 'failed', note: 'Daemon commands are not configured on this panel.' });
});

test('a copy whose adopt finishes once an app that uses the database serves from ServerOS with a domain isn’t run, and Dokploy’s container is let go of', async () => {
    const [workspace, machine, record] = await dokployCopyImport();
    await DokployData.make().start(record, await ownerOf(workspace));
    const adopt = await copyJobOf('postgres:pg');
    // Before the adopt finishes, web was deployed with a domain.
    await deployWithDomain(workspace, machine, 'web', ['shop.example.com']);

    await finishCopyJob(adopt, 'succeeded');

    matchArray((await movesOf(record))['postgres:pg'].data, {
        state: 'skipped',
        note: 'Not copied: web serve from ServerOS with a domain, so ServerOS’s copy may hold newer data than Dokploy’s. Copying would replace it.',
    });
    expect(dokployCopyJobsSent().map((job) => job.type)).not.toContain('service_exec');
    expect(dokployCopyJobsSent().at(-1)).toEqual({ type: 'unadopt', service: 'docker:pg1' });
});

test('an app isn’t deployed with a domain while a database it may use is copying from Dokploy', async () => {
    const [workspace, machine, record] = await dokployCopyImport();
    const owner = await ownerOf(workspace);
    const queue = DaemonJobQueue.make();
    const deploy = (service: string, domains: string[] = []) => queue.queue(machine, owner, 'deploy', { type: 'deploy', service, port: 3000, domains }, service);
    await DokployData.make().start(record, owner);
    const refusal = 'web may use shop-db, whose data is copying from Dokploy now. The copy would replace what a domain writes to it. Add the domain once the copy has finished.';

    const refused = async (): Promise<void> => {
        const error = (await deploy('web', ['shop.example.com']).catch((e: unknown) => e)) as Error;
        expect(error).toBeInstanceOf(RuntimeException);
        expect(error.message).toContain(refusal);
    };

    // Adopting, then copying: refused, and it never reaches the machine.
    await refused();
    await finishCopyJob(await copyJobOf('postgres:pg'), 'succeeded');
    await refused();
    expect(await DaemonJob.query().where('kind', 'deploy').where('service', 'web').where('state', 'refused').count()).toBe(2);
    expect(dokployCopyJobsSent().filter((job) => job.type === 'deploy')).toEqual([]);

    // Without a domain, or for a service of another machine, it deploys.
    expect((await deploy('web')).state).toBe('queued');
    const elsewhere = await MachineFactory.new().for(workspace).create({ uid: randomUUID(), last_seen_at: now() });
    expect((await queue.queue(elsewhere, owner, 'deploy', { type: 'deploy', service: 'web', port: 3000, domains: ['shop.example.com'] }, 'web')).state).toBe('queued');

    // Once the copy has finished, so does it with a domain.
    await finishCopyJob(await copyJobOf('postgres:pg'), 'succeeded', { exit_code: 0 }, ['serveros-copy rows 1']);
    await finishCopyJob(await copyJobOf('mysql:my'), 'failed');
    expect((await deploy('web', ['shop.example.com'])).state).toBe('queued');
});

test('a copy whose job ended without word, or whose machine went quiet for longer than it may run, can be started again, but not one that may still run', async () => {
    const [workspace, machine, record] = await dokployCopyImport(true);
    const owner = await ownerOf(workspace);
    const job = (state: string, at: ReturnType<typeof now>) =>
        DaemonJob.query().create({
            id: randomUUID(),
            machine_id: machine.id,
            user_id: workspace.owner_id,
            kind: 'service_exec',
            service: 'docker:pg1',
            state,
            created_at: at,
            updated_at: at,
            command: { timeout_secs: 3660, job: { type: 'service_exec' } },
        });
    const copying = (j: DaemonJob) => ImportItem.query().where('key', 'postgres:pg').update({ data_state: 'copying', data_job_id: j.id });
    const sent = () =>
        dokployCopyJobsSent()
            .filter((j) => j.type === 'service_exec')
            .map((j) => j.service);
    const data = DokployData.make();

    // Still running on the machine: left alone, even when it's been quiet a while (a big dump says nothing).
    await copying(await job('running', now().subMinutes(30)));
    await data.start((await record.fresh())!, owner);
    expect(sent()).toEqual([]);

    // The panel stopped waiting a moment ago: the copy may still be running there.
    await copying(await job('cancelled', now()));
    await data.start((await record.fresh())!, owner);
    expect(sent()).toEqual([]);

    // Its job finished, but the item never heard: it's copied again.
    await copying(await job('failed', now()));
    await data.start((await record.fresh())!, owner);
    expect(sent()).toEqual(['docker:pg1']);

    // Said to run, but nothing heard for longer than the job may take: the machine died or its daemon restarted.
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
    await copying(await job('running', now().subSeconds(3660 + 121)));
    await data.start((await record.fresh())!, owner);
    expect(sent()).toEqual(['docker:pg1']);
});

test('of two requests that read the same stuck copy, only the first reclaims it', async () => {
    const [workspace, , record] = await dokployCopyImport(true);
    // Claimed by a request that never queued its job.
    await ImportItem.query()
        .whereIn('key', ['postgres:pg', 'mysql:my'])
        .update({ data_state: 'copying', data_job_id: null, updated_at: now().subMinutes(10) });
    const item = await itemOf('postgres:pg');

    // Another request reclaims it after this one has read it, stuck, and before this one claims it.
    let raced = false;
    ImportItem.retrieved(async (read: ImportItem) => {
        if (!raced && read.id === item.id) {
            raced = true;
            await ImportItem.query().whereKey(item.id).update({ data_state: 'copying', data_job_id: null, updated_at: now() });
        }
    });
    try {
        await DokployData.make().start((await record.fresh())!, await ownerOf(workspace));
    } finally {
        ImportItem.flushEventListeners();
    }

    // The other request's claim stands, for its own job: this one queued none for it. MySQL's, which no one
    // else claimed, it reclaims.
    expect(raced).toBe(true);
    expect(dokployCopyJobsSent().map((job) => job.service)).toEqual(['docker:my1']);
    const after = await ImportItem.query().whereKey(item.id).sole();
    expect(after.data_state).toBe('copying');
    expect(after.data_job_id).toBeNull();
});

test('Copy data says so when nothing started, and the MCP tool is marked destructive', async () => {
    const [workspace, , record] = await dokployCopyImport();
    await ImportItem.query().whereIn('key', ['postgres:pg', 'mysql:my', 'mariadb:gone']).update({ state: ImportItem.FAILED });

    (await actingAs(await ownerOf(workspace)).post(dataUrl(workspace, record))).assertSessionHasErrors({ import: 'No copy started. Each database’s row says why.' });
    expect((await movesOf(record))['redis:rd'].data.state).toBe('skipped');
    expect(await Activity.query().where('action', 'import.copy').count()).toBe(0);
    expect((new CopyImportData().definition() as Bag).annotations.destructiveHint).toBe(true);
});

test('copying needs an admin and something moved', async () => {
    const [workspace, , record] = await dokployCopyImport();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member, { role: 'member' });

    (await actingAs(member).post(dataUrl(workspace, record))).assertForbidden();
    await ImportItem.query().update({ state: ImportItem.FAILED });
    (await actingAs(await ownerOf(workspace)).post(dataUrl(workspace, record))).assertSessionHasErrors('import');
    expect(dokployCopyJobsSent()).toEqual([]);
});

test('copying takes what managing machines does, as well as settings', async () => {
    const [workspace, , record] = await dokployCopyImport();
    const role = (await workspace.customRoles().create({ name: 'Settings only', permissions: [WorkspacePermission.ManageSettings] })) as WorkspaceCustomRole;
    const sam = await UserFactory.new().create();
    await workspace.members().attach(sam, { role: 'member', custom_role_id: role.id });
    expect(await (await workspace.fresh())!.allows(sam, WorkspacePermission.ManageSettings)).toBe(true);

    (await actingAs(sam).post(dataUrl(workspace, record))).assertForbidden();
    expect(dokployCopyJobsSent()).toEqual([]);
});

test('nothing is copied on a machine moved to another workspace, or one that’s offline', async () => {
    const [workspace, machine, record] = await dokployCopyImport();
    const owner = await ownerOf(workspace);
    await machine.forceFill({ workspace_id: (await WorkspaceFactory.new().create()).id }).save();
    (await actingAs(owner).post(dataUrl(workspace, record))).assertSessionHasErrors({ import: 'old-box isn’t in this workspace any more. Choose another machine to move it to.' });

    await machine.forceFill({ workspace_id: workspace.id, last_seen_at: now().subHour() }).save();
    (await actingAs(owner).post(dataUrl(workspace, record))).assertSessionHasErrors('import');
    expect(dokployCopyJobsSent()).toEqual([]);
    expect(await ImportItem.query().whereNotNull('data_state').count()).toBe(0);
});

test('a copy doesn’t start once its adopt is over on a machine moved to another workspace, and what it adopted is let go of', async () => {
    const [workspace, machine, record] = await dokployCopyImport();
    await DokployData.make().start(record, await ownerOf(workspace));
    const pg = await DaemonJob.query().findOrFail(await copyJobOf('postgres:pg'));
    const my = await DaemonJob.query().findOrFail(await copyJobOf('mysql:my'));
    await machine.forceFill({ workspace_id: (await WorkspaceFactory.new().create()).id }).save();
    const moved = 'old-box isn’t in this workspace any more. Choose another machine to move it to.';

    // The machine's word on Postgres's adopt.
    await finishCopyJob(pg.id, 'succeeded');
    // MySQL's adopt finished without word reaching it, and imports:tidy settles it.
    await my.forceFill({ state: 'succeeded', finished_at: now() }).save();
    await ImportItem.query()
        .where('key', 'mysql:my')
        .update({ updated_at: now().subMinutes(20) });
    await artisan('imports:tidy').assertSuccessful();

    const moves = await movesOf(record);
    matchArray(moves['postgres:pg'].data, { state: 'failed', note: moved });
    matchArray(moves['mysql:my'].data, { state: 'failed', note: moved });
    expect(dokployCopyJobsSent().map((job) => job.type)).not.toContain('service_exec');
    // Letting go only undoes ServerOS's own adopt.
    expect(
        dokployCopyJobsSent()
            .filter((job) => job.type === 'unadopt')
            .map((job) => job.service),
    ).toEqual(['docker:pg1', 'docker:my1']);
});

test('an agent copies data only with a key that may run commands', async () => {
    const [workspace, , record] = await dokployCopyImport();

    const writeOnly = await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE]), 'copy_import_data', { import: record.id });
    expect(writeOnly.error).toBe(true);
    expect(writeOnly.text).toContain('can’t run commands');
    expect(dokployCopyJobsSent()).toEqual([]);

    const commands = await mcpCall(workspace, await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE, Scopes.COMMANDS]), 'copy_import_data', {
        import: record.id,
        confirm: 'old-box',
    });
    expect(commands.error).toBe(false);
    expect(dokployCopyJobsSent().map((job) => job.type)).toEqual(['adopt', 'adopt']);
});

test('an agent copies data only once it passes the machine’s name to confirm', async () => {
    const [workspace, , record] = await dokployCopyImport();
    const key = await mcpKey(workspace, null, [Scopes.READ, Scopes.WRITE, Scopes.COMMANDS]);

    const none = await mcpCall(workspace, key, 'copy_import_data', { import: record.id });
    expect(none.error).toBe(true);
    expect(none.text).toContain('Check with the person first, then call again with confirm set to the machine’s name exactly: “old-box”.');
    const wrong = await mcpCall(workspace, key, 'copy_import_data', { import: record.id, confirm: 'new-box' });
    expect(wrong.error).toBe(true);
    expect(wrong.text).toContain('confirm doesn’t match');
    expect(dokployCopyJobsSent()).toEqual([]);
    expect(await ImportItem.query().whereNotNull('data_state').count()).toBe(0);
    expect((new CopyImportData().inputSchema() as Bag).required).toEqual(['import', 'confirm']);

    expect((await mcpCall(workspace, key, 'copy_import_data', { import: record.id, confirm: ' old-box ' })).error).toBe(false);
    expect(dokployCopyJobsSent().map((job) => job.type)).toEqual(['adopt', 'adopt']);
});

test('a copy stuck adopting or copying is settled from its job, or failed once its machine went quiet, and what it adopted is let go of', async () => {
    const [workspace, machine, record] = await dokployCopyImport();
    const job = (state: string, result: Bag = {}, log: string[] = [], at: ReturnType<typeof now> | null = null) =>
        DaemonJob.query().create({
            id: randomUUID(),
            machine_id: machine.id,
            user_id: workspace.owner_id,
            kind: 'service_exec',
            service: 'docker:pg1',
            state,
            result,
            log,
            created_at: at ?? now(),
            updated_at: at ?? now(),
            command: { timeout_secs: 3660, job: { type: 'service_exec' } },
        });
    // Postgres's copy finished without word reaching it; MySQL's adopt never went out; MariaDB's copy is still running;
    // Redis's (as if it had one) is said to run on a machine that's said nothing for longer than it may take.
    await ImportItem.query()
        .where('key', 'postgres:pg')
        .update({ data_state: 'copying', data_adopted: 'docker:pg1', data_job_id: (await job('succeeded', { exit_code: 0 }, ['serveros-copy rows 2'])).id });
    await ImportItem.query().where('key', 'mysql:my').update({ data_state: 'adopting', data_job_id: null });
    await ImportItem.query()
        .where('key', 'mariadb:gone')
        .update({ data_state: 'copying', data_job_id: (await job('running')).id });
    await ImportItem.query()
        .where('key', 'redis:rd')
        .update({ data_state: 'copying', data_job_id: (await job('running', {}, [], now().subSeconds(3660 + 121))).id });
    await ImportItem.query().update({ updated_at: now().subMinutes(20) });

    await artisan('imports:tidy').assertSuccessful();

    const moves = await movesOf(record);
    matchArray(moves['postgres:pg'].data, { state: 'copied', note: 'Rows match in 2 tables. Counts are from the dump: Dokploy keeps taking writes.' });
    matchArray(moves['mysql:my'].data, { state: 'failed', note: 'The copy didn’t start. Copy the data again.' });
    expect(moves['mariadb:gone'].data.state).toBe('copying');
    matchArray(moves['redis:rd'].data, {
        state: 'failed',
        note: 'old-box stopped reporting on the copy.\nServerOS’s cache may now be empty or hold only part of the data. Copy the data again.',
    });
    expect(dokployCopyJobsSent()).toEqual([{ type: 'unadopt', service: 'docker:pg1' }]);
});

test('a container the panel couldn’t let go of is let go of by imports:tidy', async () => {
    await dokployCopyImport();
    await ImportItem.query().where('key', 'postgres:pg').update({ data_state: 'copied', data_adopted: 'docker:pg1' });

    await artisan('imports:tidy').assertSuccessful();

    expect(dokployCopyJobsSent()).toEqual([{ type: 'unadopt', service: 'docker:pg1' }]);
    expect(await adoptedOf('postgres:pg')).toBe('docker:pg1');
});

test('an unadopt that fails on the machine is asked again by imports:tidy, and only one that worked lets go', async () => {
    await dokployCopyImport(true);
    const data = DokployData.make();
    await ImportItem.query().where('key', 'postgres:pg').update({ data_state: 'copied', data_adopted: 'docker:pg1' });
    const unadopts = () => dokployCopyJobsSent().filter((job) => job.type === 'unadopt').length;

    await artisan('imports:tidy').assertSuccessful();
    const first = await DaemonJob.query().where('kind', 'unadopt').sole();
    // On its way: not asked twice.
    await artisan('imports:tidy').assertSuccessful();
    expect(unadopts()).toBe(1);

    // It failed on the machine: the container is still adopted.
    await first.forceFill({ state: 'failed', finished_at: now(), error: { message: 'state store locked' } }).save();
    await data.jobFinished(first);
    expect(await adoptedOf('postgres:pg')).toBe('docker:pg1');

    // Asked again, though not straight away.
    await artisan('imports:tidy').assertSuccessful();
    expect(unadopts()).toBe(1);
    travel(31).minutes();
    await artisan('imports:tidy').assertSuccessful();
    expect(unadopts()).toBe(2);

    // An unadopt of another container on the same machine, or of this one on another machine, lets nothing go.
    const second = await DaemonJob.query().where('kind', 'unadopt').whereKeyNot(first.id).sole();
    const other = await DaemonJob.query().create({
        id: randomUUID(),
        machine_id: (await MachineFactory.new().create()).id,
        kind: 'unadopt',
        service: 'docker:pg1',
        state: 'succeeded',
    });
    await data.jobFinished(other);
    expect(await adoptedOf('postgres:pg')).toBe('docker:pg1');

    await second.forceFill({ state: 'succeeded', finished_at: now() }).save();
    await data.jobFinished(second);
    expect(await adoptedOf('postgres:pg')).toBeNull();
    await artisan('imports:tidy').assertSuccessful();
    expect(unadopts()).toBe(2);
});

pestTest(
    'an import isn’t discarded while a copy is under way or ServerOS still holds a Dokploy container it adopted',
    {
        adopting: ['adopting', null],
        copying: ['copying', 'docker:pg1'],
        'copied, not let go of yet': ['copied', 'docker:pg1'],
    },
    async (state: string, adopted: string | null) => {
        const [workspace, , record] = await dokployCopyImport();
        const owner = await ownerOf(workspace);
        const url = pageUrl(workspace, record);
        await ImportItem.query().where('key', 'postgres:pg').update({ data_state: state, data_adopted: adopted });

        (await actingAs(owner).delete(url)).assertSessionHasErrors({
            import: 'Wait until its data has copied and ServerOS has let go of Dokploy’s database containers, then discard it.',
        });
        expect(await Import.query().whereKey(record.id).exists()).toBe(true);
        expect(await adoptedOf('postgres:pg')).toBe(adopted);

        // Once the copy is over and the machine said it let go, it goes.
        await ImportItem.query().where('key', 'postgres:pg').update({ data_state: 'copied', data_adopted: null });
        (await actingAs(owner).delete(url)).assertRedirect(`${workspace.url()}/projects`);
        expect(await Import.query().whereKey(record.id).exists()).toBe(false);
    },
);

test('an import whose machine is gone is discarded, with nothing left to let go of', async () => {
    const [workspace, machine, record] = await dokployCopyImport();
    await ImportItem.query().where('key', 'postgres:pg').update({ data_state: 'copied', data_adopted: 'docker:pg1' });
    await machine.delete();

    (await actingAs(await ownerOf(workspace)).delete(pageUrl(workspace, record))).assertRedirect(`${workspace.url()}/projects`);
    expect(await Import.query().whereKey(record.id).exists()).toBe(false);
});

test('the machine’s word on an unadopt lets go of the container and has the machine scanned again', async () => {
    const [, machine] = await dokployCopyImport();
    await ImportItem.query().where('key', 'postgres:pg').update({ data_state: 'copied', data_adopted: 'docker:pg1' });
    await artisan('imports:tidy').assertSuccessful();
    const unadopt = await DaemonJob.query().where('kind', 'unadopt').sole();

    (
        await withHeaders({ 'X-Gateway-Secret': 'test-gateway-secret' }).postJson(`/api/gateway/machines/${machine.uid}/ingest`, {
            envelopes: [{ v: 1, kind: 'job_update', payload: { job_id: unadopt.id, state: 'succeeded', log: [] } }],
        })
    ).assertOk();

    // Scanned again, so the inventory stops saying it's managed, and the next copy adopts it again.
    expect(await adoptedOf('postgres:pg')).toBeNull();
    expect(dokployCopyJobsSent().map((job) => job.type)).toEqual(['unadopt', 'discover']);
});

pestTest(
    'how a copy stopped is said plainly',
    {
        'not ServerOS’s container': [
            4,
            'Nothing changed: the database on shop-db’s port isn’t ServerOS’s shop-db, so ServerOS didn’t empty it. Check shop-db is running, then copy the data again.',
        ],
        'an earlier copy still running': [5, 'An earlier copy from Dokploy’s database is still running. Wait for it to finish, then copy the data again.'],
        'no timeout command': [6, 'Nothing changed: Dokploy’s container has no timeout command that works, and without one nothing would stop the copy at its time limit.'],
        'out of time': [124, 'The copy took longer than 60 minutes and stopped itself.\nServerOS’s shop-db may now be empty or hold only part of the data. Copy the data again.'],
        'stopped part way': [1, 'The copy stopped (exit code 1).\nServerOS’s shop-db may now be empty or hold only part of the data. Copy the data again.'],
    },
    async (code: number, note: string) => {
        const [workspace, , record] = await dokployCopyImport(true);
        await DokployData.make().start(record, await ownerOf(workspace));
        await finishCopyJob(await copyJobOf('postgres:pg'), 'succeeded', { exit_code: code }, ['something went wrong']);

        matchArray((await movesOf(record))['postgres:pg'].data, { state: 'failed', note });
    },
);

pestTest(
    'a copy is copied only on an exit code of 0',
    {
        none: [{}, 'The copy stopped without an exit code.\nServerOS’s shop-db may now be empty or hold only part of the data. Copy the data again.'],
        null: [{ exit_code: null }, 'The copy stopped without an exit code.\nServerOS’s shop-db may now be empty or hold only part of the data. Copy the data again.'],
        'a string': [{ exit_code: '0' }, 'The copy stopped without an exit code.\nServerOS’s shop-db may now be empty or hold only part of the data. Copy the data again.'],
    },
    async (result: Bag, note: string) => {
        const [workspace, , record] = await dokployCopyImport(true);
        await DokployData.make().start(record, await ownerOf(workspace));
        await finishCopyJob(await copyJobOf('postgres:pg'), 'succeeded', result, ['serveros-copy rows 3']);

        matchArray((await movesOf(record))['postgres:pg'].data, { state: 'failed', note });
    },
);

test('a failed copy’s note keeps the errors, not the rows a client quotes', async () => {
    const [workspace, , record] = await dokployCopyImport(true);
    await DokployData.make().start(record, await ownerOf(workspace));
    // Clients stopping on a row they won't take, as psql 17 and the others print it.
    await finishCopyJob(await copyJobOf('postgres:pg'), 'succeeded', { exit_code: 1 }, [
        'serveros-copy other analytics',
        'psql:<stdin>:4182: ERROR:  missing data for column "card"',
        'CONTEXT:  COPY users, line 3: "3\tjane@example.com\t4111111111111111"',
        'psql:<stdin>:4186: ERROR:  value too long for type character varying(5)',
        'CONTEXT:  COPY users, line 1, column email: "jane@example.com"',
        'psql:<stdin>:4188: ERROR:  invalid input syntax for type integer: "jane@example.com"',
        'psql:<stdin>:4190: ERROR:  duplicate key value violates unique constraint "users_email_key"',
        'DETAIL:  Key (email)=(jane@example.com) already exists.',
        "LINE 1: insert into users values (3, 'jane@example.com', 'secret');",
        '3\tjane@example.com\tsecret',
        "ERROR 1062 (23000) at line 52: Duplicate entry 'jane@example.com' for key 'users.email'",
        '2026-12-03T05:00:00.000+0000\tFailed: shop.users: error restoring from archive: E11000 duplicate key error collection: shop.users index: email_1 dup key: { email: "jane@example.com" }',
        'The copy stopped: the load ended with exit code 3.',
    ]);

    const note = (await movesOf(record))['postgres:pg'].data.note as string;
    // The last six such lines.
    expect(note).toBe(
        [
            'psql:<stdin>:4186: ERROR:  value too long for type character varying(5)',
            'psql:<stdin>:4188: ERROR:  invalid input syntax for type integer: "…"',
            'psql:<stdin>:4190: ERROR:  duplicate key value violates unique constraint "users_email_key"',
            "ERROR 1062 (23000) at line 52: Duplicate entry '…' for key '…'",
            '2026-12-03T05:00:00.000+0000\tFailed: shop.users: error restoring from archive: E11000 duplicate key error collection: shop.users index: email_1 dup key: { … }',
            'The copy stopped: the load ended with exit code 3.',
            'ServerOS’s shop-db may now be empty or hold only part of the data. Copy the data again.',
        ].join('\n'),
    );
    expect(note).not.toContain('jane@example.com');
    expect(note).not.toContain('4111');
});

pestTest(
    'a failed Postgres copy whose load rolled back says nothing changed, and MySQL’s and MongoDB’s that the copy may be partial',
    {
        Postgres: ['postgres:pg', 'Nothing changed in ServerOS’s shop-db: the load rolled back. Copy the data again.'],
        // Only Postgres's load is one transaction: a line saying otherwise doesn't count for the others.
        MySQL: ['mysql:my', 'ServerOS’s blog-db may now be empty or hold only part of the data. Copy the data again.'],
    },
    async (key: string, tail: string) => {
        const [workspace, machine, record] = await dokployCopyImport(true);
        const inventory = structuredClone(machine.inventory) as Bag;
        inventory.services[2].details = { managed: 'true' };
        await machine.forceFill({ inventory }).save();
        await DokployData.make().start(record, await ownerOf(workspace));
        await finishCopyJob(await copyJobOf(key), 'succeeded', { exit_code: 1 }, [
            'psql:<stdin>:128: ERROR:  duplicate key value violates unique constraint "pg_largeobject_metadata_oid_index"',
            'The load rolled back, so ServerOS’s copy is as it was.',
            'The copy stopped: the load ended with exit code 3.',
        ]);

        matchArray((await movesOf(record))[key].data, {
            state: 'failed',
            note: [
                'psql:<stdin>:128: ERROR:  duplicate key value violates unique constraint "pg_largeobject_metadata_oid_index"',
                'The copy stopped: the load ended with exit code 3.',
                tail,
            ].join('\n'),
        });
    },
);

pestTest(
    'a load that finds itself in another container says nothing changed',
    {
        Postgres: [
            [
                'psql:<stdin>:3: ERROR:  This database isn’t in ServerOS’s container, so nothing changed.',
                'CONTEXT:  PL/pgSQL function inline_code_block line 3 at RAISE',
                'The copy stopped: the load ended with exit code 3.',
            ],
        ],
        'MySQL and MariaDB': [['ERROR 1242 (21000) at line 1: Subquery returns more than 1 row', 'The copy stopped: the load ended with exit code 1.']],
    },
    async (output: string[]) => {
        const [workspace, , record] = await dokployCopyImport(true);
        await DokployData.make().start(record, await ownerOf(workspace));
        await finishCopyJob(await copyJobOf('postgres:pg'), 'succeeded', { exit_code: 1 }, output);

        expect((await movesOf(record))['postgres:pg'].data.note).toBe(
            'Nothing changed: the database on shop-db’s port isn’t ServerOS’s shop-db, so ServerOS didn’t empty it. Check shop-db is running, then copy the data again.',
        );
    },
);

pestTest(
    'a cancelled copy counts as copying until its script has stopped itself, then fails saying the data may be partial',
    {
        cancelled: [{ state: 'cancelled', error: { phase: 'cancelled', message: 'command cancelled' } }],
        'the daemon restarted': [{ state: 'failed', error: { phase: 'interrupted', message: 'the daemon restarted while this job was running' } }],
        // Its docker exec client was stopped at the daemon's own limit for a command, or the job's.
        'the daemon gave up at its limit': [{ state: 'failed', error: { phase: 'exec', message: 'the command was still running after 3600s' } }],
        'the job timed out': [{ state: 'timed_out', error: { phase: 'timeout', message: 'gave up after 3660s' } }],
    },
    async (ended: Bag) => {
        const [workspace, machine, record] = await dokployCopyImport(true);
        const owner = await ownerOf(workspace);
        const data = DokployData.make();
        await data.start(record, owner);
        const copy = await copyJobOf('postgres:pg');

        // The machine's word: the client in the container was stopped, the script maybe not.
        const job = await DaemonJob.query().findOrFail(copy);
        await job.forceFill({ finished_at: now(), result: null, ...ended }).save();
        await data.jobFinished(job);
        matchArray((await movesOf(record))['postgres:pg'].data, {
            state: 'copying',
            note: 'ServerOS stopped waiting on the copy, but it may still be running in Dokploy’s container. It counts as copying until it has stopped itself, within 60 minutes.',
        });

        // It isn't started again, and imports:tidy leaves it, while the script may still run.
        Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });
        travel(50).minutes();
        await machine.forceFill({ last_seen_at: now() }).save();
        await data.start((await record.fresh())!, owner);
        await artisan('imports:tidy').assertSuccessful();
        expect(dokployCopyJobsSent().filter((j) => j.service === 'docker:pg1')).toEqual([]);
        expect((await movesOf(record))['postgres:pg'].data.state).toBe('copying');

        // Past its deadline, it's over.
        travel(15).minutes();
        await machine.forceFill({ last_seen_at: now() }).save();
        await artisan('imports:tidy').assertSuccessful();
        expect((await movesOf(record))['postgres:pg'].data.state).toBe('failed');
        expect((await movesOf(record))['postgres:pg'].data.note).toMatch(/\nServerOS’s shop-db may now be empty or hold only part of the data\. Copy the data again\.$/);
        await data.start((await record.fresh())!, owner);
        expect(
            dokployCopyJobsSent()
                .filter((j) => j.type === 'service_exec')
                .map((j) => j.service),
        ).toEqual(['docker:pg1']);
    },
);

test('a copy’s time limit comes from the config, from 10 minutes to a day, and a stopped copy counts as copying for as long', async () => {
    const [workspace, machine, record] = await dokployCopyImport(true);
    const data = DokployData.make();
    const sent = () => dokployCopyJobsSent().filter((job) => job.type === 'service_exec' && job.service === 'docker:pg1');

    for (const [set, limit] of [
        [7200, 7200],
        [60, 600],
        [999999, 86400],
    ]) {
        config({ 'imports.dokploy.copy_timeout': set });
        expect(DokployData.timeout()).toBe(limit);
        expect(DokployData.command('postgres')).toContain(`end=$((now + ${limit - 120}))`);
    }

    config({ 'imports.dokploy.copy_timeout': 7200 });
    await data.start(record, await ownerOf(workspace));
    const job = await DaemonJob.query().findOrFail(await copyJobOf('postgres:pg'));
    expect(sent()).toHaveLength(1);
    matchArray(sent()[0], { timeout_secs: 7200 });
    expect(sent()[0].command).toContain('end=$((now + 7080))');
    expect(job.timeoutSecs()).toBe(7260);

    // Stopped after its first hour: the script may run for another.
    await job.forceFill({ state: 'failed', finished_at: now(), error: { phase: 'exec', message: 'the command was still running after 3600s' } }).save();
    await data.jobFinished(job);
    expect((await movesOf(record))['postgres:pg'].data.note).toContain('within 120 minutes.');

    travel(100).minutes();
    await machine.forceFill({ last_seen_at: now() }).save();
    await artisan('imports:tidy').assertSuccessful();
    expect((await movesOf(record))['postgres:pg'].data.state).toBe('copying');

    travel(25).minutes();
    await machine.forceFill({ last_seen_at: now() }).save();
    await artisan('imports:tidy').assertSuccessful();
    expect((await movesOf(record))['postgres:pg'].data.state).toBe('failed');
});

test('a copy that fails before it runs isn’t taken as still running', async () => {
    const [workspace, , record] = await dokployCopyImport(true);
    const data = DokployData.make();
    await data.start(record, await ownerOf(workspace));
    const job = await DaemonJob.query().findOrFail(await copyJobOf('postgres:pg'));
    await job.forceFill({ state: 'failed', finished_at: now(), error: { phase: 'exec', message: 'No such container: pg1' } }).save();
    await data.jobFinished(job);

    matchArray((await movesOf(record))['postgres:pg'].data, {
        state: 'failed',
        note: 'No such container: pg1\nServerOS’s shop-db may now be empty or hold only part of the data. Copy the data again.',
    });
});

test('a MySQL database whose name would break out of its quotes isn’t copied', async () => {
    const [workspace, , record] = await dokployCopyImport();
    const snapshot = structuredClone(record.snapshot) as Bag;
    for (const service of snapshot.projects[0].environments[0].services as Bag[]) {
        if (service.kind === 'mysql') {
            service.database.name = 'blog`; drop database mysql; -- ';
        }
    }
    await record.forceFill({ snapshot }).save();

    await actingAs(await ownerOf(workspace)).post(dataUrl(workspace, record));
    await finishCopyJob(await copyJobOf('mysql:my'), 'succeeded');

    matchArray((await movesOf(record))['mysql:my'].data, { state: 'failed', note: 'ServerOS can’t copy a database whose name has a backtick in it.' });
    expect(
        dokployCopyJobsSent()
            .filter((job) => job.type === 'service_exec')
            .map((job) => job.service),
    ).toEqual([]);
});

pestTest('the copy scripts are valid shell, stream the dump and keep logins out of the command', [['postgres'], ['mysql'], ['mariadb'], ['mongo']], (kind: string) => {
    const script = DokployData.command(kind);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy'));
    const file = path.join(dir, 'script.sh');
    fs.writeFileSync(file, script);
    const run = spawnSync('sh', ['-n', file], { encoding: 'utf8' });
    fs.rmSync(dir, { recursive: true, force: true });

    expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
    expect(script).toContain('serveros-copy rows');
    expect(script).toContain('exit 3');
    expect(script).toContain('timeout -k 10');
    expect(script).not.toContain('cmp ');
    expect(script).not.toContain('diff ');
    // Nothing waits on a process it started in the background: the database is the container's first process, which would reap it.
    expect(script).not.toMatch(/&\s*$/m);
    expect(script).not.toContain('kill ');
    // The dump goes into a pipe, never a file in Dokploy's container.
    expect(script).not.toContain('--archive=');
    expect(script).not.toMatch(/(pg_dump|mysqldump|mariadb-dump)[^|\n]*(>| -f |--file|--result-file)/);
});

test('MySQL’s copy keeps events', () => {
    expect(DokployData.command('mysql')).toContain('--events');
    expect(DokployData.command('mariadb')).toContain('--events');
});

/*
 * The scripts themselves, run with stand-ins for the database clients: what
 * they'd do in Dokploy's container, short of the databases.
 */

/** A path as sh sees it: Git for Windows' sh mounts drive C: at /c. */
const shPath = (p: string): string => (process.platform === 'win32' ? p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`) : p);

/**
 * Runs a copy script with stand-in clients and returns its exit code, its output, and what the
 * stand-ins saw. `tmp` is the script's TMPDIR, where its lock goes: its own, unless given, so tests
 * running at once don't share one.
 */
function runCopyScript(
    kind: string,
    env: Record<string, string>,
    stubs: Record<string, string>,
    tmp: string | null = null,
): { code: number | null; out: string; calls: string; loaded: string | null } {
    const dir = path.join(os.tmpdir(), `copy-test-${randomBytes(4).toString('hex')}`);
    fs.mkdirSync(path.join(dir, 'bin'), { recursive: true, mode: 0o700 });
    tmp ??= path.join(dir, 'tmp');
    fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });
    for (const [name, body] of Object.entries(stubs)) {
        fs.writeFileSync(path.join(dir, 'bin', name), `#!/bin/sh\necho "${name} $*" >> "$STUB/calls"\n${body}\n`, { mode: 0o755 });
    }
    fs.writeFileSync(path.join(dir, 'script.sh'), DokployData.command(kind));
    // Only what the script reads, and the PATH (all of it on Windows, which sh needs to start).
    const settings: Record<string, string | undefined> = {
        ...(process.platform === 'win32' ? process.env : { PATH: process.env.PATH ?? '' }),
        STUB: shPath(dir),
        TMPDIR: shPath(tmp),
        TARGET_HOST: '172.17.0.1',
        TARGET_PORT: '5433',
        TARGET_ID: 'aaaaaaaaaaaa',
        ...env,
    };
    // The stand-ins go first on the PATH, as sh spells it.
    const run = spawnSync('sh', ['-c', 'PATH="$STUB/bin:$PATH"; export PATH; exec sh "$STUB/script.sh"'], {
        input: '',
        encoding: 'utf8',
        env: settings as NodeJS.ProcessEnv,
    });
    const read = (file: string): string | null => (fs.existsSync(path.join(dir, file)) ? fs.readFileSync(path.join(dir, file), 'utf8') : null);
    const result = { code: run.status, out: `${run.stdout ?? ''}${run.stderr ?? ''}`, calls: read('calls') ?? '', loaded: read('loaded') };
    fs.rmSync(dir, { recursive: true, force: true });

    return result;
}

/** A dump as pg_dump 17 writes it, large objects and all, or cut off part way through a table's rows. */
function postgresDump(complete = true): string {
    const dump = [
        'SET statement_timeout = 0;',
        'CREATE TABLE public.users (id integer, bio text);',
        'COPY public.users (id, bio) FROM stdin;',
        '1\ta line\\nCOPY fake (x) FROM stdin;',
        '2\tb',
        '\\.',
        'COPY public."Odd Name" (x) FROM stdin;',
        '\\.',
        'COPY app.orders (id) FROM stdin;',
        '1',
        '2',
        '3',
        '\\.',
        "SELECT pg_catalog.lo_create('16396');",
        '',
        '--',
        '-- Data for Name: 16396..16396; Type: BLOBS; Schema: -; Owner: -',
        '--',
        '',
        'BEGIN;',
        '',
        "SELECT pg_catalog.lo_open('16396', 131072);",
        "SELECT pg_catalog.lowrite(0, '\\x61');",
        'SELECT pg_catalog.lo_close(0);',
        '',
        'COMMIT;',
        '',
        'CREATE PUBLICATION shop_pub;',
        '',
        '--',
        '-- PostgreSQL database dump complete',
        '--',
        '',
        '\\unrestrict abc123',
    ].join('\n');

    return complete ? dump : dump.slice(0, dump.indexOf('3\n\\.\nSELECT')).trimEnd();
}

/** Stand-ins for psql and pg_dump: the dump, and ServerOS's copy saying where it is and what it holds. */
function postgresStubs(seen: string, target: string, dump: string | null = null, load = 0): Record<string, string> {
    dump ??= postgresDump();

    return {
        pg_dump: `cat <<'DUMP'\n${dump}\nDUMP`,
        psql: [
            'case "$*" in',
            `  *pg_read_file*) echo '${seen}' ;;`,
            `  *"serveros-copy other"*) echo 'serveros-copy other analytics' ;;`,
            `  *"-f -"*) cat > "$STUB/loaded"; exit ${load} ;;`,
            `  *qt.sql*) printf '%s\\n' '${target}' | tr '|' '\\n' ;;`,
            '  *q.sql*) echo generated ;;',
            'esac',
        ].join('\n'),
    };
}

function postgresEnv(): Record<string, string> {
    return { SOURCE_USER: 'shop', SOURCE_PASSWORD: 'pw', SOURCE_DB: 'shop', TARGET_USER: 'shop', TARGET_PASSWORD: 'pw', TARGET_DB: 'shop' };
}

const POSTGRES_ROWS = 'public.users 2|public."Odd Name" 0|app.orders 3';

test('the Postgres copy streams the dump into ServerOS’s copy, after checking in the same session that it’s ServerOS’s container, and counts the rows from the dump', () => {
    const run = runCopyScript('postgres', postgresEnv(), postgresStubs('aaaaaaaaaaaa', POSTGRES_ROWS));

    expect(run.code, run.out).toBe(0);
    expect(run.out).toContain('serveros-copy other analytics\n');
    expect(run.out).toContain('serveros-copy rows 3\n');
    // The session that loads it checks where it is, then empties it, then loads what the dump sends.
    const loaded = run.loaded ?? '';
    expect(loaded.indexOf("is distinct from current_setting('serveros.copy_target')")).toBeLessThan(loaded.indexOf('drop schema'));
    expect(loaded.indexOf('drop schema')).toBeLessThan(loaded.indexOf('COPY public.users'));
    expect(run.calls).toContain('-v serveros_copy_target=aaaaaaaaaaaa -f -');
    // Dokploy's database is read once, by the dump: its rows aren't counted.
    expect(run.calls.split('-h 127.0.0.1').length - 1).toBe(2);
    expect(run.calls).not.toMatch(/127\.0\.0\.1[^\n]*q\.sql/);
});

test('the Postgres copy loads in one transaction, which commits only a dump that says it’s complete', () => {
    let run = runCopyScript('postgres', postgresEnv(), postgresStubs('aaaaaaaaaaaa', POSTGRES_ROWS));
    const loaded = run.loaded ?? '';

    expect(run.code, run.out).toBe(0);
    expect(run.calls).toContain('--single-transaction -q -o /dev/null -v serveros_copy_target=aaaaaaaaaaaa -f -');
    // pg_dump's own BEGIN and COMMIT around large objects' data would commit the load part way.
    expect(loaded).not.toMatch(/^(BEGIN|COMMIT);$/m);
    expect(loaded).toContain("SELECT pg_catalog.lowrite(0, '\\x61');");
    expect(loaded).not.toContain('The dump stopped');
    expect(loaded.endsWith('\\unrestrict abc123\n')).toBe(true);

    // pg_dump stopped part way through a table, or before it wrote anything: the load ends on an error, and rolls back.
    const raise = "do $$ begin raise exception 'The dump stopped before it finished, so nothing changed.'; end $$;\n";
    for (const [dump, end] of [
        [postgresDump(false), `2\n\\.\n${raise}`],
        ['', raise],
    ]) {
        const stubs = postgresStubs('aaaaaaaaaaaa', 'public.users 2', dump, 3);
        if (dump === '') {
            stubs.pg_dump = 'exit 1';
        }
        run = runCopyScript('postgres', postgresEnv(), stubs);
        expect(run.code).toBe(1);
        expect((run.loaded ?? '').endsWith(end)).toBe(true);
        expect(run.out).toContain('The load rolled back, so ServerOS’s copy is as it was.\nThe copy stopped: the load ended with exit code 3.');
    }
});

test('the Postgres copy empties what lives outside a schema too: large objects, publications and subscriptions', () => {
    const run = runCopyScript('postgres', postgresEnv(), postgresStubs('aaaaaaaaaaaa', POSTGRES_ROWS));
    const loaded = run.loaded ?? '';

    expect(run.code, run.out).toBe(0);
    for (const emptied of [
        "execute format('drop schema %I cascade', s);",
        "execute format('drop subscription %I', s);",
        "execute format('drop publication %I', s);",
        'perform lo_unlink(oid) from pg_largeobject_metadata;',
    ]) {
        expect(loaded.indexOf(emptied)).toBeGreaterThanOrEqual(0);
        expect(loaded.indexOf(emptied)).toBeLessThan(loaded.indexOf('COPY public.users'));
    }
});

test('the Postgres copy changes nothing when ServerOS’s port leads to another container', () => {
    const run = runCopyScript('postgres', postgresEnv(), postgresStubs('dddddddddddd', 'public.users 2'));

    expect(run.code).toBe(4);
    expect(run.out).toContain('The database on port 5433 isn’t in ServerOS’s container, so nothing changed.');
    expect(run.loaded).toBeNull();
    expect(run.calls).not.toContain('pg_dump');
});

test('the Postgres copy fails, saying which, when ServerOS’s copy doesn’t hold the dump’s rows', () => {
    const run = runCopyScript('postgres', postgresEnv(), postgresStubs('aaaaaaaaaaaa', 'public.users 1|public."Odd Name" 0|app.orders 3'));

    expect(run.code).toBe(3);
    expect(run.out).toContain('The row counts differ. In Dokploy’s dump:\npublic.users 2\nIn ServerOS:\npublic.users 1\n');
});

test('a copy refuses while an earlier one from the same container still runs, and takes over a lock older than any copy', () => {
    // The container's temp folder, this test's own.
    const tmp = path.join(os.tmpdir(), `copy-lock-${randomBytes(4).toString('hex')}`);
    const lock = path.join(tmp, 'serveros-import-copy.lock');
    fs.mkdirSync(lock, { recursive: true, mode: 0o700 });
    // It holds the lock until its deadline, which it noted.
    fs.writeFileSync(path.join(lock, 'until'), String(Math.floor(Date.now() / 1000) + 3000));
    try {
        let run = runCopyScript('postgres', postgresEnv(), postgresStubs('aaaaaaaaaaaa', POSTGRES_ROWS), tmp);
        expect(run.code).toBe(5);
        expect(run.calls).toBe('');
        expect(fs.existsSync(lock)).toBe(true);

        fs.writeFileSync(path.join(lock, 'until'), String(Math.floor(Date.now() / 1000) - 61));
        run = runCopyScript('postgres', postgresEnv(), postgresStubs('aaaaaaaaaaaa', POSTGRES_ROWS), tmp);
        expect(run.code, run.out).toBe(0);
        expect(fs.existsSync(lock)).toBe(false);
        expect(fs.readdirSync(tmp)).toEqual([]);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
});

pestTest(
    'a copy doesn’t start in a container without a timeout command that works',
    {
        none: ['exit 127'],
        // BusyBox before 1.30 takes -t SECS, and no -k.
        'an old BusyBox': ['case "$1" in -k) echo "timeout: unrecognized option: k" >&2; exit 1 ;; esac; exec "$@"'],
    },
    (timeout: string) => {
        const tmp = path.join(os.tmpdir(), `copy-lock-${randomBytes(4).toString('hex')}`);
        try {
            const run = runCopyScript('postgres', postgresEnv(), { ...postgresStubs('aaaaaaaaaaaa', 'public.users 2'), timeout }, tmp);

            expect(run.code).toBe(6);
            expect(run.out).toContain('This container has no timeout command that works, so the copy didn’t start.');
            expect(run.calls).not.toContain('psql');
            expect(run.calls).not.toContain('pg_dump');
            expect(fs.readdirSync(tmp)).toEqual([]);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    },
);

test('a copy stops itself at its deadline', () => {
    // The clock jumps past the deadline after the script starts.
    const stubs = { ...postgresStubs('aaaaaaaaaaaa', 'public.users 2'), date: 'if [ -f "$STUB/started" ]; then echo 99999; else touch "$STUB/started"; echo 1000; fi' };
    const run = runCopyScript('postgres', postgresEnv(), stubs);

    expect(run.code).toBe(124);
    expect(run.out).toContain('The copy ran out of time and stopped.');
    expect(run.calls).not.toContain('psql');
});

/** Stand-ins for the MySQL clients, with the dump given. */
function mysqlStubs(dump: string, target: string, seen = 'aaaaaaaaaaaa', client = 'mysql', dumper = 'mysqldump', defaults = 'latin1 latin1_swedish_ci'): Record<string, string> {
    return {
        [dumper]: `cat <<'DUMP'\n${dump}\nDUMP`,
        [client]: [
            'case "$*" in',
            `  *"select @@hostname"*) echo ${seen}; exit ;;`,
            '  *"serveros-copy other"*) exit ;;',
            `  *default_character_set_name*) printf '%s\\n' '${defaults}'; exit ;;`,
            'esac',
            'in=$(cat)',
            'case "$in" in',
            `  "select concat('select concat"*) echo generated ;;`,
            `  generated) printf '%s\\n' '${target}' | tr '|' '\\n' ;;`,
            `  *) printf '%s\\n' "$in" > "$STUB/loaded" ;;`,
            'esac',
        ].join('\n'),
    };
}

const MYSQL_ENV = { SOURCE_PASSWORD: 'pw', SOURCE_DB: 'blog', TARGET_PASSWORD: 'pw', TARGET_DB: 'blog' };

pestTest(
    'the MySQL copy counts each table’s rows from the dump, one INSERT a table or one row a line',
    {
        mysqldump: ["INSERT INTO `posts` VALUES (1,'a''b),(c'),(2,'x\\\\y\\'('),(3,NULL);"],
        'MariaDB 11': ["INSERT INTO `posts` VALUES\n(1,'a''b),(c'),\n(2,'x\\\\y\\'('),\n(3,NULL);"],
    },
    (inserts: string) => {
        const dump =
            'CREATE TABLE `posts` (\n  `id` int\n);\n' +
            inserts +
            '\nCREATE TABLE `odd``name` (\n  `x` int\n);\nINSERT INTO `odd``name` VALUES (1),(2);\nCREATE TABLE `empty_one` (\n  `x` int\n);';
        const run = runCopyScript('mysql', MYSQL_ENV, mysqlStubs(dump, 'posts 3|odd`name 2|empty_one 0'));

        expect(run.code, run.out).toBe(0);
        expect(run.out).toContain('serveros-copy rows 3\n');
        // The load checks where it is before it drops anything, with a select: MariaDB's `do` drops the error.
        expect(
            (run.loaded ?? '').startsWith(
                "select (select 1 from (select 1 union all select 2) serveros_check where @@hostname <> 'aaaaaaaaaaaa') into @serveros_check;\ndrop database if exists `blog`;",
            ),
        ).toBe(true);
        // Made again with Dokploy's database's defaults, which the dump doesn't carry.
        expect(run.loaded ?? '').toContain('\ncreate database `blog` character set latin1 collate latin1_swedish_ci;\nuse `blog`;\n');
    },
);

pestTest(
    'the MySQL and MariaDB copies change nothing when ServerOS’s port leads to another container',
    {
        MySQL: ['mysql', 'mysql', 'mysqldump'],
        MariaDB: ['mariadb', 'mariadb', 'mariadb-dump'],
    },
    (kind: string, client: string, dumper: string) => {
        const run = runCopyScript(kind, MYSQL_ENV, mysqlStubs('CREATE TABLE `posts` (\n  `id` int\n);', 'posts 0', 'dddddddddddd', client, dumper));

        expect(run.code).toBe(4);
        expect(run.out).toContain('The database on port 5433 isn’t in ServerOS’s container, so nothing changed.');
        expect(run.loaded).toBeNull();
        expect(run.calls).not.toContain(dumper);
    },
);

pestTest(
    'the MySQL and MariaDB copies stop before emptying anything when they can’t tell the database’s character set',
    {
        'MySQL, nothing': ['mysql', 'mysql', 'mysqldump', ''],
        'MariaDB, NULL': ['mariadb', 'mariadb', 'mariadb-dump', 'NULL'],
        'not a name': ['mysql', 'mysql', 'mysqldump', 'utf8mb4 utf8mb4_bin; drop database mysql'],
    },
    (kind: string, client: string, dumper: string, defaults: string) => {
        const run = runCopyScript(kind, MYSQL_ENV, mysqlStubs('CREATE TABLE `posts` (\n  `id` int\n);', 'posts 0', 'aaaaaaaaaaaa', client, dumper, defaults));

        expect(run.code).toBe(1);
        expect(run.out).toContain('ServerOS couldn’t tell the character set of Dokploy’s database, so the copy stopped.');
        expect(run.loaded).toBeNull();
        expect(run.calls).not.toContain(dumper);
    },
);

const MONGO_ENV = { SOURCE_URI: 'mongodb://m:p@127.0.0.1:27017/', TARGET_URI: 'mongodb://m:p@172.17.0.1:5433/' };

pestTest('the MongoDB copy changes nothing when ServerOS’s port leads to another container', [['first'], ['emptying']], (when: string) => {
    // Another container answers on the port at first, or only by the time the copy empties it.
    const stubs = {
        mongosh: ['case "$*" in', `  *guard.js*) echo "guard EMPTY=$EMPTY" >> "$STUB/calls"; if [ "${when}" = first ] || [ "$EMPTY" = 1 ]; then exit 4; fi ;;`, 'esac'].join('\n'),
        mongodump: 'echo archive',
        mongorestore: 'cat > "$STUB/loaded"',
    };
    const run = runCopyScript('mongo', MONGO_ENV, stubs);

    expect(run.code).toBe(4);
    expect(run.out).toContain('The database on port 5433 isn’t in ServerOS’s container, so nothing changed.');
    expect(run.loaded).toBeNull();
    expect(run.calls).not.toContain('mongodump');
    expect(run.calls).not.toContain('mongorestore');
});

pestTest(
    'the MongoDB copy counts each collection’s documents from what mongorestore restored, failures included',
    {
        'all restored': ['1234 documents, 0 failures', 0],
        'some failed': ['1230 documents, 4 failures', 0],
        'some missing': ['1230 documents, 0 failures', 3],
    },
    (restored: string, code: number) => {
        const stubs = {
            mongosh: [
                'case "$*" in',
                '  *guard.js*) echo "guard EMPTY=$EMPTY" >> "$STUB/calls" ;;',
                "  *count.js*) printf 'shop.orders 1234\\nshop.bigorders 0\\n' ;;",
                'esac',
            ].join('\n'),
            mongodump: 'echo archive',
            mongorestore:
                'cat > "$STUB/loaded"\n' +
                "printf '%s\\n' '2026-12-02T19:03:45.700+0000\tfinished restoring `shop.orders` (" +
                restored +
                ")' '2026-12-02T19:03:45.700+0000\tfinished restoring `shop.bigorders` (0 documents, 0 failures)' '2026-12-02T19:03:45.732+0000\t1234 document(s) restored successfully.' >&2",
        };
        const run = runCopyScript('mongo', MONGO_ENV, stubs);

        expect(run.code, run.out).toBe(code);
        expect(run.calls).toContain('guard EMPTY=0\n');
        expect(run.calls).toContain('guard EMPTY=1\n');
        expect((run.loaded ?? '').trim()).toBe('archive');
    },
);
