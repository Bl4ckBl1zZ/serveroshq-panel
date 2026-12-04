/**
 * SshAccess::view and parseKey against PHP (fixture from
 * port/oracle/probes/MachineShowTemplatesSshProbeTest.php, the same seed).
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';
import { travelBack, travelTo } from '@tests/harness';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import { MachineSshAccess } from '@/server/models/MachineSshAccess';
import type { User } from '@/server/models/User';
import { SshAccess } from '@/server/support/Machines/SshAccess';

const fixture = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/machines/ssh_access_view.json'), 'utf8')) as Record<string, unknown>;

test('parseKey matches PHP', () => {
    for (const [key, parsed] of fixture['parse-key'] as [string, unknown][]) expect(SshAccess.parseKey(key), key).toStrictEqual(parsed);
});

test('the Access tab props match PHP for an owner, a member, nobody and a bare machine', async () => {
    travelTo('2026-12-03T10:00:00Z');
    const workspace = await WorkspaceFactory.new().create({ name: 'Acme' });
    const owner = await workspace.related<User>('owner');
    await owner.forceFill({ name: 'Olive Owner', email: 'olive@acme.dev' }).save();
    const machine = await MachineFactory.new().for(workspace).create({ name: 'web-1', ip_address: '203.0.113.20' });
    await machine
        .forceFill({
            uid: 'b0b0b0b0-0000-4000-8000-000000000001',
            last_seen_at: now(),
            facts: {
                hostname: 'web-1',
                security: {
                    ssh: { ports: [2222, 22], permit_root_login: 'Prohibit-Password', password_authentication: false, kbd_interactive_authentication: true, use_pam: true, source: 'sshd -T' },
                    logins: { window_secs: 86400, failed: 132, sources: 41, root: 98, accepted_password: 0 },
                },
            },
        })
        .save();
    const member = await UserFactory.new().create({ name: 'Maya Patel', email: 'maya@acme.dev' });
    await workspace.members().attach(member.id, { role: 'member' });
    const admin = await UserFactory.new().create({ name: 'Ada Admin', email: 'ada@acme.dev' });
    await workspace.members().attach(admin.id, { role: 'admin' });

    const row = async (user: User | null, key: string, columns: Record<string, unknown> = {}) => {
        const parsed = SshAccess.parseKey(key);
        const r = new MachineSshAccess();
        await r
            .forceFill({
                workspace_id: machine.workspace_id,
                machine_id: machine.id,
                user_id: user?.id ?? null,
                email: user?.email ?? 'jordan@northstudio.dev',
                name: user?.name ?? 'Jordan Lee',
                external: user === null,
                login: 'serveros',
                public_key: key,
                key_type: parsed?.type ?? null,
                fingerprint: parsed?.fingerprint ?? null,
                key_comment: parsed?.comment ?? null,
                state: MachineSshAccess.ACTIVE,
                ...columns,
            })
            .save();
        return r;
    };
    const maya = await row(member, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAID3ubrWIidC40h+ZxYSYIaudOGNpgpQmmMymSHis6Jzp maya@laptop', { added_at: now().subHours(1) });
    const sam = await row(null, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOa5UVLh9q5PqF8muKTP2DGKLJrZn2qznkNYi2utyZPM sam@laptop', {
        expires_at: now().addDays(30),
        state: MachineSshAccess.REQUESTED,
        requested_at: now().subMinutes(5),
        note: 'deploys',
    });
    await row(owner, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAII0f60yGQh4H30UzqGNBIiq2z8VO+u8wAM/MJTfft7fj', { state: MachineSshAccess.REMOVED });

    travelTo('2026-11-23T10:00:00Z');
    await Activity.record(workspace, 'machine.ssh_access.give', 'Old one', machine, owner, { access_id: 999, login: 'serveros' });
    travelBack();
    travelTo('2026-12-03T10:00:00Z');
    await Activity.record(workspace, 'machine.ssh_access.give', 'Maya Patel', machine, owner, SshAccess.meta(maya));
    await Activity.system(workspace.id, 'machine.ssh_access.end', 'Jordan Lee', machine, { access_id: sam.id, reason: 'expired', external: true, login: 'serveros' });
    await Activity.record(workspace, 'machine.ssh_access.request', 'Gone Person', machine, owner, { external: true, count: 2, error: 'nope' });
    await Activity.record(workspace, 'machine.other', 'x', machine, owner);

    const fresh = async () => (await machine.fresh())!;
    expect(await SshAccess.view(workspace, await fresh(), owner)).toStrictEqual(fixture['view-owner']);
    expect(await SshAccess.view(workspace, await fresh(), member)).toStrictEqual(fixture['view-member']);
    expect(await SshAccess.view(workspace, await fresh(), null)).toStrictEqual(fixture['view-null']);
    await machine.forceFill({ facts: { security: [] }, ip_address: '' }).save();
    expect(await SshAccess.view(workspace, await fresh(), admin)).toStrictEqual(fixture['view-bare']);
});
