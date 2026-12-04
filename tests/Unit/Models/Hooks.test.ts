/** The model hooks ported from booted() and trait boot methods behave like the PHP. */
import { describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { Carbon } from '@/server/laravel/carbon';
import { Cache } from '@/server/laravel/cache';
import { setConfig } from '@/server/laravel/config';
import { travelTo } from '@/server/laravel/clock';
import { Storage } from '@/server/storage';
import { isNotPorted } from '@/server/http/types';
import {
    AccountEvent,
    Activity,
    AdminAction,
    GitHubInstallation,
    ImpersonationSession,
    ImpersonationView,
    LogicException,
    Machine,
    MachineLimitReached,
    Project,
    StatusPage,
    Tag,
    Workspace,
    WorkspaceDomain,
    WorkspaceEmailDomain,
    WorkspaceStatusPage,
} from '@/server/models';
import { machineLeaving } from '@/server/models/hooks/Machine';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';

async function session(): Promise<ImpersonationSession> {
    return ImpersonationSession.forceCreate({ admin_name: 'Staff', admin_email: 'staff@example.com', user_name: 'Ada', user_email: 'ada@example.com', reason: 'Support ticket', started_at: Carbon.now(), last_seen_at: Carbon.now() });
}

describe('append-only records', () => {
    it('never edits or deletes activity entries', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const entry = await Activity.forceCreate({ workspace_id: workspace.id, action: 'machine.renamed' });
        entry.action = 'changed';
        await expect(entry.save()).rejects.toThrow(new LogicException('Activity entries are never edited.'));
        await expect(entry.delete()).rejects.toThrow(new LogicException('Activity entries are only pruned.'));
        expect(await Activity.count()).toBe(1);
    });

    it('never edits or deletes account events', async () => {
        const event = await AccountEvent.forceCreate({ event: 'signed_in' });
        event.event = 'x';
        await expect(event.save()).rejects.toThrow('Account events are never edited.');
        await expect(event.delete()).rejects.toThrow('Account events are only pruned.');
    });

    it('never edits or deletes admin actions', async () => {
        const action = await AdminAction.forceCreate({ action: 'user.suspended' });
        action.action = 'x';
        await expect(action.save()).rejects.toThrow('Admin actions are never edited.');
        await expect(action.delete()).rejects.toThrow('Admin actions are never deleted.');
    });

    it('never edits or deletes view-as pages', async () => {
        const view = await ImpersonationView.forceCreate({ impersonation_session_id: (await session()).id, route: 'workspace.home' });
        view.route = 'x';
        await expect(view.save()).rejects.toThrow('View as pages are never edited.');
        await expect(view.delete()).rejects.toThrow('View as pages are only pruned.');
    });

    it('only lets a view-as session be closed, never edited or deleted', async () => {
        const s = await session();
        s.forceFill({ ended_at: Carbon.now(), ended_how: 'stopped', last_seen_at: Carbon.now() });
        await expect(s.save()).resolves.toBe(true);
        s.reason = 'Something else';
        await expect(s.save()).rejects.toThrow('View as sessions are never edited.');
        await expect(s.delete()).rejects.toThrow('View as sessions are only pruned.');
    });
});

describe('Workspace saving', () => {
    it('remembers the trial end and clears reminders when an existing trial is extended', async () => {
        travelTo('2026-12-03 10:00:00');
        const workspace = await WorkspaceFactory.new().create();
        expect(workspace.trial_last_ends_at!.toDateTimeString()).toBe('2026-12-17 10:00:00');
        workspace.forceFill({ trial_reminded_3d_at: Carbon.now(), trial_reminded_1d_at: Carbon.now(), trial_ended_emailed_at: Carbon.now() });
        await workspace.save();
        expect(workspace.trial_reminded_3d_at).not.toBeNull();

        workspace.trial_ends_at = Carbon.now().addDays(30);
        await workspace.save();
        const fresh = (await Workspace.find(workspace.id))!;
        expect(fresh.trial_last_ends_at!.toDateTimeString()).toBe('2027-01-02 10:00:00');
        expect(fresh.trial_reminded_3d_at).toBeNull();
        expect(fresh.trial_reminded_1d_at).toBeNull();
        expect(fresh.trial_ended_emailed_at).toBeNull();
    });

    it('keeps the reminders when the trial is ended', async () => {
        travelTo('2026-12-03 10:00:00');
        const workspace = await WorkspaceFactory.new().create();
        workspace.forceFill({ trial_reminded_3d_at: Carbon.now() });
        await workspace.save();
        workspace.trial_ends_at = Carbon.now().subDay();
        await workspace.save();
        expect(workspace.trial_reminded_3d_at).not.toBeNull();
        expect(workspace.trial_last_ends_at!.toDateTimeString()).toBe('2026-12-02 10:00:00');
    });
});

describe('Project', () => {
    it('gets a lowercase 10 character uid when created', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const project = await Project.forceCreate({ workspace_id: workspace.id, name: 'Shop' });
        expect(project.uid).toMatch(/^[a-z0-9]{10}$/);
        const kept = await Project.forceCreate({ workspace_id: workspace.id, name: 'Blog', uid: 'fixeduid01' });
        expect(kept.uid).toBe('fixeduid01');
    });

    it('drops its tag links when deleted (HasTags)', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const project = await Project.forceCreate({ workspace_id: workspace.id, name: 'Shop' });
        const tag = await Tag.forceCreate({ workspace_id: workspace.id, name: 'team:infra', key: 'team:infra', color: 'blue' });
        await project.tags().attach(tag.id);
        const row = await db().selectFrom('taggables').selectAll().executeTakeFirstOrThrow();
        expect(row).toMatchObject({ tag_id: tag.id, taggable_type: 'project', taggable_id: project.id });
        expect(await project.tagIds()).toEqual([tag.id]);
        expect((await tag.projects()).map((p) => p.id)).toEqual([project.id]);
        await project.delete();
        expect(await db().selectFrom('taggables').selectAll().execute()).toEqual([]);
    });
});

describe('Machine', () => {
    it('refuses a machine over the workspace allowance', async () => {
        travelTo('2026-12-03 10:00:00');
        const workspace = await WorkspaceFactory.new().trialExpired().create();
        expect(workspace.machineLimit()).toBe(0);
        await expect(MachineFactory.new().for(workspace).create()).rejects.toThrow(new MachineLimitReached(`Workspace [${workspace.slug}] needs a plan before connecting machines.`));
        expect(await Machine.count()).toBe(0);
    });

    it('stops at the plan limit but lets hosted machines past it', async () => {
        const workspace = await WorkspaceFactory.new().onPlan('starter').create();
        await MachineFactory.new().for(workspace).count(2).create();
        await expect(MachineFactory.new().for(workspace).create()).rejects.toThrow(`has reached its limit of 2 machines.`);
        await MachineFactory.new().for(workspace).create({ hosted_by: 'agents' });
        expect(await workspace.machines().count()).toBe(3);
        expect(await workspace.countedMachines().count()).toBe(2);
    });

    it('has no limit self-hosted unless configured', async () => {
        setConfig({ 'serveros.edition': 'self-hosted', 'serveros.self_hosted.machines': null });
        const workspace = await WorkspaceFactory.new().trialExpired().create();
        await MachineFactory.new().for(workspace).count(3).create();
        setConfig({ 'serveros.self_hosted.machines': '3' });
        await expect(MachineFactory.new().for(workspace).create()).rejects.toThrow(MachineLimitReached);
    });

    it('runs AppNodes::machineLeaving (ported) when a machine is deleted', async () => {
        const machine = await MachineFactory.new().create();
        expect(isNotPorted(machineLeaving)).toBe(false);
        await machine.delete();
        expect(await Machine.count()).toBe(0);
    });
});

describe('status pages', () => {
    it('moves custom domains along when a machine status page slug changes', async () => {
        const machine = await MachineFactory.new().create();
        const page = await StatusPage.forceCreate({ machine_id: machine.id, slug: 'old' });
        const domain = await WorkspaceDomain.forceCreate({ workspace_id: machine.workspace_id, purpose: 'status', status_page_slug: 'old', hostname: 'status.example.com' });
        await Cache.memo().forever('workspace-domains:map:v1', 'cached');
        page.slug = 'new';
        await page.save();
        expect((await WorkspaceDomain.findOrFail(domain.id)).status_page_slug).toBe('new');
        expect(await Cache.has('workspace-domains:map:v1')).toBe(false);
    });

    it('deletes uploaded branding images with the page (HasStatusBranding)', async () => {
        const disk = Storage.fake('public');
        await disk.put('status-pages/icon.png', 'png');
        await disk.put('status-pages/favicon.ico', 'ico');
        const machine = await MachineFactory.new().create();
        const page = await StatusPage.forceCreate({ machine_id: machine.id, slug: 'web', icon_path: 'status-pages/icon.png' });
        expect(page.iconUrl()).toBe('https://serveros.test/storage/status-pages/icon.png');
        await page.delete();
        disk.assertMissing('status-pages/icon.png');
        disk.assertExists('status-pages/favicon.ico');

        const fleet = await WorkspaceStatusPage.forceCreate({ workspace_id: machine.workspace_id, slug: 'fleet', favicon_path: 'status-pages/favicon.ico' });
        await fleet.delete();
        disk.assertMissing('status-pages/favicon.ico');
    });

    it('forgets the custom-domain map when the fleet page slug changes', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const fleet = await WorkspaceStatusPage.forceCreate({ workspace_id: workspace.id, slug: 'fleet' });
        await Cache.memo().forever('workspace-domains:map:v1', 'cached');
        fleet.slug = 'all';
        await fleet.save();
        expect(await Cache.has('workspace-domains:map:v1')).toBe(false);
    });
});

describe('other hooks', () => {
    it('forgets the cached repository list when a GitHub installation changes', async () => {
        const workspace = await WorkspaceFactory.new().create();
        await Cache.forever(`github:repositories:${workspace.id}`, ['repo']);
        const installation = await GitHubInstallation.forceCreate({ workspace_id: workspace.id, installation_id: 42, account_login: 'acme' });
        expect(await Cache.has(`github:repositories:${workspace.id}`)).toBe(false);
        await Cache.forever(`github:repositories:${workspace.id}`, ['repo']);
        await installation.delete();
        expect(await Cache.has(`github:repositories:${workspace.id}`)).toBe(false);
    });

    it('gives an email domain a verification token unless it has one', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const domain = await WorkspaceEmailDomain.forceCreate({ workspace_id: workspace.id, domain: 'example.com' });
        expect(domain.token).toMatch(/^[a-z0-9]{32}$/);
        const kept = await WorkspaceEmailDomain.forceCreate({ workspace_id: workspace.id, domain: 'example.org', token: 'given' });
        expect(kept.token).toBe('given');
    });

    it('creates users without hooks getting in the way', async () => {
        expect((await UserFactory.new().create()).exists).toBe(true);
    });
});
