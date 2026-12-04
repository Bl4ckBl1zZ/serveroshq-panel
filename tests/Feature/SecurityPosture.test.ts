/** tests/Feature/SecurityPostureTest.php */
import crypto from 'node:crypto';
import { expect, test } from 'vitest';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceHealth } from '@/server/support/Health/WorkspaceHealth';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { Posture, type PostureCheck, type PostureReport } from '@/server/support/Security/Posture';
import { SecurityFacts } from '@/server/support/Security/SecurityFacts';

type Bag = Record<string, unknown>;

async function postureMachine(
    workspace: Workspace,
    name: string,
    security: Bag,
    listeners: Bag[] = [],
    firewall: Bag = { backend: 'ufw', installed: true, active: true, ports: [] },
    attributes: Bag = {},
): Promise<Machine> {
    const machine = await MachineFactory.new().for(workspace).create({ name });
    await machine
        .forceFill({
            uid: crypto.randomUUID(),
            last_seen_at: now(),
            facts: { os: 'ubuntu', os_version: '24.04', security },
            inventory: { scanned_at: now().getTimestamp(), complete: true, listeners, services: [], firewall },
            updates_checked_at: now(),
            security_updates_count: 0,
            reboot_required: false,
            ...attributes,
        })
        .save();

    return machine;
}

function hardened(): Bag {
    return {
        ssh: { password_authentication: false, permit_root_login: 'prohibit-password', ports: [22] },
        logins: { window_secs: 3600, failed: 2, sources: 1, root: 0, accepted_password: 0 },
        auto_updates: true,
    };
}

function postureChecks(report: PostureReport): Record<string, PostureCheck> {
    return Object.fromEntries(report.checks.map((c) => [c.key, c]));
}

const uniqueStatuses = (report: PostureReport) => [...new Set(report.checks.map((c) => c.status))];

test('a hardened machine scores 100 and every check passes', async () => {
    const machine = await postureMachine(await WorkspaceFactory.new().create(), 'web-1', hardened(), [
        { proto: 'tcp', address: '0.0.0.0', port: 22, exe: '/usr/sbin/sshd', pid: 1 },
        { proto: 'tcp', address: '127.0.0.1', port: 5432, exe: '/usr/lib/postgresql/16/bin/postgres', pid: 2 },
    ]);

    const report = await Posture.report(machine);

    expect(report.state).toBe('scored');
    expect(report.score).toBe(100);
    expect(report.grade).toBe('A');
    expect(uniqueStatuses(report)).toEqual(['pass']);
});

test('a machine failing every check scores 0, worst first, with the details to show', async () => {
    const machine = await postureMachine(
        await WorkspaceFactory.new().create(),
        'db-1',
        {
            ssh: { password_authentication: true, permit_root_login: 'yes' },
            logins: { window_secs: 3600, failed: 140, sources: 9, root: 60, accepted_password: 0 },
            auto_updates: false,
        },
        [
            { proto: 'tcp', address: '0.0.0.0', port: 5432, exe: '/usr/lib/postgresql/16/bin/postgres', pid: 2 },
            { proto: 'tcp', address: '0.0.0.0', port: 23, exe: '/usr/sbin/in.telnetd', pid: 3 },
        ],
        {
            backend: 'ufw',
            installed: true,
            active: false,
            ports: [
                { port: 5432, proto: 'tcp', exposure: 'open' },
                { port: 23, proto: 'tcp', exposure: 'open' },
            ],
        },
        { security_updates_count: 3, reboot_required: true },
    );

    const report = await Posture.report(machine);
    const checks = postureChecks(report);

    expect(report.score).toBe(0);
    expect(report.grade).toBe('F');
    expect(uniqueStatuses(report)).toEqual(['fail']);
    expect(report.checks[0].severity).toBe('high');
    expect(checks.exposed.params.services).toBe('PostgreSQL (5432/tcp)');
    expect(checks.cleartext.params.services).toBe('Telnet (23/tcp)');
    expect(checks.sign_ins.params).toMatchObject({ failed: 140, sources: 9, root: 60, minutes: 60 });
    expect(checks.security_updates.params.count).toBe(3);
});

test('the score is out of what was checked, so unknown checks cost nothing', () => {
    const check = (severity: PostureCheck['severity'], status: PostureCheck['status']): PostureCheck => ({ key: 'x', severity, status, params: {} });

    expect(Posture.score([check('high', 'pass'), check('medium', 'fail'), check('low', 'pass'), check('high', 'unknown')])).toBe(75);
    expect(Posture.score([check('low', 'unknown')])).toBe(0);
});

test('a machine missing a high-severity report is incomplete, not graded', async () => {
    const machine = await postureMachine(await WorkspaceFactory.new().create(), 'new-1', { ssh: { password_authentication: false } });

    const report = await Posture.report(machine);

    expect(report.state).toBe('incomplete');
    expect(report.score).toBeNull();
    expect(postureChecks(report).ssh_root.status).toBe('unknown');
    expect(postureChecks(report).ssh_password.status).toBe('pass');

    const nothing = await MachineFactory.new().for(await WorkspaceFactory.new().create()).create();
    await nothing.forceFill({ uid: crypto.randomUUID(), facts: null, inventory: null }).save();
    expect((await Posture.report(nothing)).state).toBe('waiting');
});

test('a machine that hasn’t reported for a day is stale, not graded', async () => {
    const machine = await postureMachine(await WorkspaceFactory.new().create(), 'gone-1', hardened(), [], undefined, { last_seen_at: now().subDays(2) });

    const report = await Posture.report(machine);

    expect(report.state).toBe('stale');
    expect(report.score).toBeNull();
    expect(report.grade).toBeNull();
});

test('values the daemon couldn’t read are unknown, not a pass', async () => {
    const machine = await postureMachine(await WorkspaceFactory.new().create(), 'odd-1', {
        ssh: { password_authentication: null, permit_root_login: null },
        logins: null,
        auto_updates: null,
    });

    const checks = postureChecks(await Posture.report(machine));

    expect(checks.ssh_password.status).toBe('unknown');
    expect(checks.ssh_root.status).toBe('unknown');
    expect(checks.sign_ins.status).toBe('unknown');
    expect(checks.auto_updates.status).toBe('unknown');
});

test('a cleartext service the firewall blocks doesn’t fail', async () => {
    const machine = await postureMachine(
        await WorkspaceFactory.new().create(),
        'ftp-1',
        hardened(),
        [{ proto: 'tcp', address: '0.0.0.0', port: 21, exe: '/usr/sbin/vsftpd', pid: 3 }],
        { backend: 'ufw', installed: true, active: true, ports: [{ port: 21, proto: 'tcp', exposure: 'blocked' }] },
    );

    expect(postureChecks(await Posture.report(machine)).cleartext.status).toBe('pass');
});

test('root sign-in and failed sign-ins only fail when SSH accepts passwords', async () => {
    const keysOnly = await postureMachine(await WorkspaceFactory.new().create(), 'keys-1', {
        ...hardened(),
        ssh: { password_authentication: false, permit_root_login: 'yes' },
        logins: { window_secs: 3600, failed: 500, sources: 40, root: 300 },
    });
    const passwords = await postureMachine(await WorkspaceFactory.new().create(), 'pw-1', {
        ...hardened(),
        ssh: { password_authentication: true, permit_root_login: 'yes' },
        logins: { window_secs: 3600, failed: 500, sources: 40, root: 300 },
    });

    expect(postureChecks(await Posture.report(keysOnly)).ssh_root.status).toBe('pass');
    expect(postureChecks(await Posture.report(keysOnly)).sign_ins.status).toBe('pass');
    expect(postureChecks(await Posture.report(passwords)).ssh_root.status).toBe('fail');
    expect(postureChecks(await Posture.report(passwords)).sign_ins.status).toBe('fail');
});

test('keyboard-interactive sign-in through PAM counts as SSH taking passwords', async () => {
    const machine = await postureMachine(await WorkspaceFactory.new().create(), 'pam-1', {
        ...hardened(),
        ssh: { password_authentication: false, kbd_interactive_authentication: true, use_pam: true, permit_root_login: 'yes' },
    });
    const noPam = await postureMachine(await WorkspaceFactory.new().create(), 'pam-2', {
        ...hardened(),
        ssh: { password_authentication: false, kbd_interactive_authentication: true, use_pam: false, permit_root_login: 'yes' },
    });

    expect(postureChecks(await Posture.report(machine)).ssh_password.status).toBe('fail');
    expect(postureChecks(await Posture.report(machine)).ssh_root.status).toBe('fail');
    expect(postureChecks(await Posture.report(noPam)).ssh_password.status).toBe('pass');
    expect(postureChecks(await Posture.report(noPam)).ssh_root.status).toBe('pass');
});

test('a machine with security watch off says so instead of incomplete', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const machine = await postureMachine(workspace, 'quiet-1', hardened());
    await (await MachinePolicies.defaultFor(workspace)).update({ security_watch: false });

    const report = await Posture.report((await machine.fresh())!);

    expect(report.state).toBe('watch_off');
    expect(report.score).toBeNull();
    expect(postureChecks(report).ssh_root.status).toBe('unknown');
    expect(postureChecks(report).firewall.status).toBe('pass');
});

test('the reader turns the daemon’s security report into typed values', async () => {
    const machine = await postureMachine(await WorkspaceFactory.new().create(), 'typed-1', {
        ssh: { password_authentication: 'yes', permit_root_login: 'Prohibit-Password' },
        logins: { window_secs: 1800, failed: -3, sources: 'many' },
        auto_updates: true,
    });

    const facts = SecurityFacts.of(machine);

    expect(facts.passwordAuthentication).toBeNull();
    expect(facts.permitRootLogin).toBe('prohibit-password');
    expect(facts.failedSignIns).toBeNull();
    expect(facts.failedSources).toBe(0);
    expect(facts.windowMinutes).toBe(30);
    expect(facts.autoUpdates).toBe(true);
});

test('an exposed database fails here exactly when the machine page warns about it', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const open = await postureMachine(
        workspace,
        'redis-1',
        hardened(),
        [{ proto: 'tcp', address: '0.0.0.0', port: 6379, exe: '/usr/bin/redis-server', pid: 4 }],
        { backend: 'ufw', installed: true, active: true, ports: [{ port: 6379, proto: 'tcp', exposure: 'open' }] },
    );
    const closed = await postureMachine(
        workspace,
        'redis-2',
        hardened(),
        [{ proto: 'tcp', address: '0.0.0.0', port: 6379, exe: '/usr/bin/redis-server', pid: 4 }],
        { backend: 'ufw', installed: true, active: true, ports: [{ port: 6379, proto: 'tcp', exposure: 'blocked' }] },
    );

    for (const machine of [open, closed]) {
        const warned = (await new WorkspaceHealth().forMachine(machine)).some((i) => i.id.includes('-exposed-'));
        expect(postureChecks(await Posture.report(machine)).exposed.status).toBe(warned ? 'fail' : 'pass');
    }
    expect(postureChecks(await Posture.report(open)).exposed.status).toBe('fail');
});
