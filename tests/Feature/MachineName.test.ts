/** tests/Feature/MachineNameTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Scopes } from '@/server/mcp/Scopes';
import { BackupDestination } from '@/server/models/BackupDestination';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { MachineName } from '@/server/support/Machines/MachineName';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config, mcpCall, mcpKey, pestTest } from '@tests/harness';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const ownerOf = async (workspace: Workspace) => (await workspace.related<User>('owner'))!;

async function machineNameSetup(): Promise<[Workspace, Machine, string]> {
    config({
        'serveros.coming_soon': false,
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202), '*': Http.response(null, 404) } as never);
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '10.0.0.5' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: '0.1.1-pre.51', facts: { docker_version: '27.1' }, inventory: { services: [
        { key: 'docker:shop1234', name: 'serveros-shop-cccccccccccc', kind: 'app', ports: [3000], details: { managed: 'true' } },
    ] } }).save();
    const member = await UserFactory.new().create();
    await workspace.members().attach(member.id, { role: 'member' });

    return [workspace, machine, await mcpKey(workspace, member, [Scopes.READ, Scopes.WRITE])];
}

pestTest('a name with a line break or a control character is refused through a connection', [
    ['web-1\n!echo marker\n-mkdir x'],
    ['web-1\r!id'],
    ['web\t1'],
    ['web\x001'],
    ['web 1'],
    ['web‮1'],
] as [string][], async (name: string) => {
    const [workspace, machine, key] = await machineNameSetup();

    const renamed = await mcpCall(workspace, key, 'update_machine', { machine: 'web-1', name });

    expect(renamed.error).toBe(true);
    expect(renamed.text).toContain('one line of text');
    expect((await machine.refresh()).name).toBe('web-1');
});

test('the dashboard refuses one too, and takes an ordinary name', async () => {
    const [workspace, machine] = await machineNameSetup();
    const url = workspace.url() + `/machines/${machine.id}`;

    (await actingAs(await ownerOf(workspace)).from(url).patch(url, { name: 'web-1\n!echo marker', environment: 'production' }))
        .assertSessionHasErrors('name');
    expect((await machine.refresh()).name).toBe('web-1');

    (await actingAs(await ownerOf(workspace)).from(url).patch(url, { name: 'Wéb 1 (EU) #2', environment: 'production' }))
        .assertSessionHasNoErrors();
    expect((await machine.refresh()).name).toBe('Wéb 1 (EU) #2');
});

test('a name is saved as one line wherever it comes from', async () => {
    const [, machine] = await machineNameSetup();

    await machine.forceFill({ name: 'db-1\n!echo marker\r\n-mkdir x\t' }).save();

    expect((await machine.refresh()).name).toBe('db-1 !echo marker -mkdir x');
    expect(MachineName.clean('a\x00b c')).toBe('a b c');
});

test('a backup of a machine whose stored name has line breaks sends a one-line prefix', async () => {
    const [workspace, machine, key] = await machineNameSetup();
    const vault = await MachineFactory.new().for(workspace).create({ name: 'vault', ip_address: '203.0.113.9' });
    await vault.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), inventory: { services: [] } }).save();
    const destination = new BackupDestination({ name: 'Vault', type: 'machine', machine_id: vault.id });
    await destination.forceFill({ workspace_id: workspace.id, status: 'ready', public_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAID3ubrWIidC40h+ZxYSYIaudOGNpgpQmmMymSHis6Jzp serveros-backups', private_key: 'test-private-key', host_key: 'ssh-ed25519 AAAAhost' }).save();
    await machine.forceFill({ backup_destination_id: destination.id }).save();
    // As a row saved before names were checked.
    await db().updateTable('machines').set({ name: 'web-1\n!echo marker\n-mkdir x' }).where('id', '=', machine.id).execute();

    const run = await mcpCall(workspace, key, 'run_backup', { machine: String(machine.id) });
    expect(run.error, run.text).toBe(false);

    const prefix = (((await DaemonJob.query().where('kind', 'backup_to').sole()) as DaemonJob).command as Row).job.prefix as string;
    expect(prefix).toBe(workspace.slug + '/web-1 !echo marker -mkdir x');
    expect(/[\x00-\x1f\x7f]/.test(prefix)).toBe(false);
});
