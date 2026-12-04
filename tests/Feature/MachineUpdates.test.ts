/** tests/Feature/MachineUpdatesTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, config } from '@tests/harness';
import { packageLine } from '@/server/http/controllers/MachineUpdatesController';
import { Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { DaemonJob } from '@/server/models/DaemonJob';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

async function updatesMachine(): Promise<[Workspace, Machine, string, User]> {
    config({ 'daemon.commands_enabled': true, 'daemon.gateway_internal_url': 'http://127.0.0.1:8090', 'daemon.gateway_secret': 'test-gateway-secret' });
    Http.fake({ '127.0.0.1:8090/*': Http.response({ queued: true }, 202) });

    const workspace = await WorkspaceFactory.new().create();
    const machine = await MachineFactory.new().for(workspace).create();
    await machine.forceFill({ uid: crypto.randomUUID(), last_seen_at: now() }).save();

    return [workspace, machine, `${workspace.url()}/machines/${machine.id}`, (await workspace.owner())!];
}

const commandJob = (r: { url(): string; data(): Record<string, unknown> }) => (r.data().command as { job: Record<string, unknown> } | undefined)?.job ?? {};

test('checking, installing and following updates', async () => {
    const [, , url, owner] = await updatesMachine();

    const check = (await actingAs(owner).postJson(`${url}/updates/check`)).assertAccepted().json('jobId') as string;
    Http.assertSent((r) => r.url().endsWith('/commands') && JSON.stringify(commandJob(r)) === JSON.stringify({ type: 'package_updates', apply: false, security_only: false }));

    await DaemonJob.query()
        .whereKey(check)
        .update({
            state: 'succeeded',
            result: JSON.stringify({
                manager: 'apt',
                upgradable: [
                    'openssl/noble-updates,noble-security 3.0.13-0ubuntu3.5 amd64 [upgradable from: 3.0.13-0ubuntu3.4]',
                    'curl/noble-updates 8.5.0-2ubuntu10.6 amd64 [upgradable from: 8.5.0-2ubuntu10.5]',
                ],
                security: ['openssl/noble-updates,noble-security 3.0.13-0ubuntu3.5 amd64 [upgradable from: 3.0.13-0ubuntu3.4]'],
                reboot_required: true,
                applied: false,
            }),
        });

    (await actingAs(owner).getJson(`${url}/updates/${check}`)).assertOk().assertJson({
        state: 'succeeded',
        report: {
            manager: 'apt',
            rebootRequired: true,
            packages: [
                { name: 'openssl', from: '3.0.13-0ubuntu3.4', to: '3.0.13-0ubuntu3.5', security: true },
                { name: 'curl', security: false },
            ],
        },
    });

    (await actingAs(owner).postJson(`${url}/updates`, { security_only: true })).assertAccepted();
    Http.assertSent((r) => r.url().endsWith('/commands') && (commandJob(r).apply ?? false) === true && commandJob(r).security_only === true);
    expect(await Activity.query().where('action', 'machine.update').exists()).toBe(true);

    (await actingAs(owner).postJson(`${url}/updates`, { security_only: false })).assertStatus(409);
});

test('restarting holds alerts, and viewers can do neither', async () => {
    const [workspace, machine, url, owner] = await updatesMachine();

    const viewer = await UserFactory.new().create();
    await workspace.members().attach(viewer, { role: 'viewer' });
    (await actingAs(viewer).postJson(`${url}/updates/check`)).assertForbidden();
    (await actingAs(viewer).postJson(`${url}/reboot`)).assertForbidden();

    (await actingAs(owner).postJson(`${url}/reboot`)).assertAccepted();
    Http.assertSent((r) => r.url().endsWith('/commands') && commandJob(r).type === 'reboot');
    expect((await machine.fresh())!.inMaintenance()).toBe(true);
});

test('dnf lines read as packages too', () => {
    expect(packageLine('openssl.x86_64  1:3.0.7-28.el9  baseos', [])).toEqual({ name: 'openssl', from: null, to: '1:3.0.7-28.el9', security: false });
});

test('picking which updates to install needs a daemon that can', async () => {
    const [, machine, url, owner] = await updatesMachine();
    const pick = { security_only: false, packages: ['openssl', 'libc6:amd64'] };

    await machine.forceFill({ daemon_version: 'v0.1.0-pre.1' }).save();
    (await actingAs(owner).postJson(`${url}/updates`, pick)).assertStatus(409);

    await machine.forceFill({ daemon_version: 'v0.1.1-pre.1' }).save();
    (await actingAs(owner).postJson(`${url}/updates`, { security_only: false, packages: ['--reinstall'] })).assertUnprocessable();
    (await actingAs(owner).postJson(`${url}/updates`, pick)).assertAccepted();
    Http.assertSent((r) => r.url().endsWith('/commands') && JSON.stringify(commandJob(r)) === JSON.stringify({ type: 'package_install', packages: ['openssl', 'libc6:amd64'] }));
});

test('a package name ending in a dash is refused, since apt would remove it', async () => {
    const [, machine, url, owner] = await updatesMachine();
    await machine.forceFill({ daemon_version: 'v0.1.1-pre.1' }).save();

    (await actingAs(owner).postJson(`${url}/updates`, { security_only: false, packages: ['openssl', 'openssh-server-'] })).assertJsonValidationErrors({
        'packages.1': 'A package name can’t end with a dash.',
    });
    Http.assertNotSent((r) => r.url().endsWith('/commands'));

    (await actingAs(owner).postJson(`${url}/updates`, { security_only: false, packages: ['g++', 'linux-image-6.8.0-45-generic', 'a'] })).assertAccepted();
});
