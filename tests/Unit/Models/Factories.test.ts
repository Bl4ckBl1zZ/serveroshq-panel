/** The ported database/factories and the Factory API they run on. */
import { describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { Carbon } from '@/server/laravel/carbon';
import { travelTo } from '@/server/laravel/clock';
import { decrypt } from '@/server/laravel/encrypter';
import { Hash } from '@/server/laravel/hash';
import { MachineEnvironment, Plan, WorkspaceRole } from '@/server/enums';
import { Machine, Membership, User, Workspace, WorkspaceInvitation } from '@/server/models';
import { factory, MachineFactory, OverflowException, Sequence, unique, UserFactory, WorkspaceFactory, WorkspaceInvitationFactory } from '@tests/factories';
import crypto from 'node:crypto';

describe('UserFactory', () => {
    it('creates a verified user with the shared password hash', async () => {
        travelTo('2026-12-03 10:00:00');
        const [a, b] = await UserFactory.new().count(2).create();
        expect(a.exists).toBe(true);
        expect(a.email).toMatch(/@example\.(com|org|net)$/);
        expect(a.email).not.toBe(b.email);
        expect(a.email_verified_at!.toDateTimeString()).toBe('2026-12-03 10:00:00');
        expect(a.password_set_at).not.toBeNull();
        expect(a.remember_token).toMatch(/^[A-Za-z0-9]{10}$/);
        expect(a.getRawAttribute('password')).toBe(b.getRawAttribute('password'));
        expect(await Hash.check('password', String(a.getRawAttribute('password')))).toBe(true);
        expect(a.two_factor_secret).toBeNull();
        expect(await User.count()).toBe(2);
    });

    it('has the unverified, withoutPassword and withTwoFactor states', async () => {
        expect((await UserFactory.new().unverified().create()).email_verified_at).toBeNull();
        expect((await UserFactory.new().withoutPassword().create()).password_set_at).toBeNull();
        const twoFactor = await UserFactory.new().withTwoFactor().create();
        expect(decrypt(twoFactor.two_factor_secret)).toBe('secret');
        expect(JSON.parse(String(decrypt(twoFactor.two_factor_recovery_codes)))).toEqual(['recovery-code-1']);
        expect(twoFactor.two_factor_confirmed_at).toBeInstanceOf(Carbon);
    });

    it('gives admins two-factor authentication after making (configure)', async () => {
        const admin = await UserFactory.new().admin().make();
        expect(admin.exists).toBe(false);
        expect(admin.is_admin).toBe(true);
        expect(admin.hasEnabledTwoFactorAuthentication()).toBe(true);
        expect(await User.count()).toBe(0);
    });
});

describe('WorkspaceFactory', () => {
    it('creates the owner and makes them a member with the owner role', async () => {
        travelTo('2026-12-03 10:00:00');
        const workspace = await WorkspaceFactory.new().create();
        const owner = (await workspace.related<User>('owner'))!;
        expect(owner).toBeInstanceOf(User);
        expect(workspace.slug).toMatch(/^[a-z0-9-]{1,24}-\d{3}$/);
        expect(workspace.trial_ends_at!.toDateTimeString()).toBe('2026-12-17 10:00:00');
        expect(workspace.onboarded_at).not.toBeNull();
        expect(workspace.onTrial()).toBe(true);
        const members = await workspace.members();
        expect(members.map((m) => m.id)).toEqual([owner.id]);
        const pivot = members[0].getRelation<Membership>('pivot');
        expect(pivot).toBeInstanceOf(Membership);
        expect(pivot.role).toBe('owner');
        expect(await workspace.roleOf(owner)).toBe(WorkspaceRole.Owner);
        expect((await owner.workspaces()).map((w) => w.id)).toEqual([workspace.id]);
    });

    it('has the onPlan, welcoming and trialExpired states', async () => {
        travelTo('2026-12-03 10:00:00');
        const paid = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
        expect([paid.plan, paid.billing_interval, paid.trial_ends_at]).toEqual(['pro', 'monthly', null]);
        expect((await WorkspaceFactory.new().welcoming().create()).onboarded_at).toBeNull();
        const expired = await WorkspaceFactory.new().trialExpired().create();
        expect(expired.trial_ends_at!.toDateTimeString()).toBe('2026-12-02 10:00:00');
        expect(expired.effectivePlan()).toBeNull();
    });

    it('uses a given owner without creating another user', async () => {
        const owner = await UserFactory.new().create();
        const workspace = await WorkspaceFactory.new().create({ owner_id: owner.id });
        expect(await User.count()).toBe(1);
        expect(await workspace.hasMember(owner)).toBe(true);
        const forOwner = await WorkspaceFactory.new().for(owner, 'owner').create();
        expect(forOwner.owner_id).toBe(owner.id);
        expect(await User.count()).toBe(1);
    });
});

describe('MachineFactory', () => {
    it('creates a machine in a new workspace', async () => {
        const machine = await MachineFactory.new().create();
        expect(machine.name).toMatch(/^web-\d\d$/);
        expect(['Hetzner', 'DigitalOcean', 'Vultr', 'Linode']).toContain(machine.provider);
        expect(machine.environment).toBe(MachineEnvironment.Production);
        expect(machine.services_count).toBeGreaterThanOrEqual(1);
        expect(machine.last_backup_at).toBeInstanceOf(Carbon);
        expect(await Workspace.count()).toBe(1);
        expect(await User.count()).toBe(1);
    });

    it('belongs to a given workspace with for(), sharing one parent factory between models', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const machines = await MachineFactory.new().for(workspace).count(3).create();
        expect(machines.map((m) => m.workspace_id)).toEqual([workspace.id, workspace.id, workspace.id]);
        expect(await Workspace.count()).toBe(1);
        const shared = await MachineFactory.new().for(WorkspaceFactory.new()).count(2).create();
        expect(shared[0].workspace_id).toBe(shared[1].workspace_id);
        expect(await Workspace.count()).toBe(2);
    });

    it('has the busy, neverBackedUp and environment states', async () => {
        const workspace = await WorkspaceFactory.new().create();
        expect((await MachineFactory.new().for(workspace).busy().create()).cpu_percent).toBe(92);
        expect((await MachineFactory.new().for(workspace).neverBackedUp().create()).last_backup_at).toBeNull();
        expect((await MachineFactory.new().for(workspace).environment(MachineEnvironment.Staging).create()).environment).toBe('staging');
    });
});

describe('WorkspaceInvitationFactory', () => {
    it('creates a member invitation with a hashed token', async () => {
        travelTo('2026-12-03 10:00:00');
        const invitation = await WorkspaceInvitationFactory.new().withToken('plain-token').create();
        expect(invitation.role).toBe(WorkspaceRole.Member);
        expect(invitation.token).toBe(crypto.createHash('sha256').update('plain-token').digest('hex'));
        expect(invitation.expires_at.toDateTimeString()).toBe('2026-12-10 10:00:00');
        expect((await WorkspaceInvitation.findByToken('plain-token'))!.id).toBe(invitation.id);
        expect(invitation.isExpired()).toBe(false);
        expect((await WorkspaceInvitationFactory.new().expired().create()).isExpired()).toBe(true);
    });
});

describe('Factory API', () => {
    it('makes without saving, but still creates parents', async () => {
        const machine = await MachineFactory.new().make();
        expect(machine.exists).toBe(false);
        expect(await Machine.count()).toBe(0);
        expect(await Workspace.count()).toBe(1);
    });

    it('returns raw attributes, with overrides and closures', async () => {
        const raw = await UserFactory.new().raw({ name: 'Ada', email: (attrs: Record<string, unknown>) => `${String(attrs.name).toLowerCase()}@example.com` });
        expect(raw).toMatchObject({ name: 'Ada', email: 'ada@example.com' });
        expect(await User.count()).toBe(0);
        expect(await UserFactory.new().count(2).raw()).toHaveLength(2);
    });

    it('applies states in order, as objects or functions of the attributes so far', async () => {
        const user = await UserFactory.new()
            .state({ name: 'Ada' })
            .state((attrs) => ({ email: `${String(attrs.name).toLowerCase()}@example.org` }))
            .make();
        expect([user.name, user.email]).toEqual(['Ada', 'ada@example.org']);
    });

    it('cycles through a sequence', async () => {
        const users = await UserFactory.new()
            .count(3)
            .sequence({ name: 'A' }, (s: Sequence) => ({ name: `B${s.index}` }))
            .make();
        expect(users.map((u) => u.name)).toEqual(['A', 'B1', 'A']);
    });

    it('creates children with has() and attaches with hasAttached()', async () => {
        const workspace = await WorkspaceFactory.new().has(MachineFactory.new().count(2)).create();
        expect(await workspace.machines().count()).toBe(2);
        const member = await UserFactory.new().create();
        const team = await WorkspaceFactory.new().hasAttached(member, { role: 'viewer' }, 'members').create();
        expect(await team.roleOf(member)).toBe(WorkspaceRole.Viewer);
        const invited = await WorkspaceFactory.new().hasAttached(UserFactory.new().count(2), { role: 'member' }, 'members').create();
        expect(await invited.members().count()).toBe(3);
    });

    it('runs afterCreating callbacks after saving', async () => {
        const seen: number[] = [];
        await UserFactory.new()
            .afterCreating((u) => void seen.push(u.id))
            .count(2)
            .create();
        expect(seen).toHaveLength(2);
    });

    it('finds the factory of a model class', async () => {
        expect(factory(User)).toBeInstanceOf(UserFactory);
        const machine = await factory(Machine, { name: 'db-1' }).create();
        expect(machine.name).toBe('db-1');
    });

    it('creates quietly, without model events', async () => {
        const workspace = await WorkspaceFactory.new().trialExpired().create();
        // The machine limit (a creating hook) doesn't run.
        const machine = await MachineFactory.new().for(workspace).createQuietly();
        expect(machine.exists).toBe(true);
    });

    it('keeps faker values unique per test and overflows like Faker', () => {
        const values = new Set(Array.from({ length: 50 }, () => unique('test:n', () => Math.floor(Math.random() * 50))));
        expect(values.size).toBe(50);
        expect(() => unique('test:n', () => 1, 5)).toThrow(OverflowException);
    });

    it('stores what make() returned when created', async () => {
        await UserFactory.new().create({ email: 'ada@example.com' });
        expect(await db().selectFrom('users').select('email').execute()).toEqual([{ email: 'ada@example.com' }]);
    });
});
