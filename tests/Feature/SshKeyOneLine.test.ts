/** tests/Feature/SshKeyOneLineTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { Plan } from '@/server/enums/Plan';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import { MachineSshAccess } from '@/server/models/MachineSshAccess';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Notification } from '@/server/notifications';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { SshAccess } from '@/server/support/Machines/SshAccess';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const ONE_LINE_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAID3ubrWIidC40h+ZxYSYIaudOGNpgpQmmMymSHis6Jzp';

async function sshKeyOneLineSetup(): Promise<[Workspace, Machine, User]> {
    config({
        'serveros.coming_soon': false,
        'daemon.commands_enabled': true,
        'daemon.gateway_internal_url': 'http://127.0.0.1:8090',
        'daemon.gateway_secret': 'test-gateway-secret',
    });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202), '*': Http.response(null, 404) } as never);
    Notification.fake();
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '10.0.0.5' });
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now(), daemon_version: '0.1.1-pre.51', facts: [], inventory: { services: [] } }).save();

    return [workspace, machine, (await workspace.related<User>('owner'))!];
}

async function sshKeyOneLineAccess(workspace: Workspace, machine: Machine, owner: User, publicKey: string, login = 'serveros'): Promise<MachineSshAccess> {
    const parsed = SshAccess.parseKey(ONE_LINE_KEY)!;
    const access = new MachineSshAccess();
    await access.forceFill({
        workspace_id: workspace.id, machine_id: machine.id, user_id: workspace.owner_id,
        email: owner.email, name: owner.name, external: false, login,
        public_key: publicKey, key_type: parsed.type, fingerprint: parsed.fingerprint, key_comment: null,
        state: MachineSshAccess.ACTIVE,
    }).save();

    return access;
}

test('a key is sent as it is when it is one line, and as its type and body when it isn’t', () => {
    expect(SshAccess.oneLine(ONE_LINE_KEY + ' sam@laptop')).toBe(ONE_LINE_KEY + ' sam@laptop');
    expect(SshAccess.oneLine(ONE_LINE_KEY + ' sam\ncommand="id" ssh-ed25519 AAAA other')).toBe(ONE_LINE_KEY);
    expect(SshAccess.oneLine(ONE_LINE_KEY + '\tsam\r\nssh-rsa AAAA')).toBe(ONE_LINE_KEY);
    expect(() => SshAccess.oneLine('\nssh-ed25519 AAAA')).toThrow(RuntimeException);
});

test('removing access whose stored key has a second line sends the machine one line', async () => {
    const [workspace, machine, owner] = await sshKeyOneLineSetup();
    const access = await sshKeyOneLineAccess(workspace, machine, owner, ONE_LINE_KEY + ' a\nssh-ed25519 AAAAsecond planted');

    (await actingAs(owner).delete(workspace.url() + `/machines/${machine.id}/access/${access.id}`)).assertRedirect();

    expect((((await DaemonJob.query().where('kind', 'ssh_key').sole()) as DaemonJob).command as Row).job)
        .toMatchObject({ user: 'serveros', action: 'remove', public_key: ONE_LINE_KEY });
});

// Not in the Pest file: the login check and the comment taken from an email, which upstream changed in the same commit.
test('a key isn’t sent for a login ServerOS doesn’t manage, and an email as a key’s comment has no spaces', async () => {
    const [workspace, machine, owner] = await sshKeyOneLineSetup();
    const access = await sshKeyOneLineAccess(workspace, machine, owner, ONE_LINE_KEY, 'root');

    await expect(SshAccess.make().remove(access, owner)).rejects.toThrow('ServerOS doesn’t manage keys for that login.');
    expect(await DaemonJob.query().where('kind', 'ssh_key').exists()).toBe(false);

    await access.delete();
    await owner.forceFill({ email: 'sam laptop@example.com' }).save();
    (await actingAs(owner).post(workspace.url() + `/machines/${machine.id}/access/request`, { key: ONE_LINE_KEY, login: 'serveros' })).assertRedirect();

    expect(((await MachineSshAccess.query().sole()) as MachineSshAccess).public_key).toBe(ONE_LINE_KEY + ' samlaptop@example.com');
});
