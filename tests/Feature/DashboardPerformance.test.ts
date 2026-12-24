/** tests/Feature/DashboardPerformanceTest.php */
import { expect, test } from 'vitest';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { baseDb } from '@/server/db';
import { addDashboardPerformanceIndexes } from '@/server/db/migrations/2027_01_13_000000_add_dashboard_performance_indexes';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { CustomDomains } from '@/server/support/Domains/CustomDomains';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs } from '@tests/harness';
import { withQueryLog } from '@tests/Support/logs/queryLog';
import { sql } from 'kysely';

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function queriesFor(workspace: Workspace, path: string): Promise<string[]> {
    const owner = await ownerOf(workspace);

    const { queries } = await withQueryLog(async () => (await actingAs(owner).get(workspace.url(path))).assertOk());

    // The log also has the queries inside another one (an exists, a union): those aren't sent by themselves.
    return queries.filter((query) => !queries.some((other) => other !== query && other.includes(query)));
}

async function seedDashboardFleet(workspace: Workspace, count: number, withScans = true): Promise<void> {
    for (let i = 1; i <= count; i++) {
        const machine = await MachineFactory.new().for(workspace).create({ name: `node-${i}`, cpu_percent: 25, services_count: 2 });
        await machine
            .forceFill({
                uid: Str.uuid(),
                last_seen_at: now(),
                inventory: {
                    scanned_at: Math.floor(now().getTime() / 1000),
                    complete: true,
                    services: [
                        { key: `docker:app-${i}`, name: `serveros-app${i}-abcdef012345`, kind: 'app', manager: 'docker', status: 'running', ports: [], details: { managed: 'true' } },
                    ],
                    listeners: [],
                },
            })
            .save();

        await DaemonJob.query().create({
            id: Str.uuid(),
            machine_id: machine.id,
            user_id: workspace.owner_id,
            kind: 'deploy',
            service: `app${i}`,
            state: 'succeeded',
            command: { job: { repo: `https://github.com/acme/app${i}.git`, commit: 'abcdef0123456789' } },
        });

        if (withScans) {
            await DaemonJob.query().create({
                id: Str.uuid(),
                machine_id: machine.id,
                kind: 'package_updates',
                state: 'succeeded',
                finished_at: now().subHours(2),
                updated_at: now().subHours(2),
            });
        }

        await machine.backups().create({ service: `docker:app-${i}`, service_name: `app-${i}`, state: 'succeeded', trigger: 'scheduled' });

        await workspace.monitors().create({
            machine_id: machine.id,
            name: `site-${i}`,
            type: 'http',
            url: `https://node-${i}.example.com/`,
            status: 'up',
            interval_seconds: 60,
            timeout_seconds: 10,
        });
    }
}

async function expectConstantQueries(path: string, withScans = true): Promise<void> {
    await CustomDomains.map();
    const small = await WorkspaceFactory.new().create();
    await seedDashboardFleet(small, 1, withScans);

    const large = await WorkspaceFactory.new().create();
    await seedDashboardFleet(large, 6, withScans);

    // The first request of a process also reads what is then kept.
    await queriesFor(small, path);
    const smallQueries = await queriesFor(small, path);
    await queriesFor(large, path);
    const largeQueries = await queriesFor(large, path);

    expect(largeQueries.length, largeQueries.join('\n')).toBe(smallQueries.length);
}

test('machines index runs a constant number of queries regardless of machine count', () => expectConstantQueries('machines'));

test('workspace home runs a constant number of queries regardless of machine count', () => expectConstantQueries('/'));

test('services index runs a constant number of queries regardless of machine count', () => expectConstantQueries('services'));

test('machines index runs a constant number of queries even when machines have no package scans', () => expectConstantQueries('machines', false));

test('a page reads the person’s role and its machines once', async () => {
    const workspace = await WorkspaceFactory.new().create();
    await seedDashboardFleet(workspace, 2);

    const queries = await queriesFor(workspace, '/');

    expect(queries.filter((query) => /^select "role", "custom_role_id" from "user_workspace"/.test(query))).toHaveLength(1);
    expect(queries.filter((query) => /from "monitors"/.test(query) && !query.includes('has_monitor'))).toHaveLength(1);
    expect(queries.filter((query) => /count\(\*\).*from "machines"/.test(query))).toEqual([]);
});

test('workspace role lookups see changes made through another instance', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const member = await UserFactory.new().create();

    expect(await workspace.roleOf(member)).toBeNull();
    expect(await workspace.hasMember(member)).toBe(false);

    const other = await Workspace.query().findOrFail(workspace.id);
    await other.members().attach(member, { role: 'viewer' });

    expect(await workspace.roleOf(member)).toBe(WorkspaceRole.Viewer);
    expect(await workspace.hasMember(member)).toBe(true);

    await other.members().updateExistingPivot(member.id, { role: 'admin' });

    expect(await workspace.roleOf(member)).toBe(WorkspaceRole.Admin);
});

test('the dashboard’s lookups have indexes, and an install that has them already keeps them', async () => {
    const names = ['daemon_jobs_machine_id_kind_created_at_index', 'machine_vulnerabilities_machine_id_resolved_at_index', 'machine_package_updates_machine_id_security_index'];
    const found = async () => (await sql<{ name: string }>`select name from sqlite_master where type = 'index' and name in (${sql.join(names)})`.execute(baseDb())).rows.length;

    expect(await found()).toBe(3);
    await addDashboardPerformanceIndexes.up(baseDb());
    await addDashboardPerformanceIndexes.down!(baseDb());
    expect(await found()).toBe(0);
    await addDashboardPerformanceIndexes.up(baseDb());
    expect(await found()).toBe(3);
});
