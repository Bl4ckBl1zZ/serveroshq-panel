/** tests/Feature/LogStoreCoreTest.php */
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { WorkspaceLogStore } from '@/server/models/WorkspaceLogStore';
import { LogQuota } from '@/server/support/Logs/LogQuota';
import { LogStore } from '@/server/support/Logs/LogStore';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { ownLogStore, pestTest } from '@tests/harness';

test('a workspace with its own store reads and writes there, others use ours', async () => {
    const ours = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const theirs = await WorkspaceFactory.new().onPlan(Plan.Business).create();
    const machine = await MachineFactory.new().for(theirs).create();
    await ownLogStore(theirs);

    expect(await LogStore.connection(ours)).toBe(LogStore.ours());
    expect(await LogStore.isExternal(theirs)).toBe(true);
    expect(await LogStore.connectionForMachine(machine.id)).toBe(`logs_ws_${theirs.id}`);

    await (await LogStore.entries(theirs)).insert({ machine_id: machine.id, service_key: 'docker:a', service: 'a', logged_at: 1, level: 'info', stream: 'stdout', message: 'hi' });
    expect(await (await LogStore.entries(theirs)).count()).toBe(1);
    expect(await (await LogStore.entries(ours)).count()).toBe(0);
});

test('a workspace off Scale writes to ours again, daily limit and all, until it’s back', async () => {
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    await ownLogStore(workspace);

    expect(await LogStore.connection(workspace)).toBe(LogStore.ours());
    expect(await LogStore.isExternal(workspace)).toBe(false);
    expect((await LogQuota.today(workspace)).exempt).toBe(false);

    await workspace.forceFill({ plan: Plan.Business }).save();
    await LogStore.flush();
    expect(await LogStore.isExternal((await workspace.fresh())!)).toBe(true);
});

pestTest(
    'a failed connection is explained in plain words',
    [
        ['SQLSTATE[08006] [7] connection to server at "db.example.com", port 5432 failed: timeout expired', 'Timed out reaching db.example.com:5432'],
        ['SQLSTATE[08006] [7] connection to server failed: Connection refused', 'refused the connection'],
        ['SQLSTATE[08006] [7] FATAL: password authentication failed for user "serveros"', 'The user or password isn’t right.'],
        ['SQLSTATE[08006] [7] FATAL: database "logs" does not exist', 'There’s no database called logs'],
        ['SQLSTATE[08006] [7] server does not support SSL, but SSL was required', 'doesn’t accept encrypted (SSL) connections'],
        ['SQLSTATE[08006] [7] FATAL: no pg_hba.conf entry for host "1.2.3.4"', 'pg_hba.conf'],
        ['something nobody planned for, with the password hunter2-fake', 'Couldn’t connect to db.example.com:5432. Check the host, port, user and password.'],
    ],
    (driver: string, expected: string) => {
        const store = new WorkspaceLogStore().fill({ host: 'db.example.com', port: 5432, database: 'logs', username: 'serveros' });

        expect(LogStore.explain(new Error(driver), store)).toContain(expected);
    },
);
