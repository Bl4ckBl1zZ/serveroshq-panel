/** Attribute casts round-trip through the database like Eloquent's (port/FACTS.md §2 for the encrypted ones). */
import { describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { Carbon } from '@/server/laravel/carbon';
import { travelTo } from '@/server/laravel/clock';
import { decrypt, decryptString, encrypt } from '@/server/laravel/encrypter';
import { Hash } from '@/server/laravel/hash';
import { BillingInterval, MachineEnvironment, Plan } from '@/server/enums';
import { DaemonJob, Integration, Machine, ProjectNode, Project, User, Workflow, Workspace } from '@/server/models';
import { MachineFactory, UserFactory, WorkspaceFactory } from '@tests/factories';

const rawRow = async (table: string, id: unknown) => (await db().selectFrom(table as never).selectAll().where('id' as never, '=', id as never).executeTakeFirstOrThrow()) as Record<string, unknown>;

describe('casts', () => {
    it('encrypts `encrypted` columns with the app key, without serialising', async () => {
        const workspace = await WorkspaceFactory.new().create();
        workspace.alert_webhook_url = 'https://hooks.example.com/x';
        await workspace.save();
        const raw = String((await rawRow('workspaces', workspace.id)).alert_webhook_url);
        expect(raw).not.toContain('hooks.example.com');
        expect(JSON.parse(Buffer.from(raw, 'base64').toString())).toMatchObject({ iv: expect.any(String), value: expect.any(String), mac: expect.any(String) });
        expect(decryptString(raw)).toBe('https://hooks.example.com/x');
        expect((await Workspace.findOrFail(workspace.id)).alert_webhook_url).toBe('https://hooks.example.com/x');
    });

    it('stores `encrypted:array` as encrypted JSON', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const integration = await Integration.forceCreate({ workspace_id: workspace.id, provider: 'hetzner', label: 'Main', credentials: { token: 's3cret' }, fingerprint: 'f' });
        const raw = String((await rawRow('integrations', integration.id)).credentials);
        expect(JSON.parse(decryptString(raw))).toEqual({ token: 's3cret' });
        expect((await Integration.findOrFail(integration.id)).credentials).toEqual({ token: 's3cret' });
        expect(integration.toArray()).not.toHaveProperty('credentials');
    });

    it('hashes `hashed` columns once, with bcrypt', async () => {
        const user = await User.create({ name: 'Ada', email: 'ada@example.com', password: 'secret' });
        const stored = String((await rawRow('users', user.id)).password);
        expect(stored).toMatch(/^\$2y\$04\$/);
        expect(await Hash.check('secret', stored)).toBe(true);
        user.password = stored;
        expect(user.password).toBe(stored);
        expect(user.toArray()).not.toHaveProperty('password');
    });

    it('reads datetimes as Carbon and stores Y-m-d H:i:s', async () => {
        travelTo('2026-12-03 10:00:00');
        const machine = await MachineFactory.new().create({ last_seen_at: '2026-12-01 08:30:00' });
        expect(machine.last_seen_at).toBeInstanceOf(Carbon);
        expect((await rawRow('machines', machine.id)).last_seen_at).toBe('2026-12-01 08:30:00');
        expect((await rawRow('machines', machine.id)).created_at).toBe('2026-12-03 10:00:00');
        const fresh = await Machine.findOrFail(machine.id);
        expect(fresh.last_seen_at!.toDateTimeString()).toBe('2026-12-01 08:30:00');
        expect(fresh.toJSON().last_seen_at).toBe('2026-12-01T08:30:00.000000Z');
    });

    it('reads immutable datetimes as Carbon', async () => {
        const machine = await MachineFactory.new().create();
        const project = await Project.forceCreate({ workspace_id: machine.workspace_id, name: 'Shop' });
        const node = await ProjectNode.forceCreate({ project_id: project.id, machine_id: machine.id, name: 'web', kind: 'app', data_at: new Date(Date.UTC(2026, 0, 2, 3, 4, 5)) });
        const fresh = await ProjectNode.findOrFail(node.id);
        expect(fresh.data_at).toBeInstanceOf(Carbon);
        expect(fresh.data_at!.toDateTimeString()).toBe('2026-01-02 03:04:05');
    });

    it('stores DaemonJob datetimes with microseconds ($dateFormat)', async () => {
        travelTo('2026-12-03 10:00:00.250');
        const machine = await MachineFactory.new().create();
        const job = await DaemonJob.create({ id: '0193a000-0000-7000-8000-000000000001', machine_id: machine.id, kind: 'deploy', state: 'queued', finished_at: Carbon.parse('2026-12-03 10:00:01.5') });
        const row = await rawRow('daemon_jobs', job.id);
        expect(row.created_at).toBe('2026-12-03 10:00:00.250000');
        expect(row.finished_at).toBe('2026-12-03 10:00:01.500000');
        expect((await DaemonJob.findOrFail(job.id)).finished_at!.getTime()).toBe(Date.UTC(2026, 11, 3, 10, 0, 1, 500));
    });

    it('stamps updated_at with microseconds on save() and mass updates too', async () => {
        travelTo('2026-12-03 10:00:00.250');
        const machine = await MachineFactory.new().create();
        const job = await DaemonJob.create({ id: '0193a000-0000-7000-8000-000000000002', machine_id: machine.id, kind: 'deploy', state: 'queued' });
        travelTo('2026-12-03 10:00:02.125');
        job.state = 'running';
        await job.save();
        expect((await rawRow('daemon_jobs', job.id)).updated_at).toBe('2026-12-03 10:00:02.125000');
        travelTo('2026-12-03 10:00:03.5');
        expect(await DaemonJob.query().whereKey(job.id).update({ state: 'done' })).toBe(1);
        expect((await rawRow('daemon_jobs', job.id)).updated_at).toBe('2026-12-03 10:00:03.500000');
        // Models without $dateFormat keep whole seconds.
        await Machine.query().whereKey(machine.id).update({ name: 'web-2' });
        expect((await rawRow('machines', machine.id)).updated_at).toBe('2026-12-03 10:00:03');
    });

    it('reads an attribute that was never set as null, like Eloquent', () => {
        const machine = new Machine();
        expect(machine.name).toBeNull();
        expect(machine.getAttribute('no_such_column')).toBeNull();
        expect(machine.facts).toBeNull();
    });

    it('decodes arrays and booleans', async () => {
        const machine = await MachineFactory.new().create();
        machine.facts = { hostname: 'web-1', cpu_cores: 4 };
        machine.maintenance_public = true;
        await machine.save();
        const row = await rawRow('machines', machine.id);
        expect(JSON.parse(String(row.facts))).toEqual({ hostname: 'web-1', cpu_cores: 4 });
        expect(row.maintenance_public).toBe(1);
        const fresh = await Machine.findOrFail(machine.id);
        expect(fresh.facts).toEqual({ hostname: 'web-1', cpu_cores: 4 });
        expect(fresh.maintenance_public).toBe(true);
    });

    it('keeps backed enums as their value', async () => {
        const workspace = await WorkspaceFactory.new().onPlan(Plan.Business, BillingInterval.Annual).create();
        const row = await rawRow('workspaces', workspace.id);
        expect(row.plan).toBe('business');
        expect(row.billing_interval).toBe('annual');
        const fresh = await Workspace.findOrFail(workspace.id);
        expect(fresh.plan).toBe(Plan.Business);
        expect(Plan.label(fresh.plan!)).toBe('Scale');
        const machine = await MachineFactory.new().for(fresh).create();
        expect((await Machine.findOrFail(machine.id)).environment).toBe(MachineEnvironment.Production);
    });

    it('encrypts the secret rules of http nodes in a workflow graph (WorkflowGraph cast)', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const graph = {
            nodes: [
                { id: 'a', kind: 'http', rules: { url: 'https://api.example.com/hook?key=1', body: '{"a":1}', method: 'POST' } },
                { id: 'b', kind: 'http', rules: { url: '', body: null } },
                { id: 'c', kind: 'shell', rules: { url: 'https://not-secret.example.com' } },
            ],
            edges: [],
        };
        const workflow = await Workflow.forceCreate({ workspace_id: workspace.id, name: 'Notify', graph });
        const raw = JSON.parse(String((await rawRow('workflows', workflow.id)).graph)) as { nodes: { rules: Record<string, unknown> }[] };
        expect(String(raw.nodes[0].rules.url)).toMatch(/^encrypted:/);
        expect(decryptString(String(raw.nodes[0].rules.url).slice('encrypted:'.length))).toBe('https://api.example.com/hook?key=1');
        expect(String(raw.nodes[0].rules.body)).toMatch(/^encrypted:/);
        expect(raw.nodes[0].rules.method).toBe('POST');
        expect(raw.nodes[1].rules).toEqual({ url: '', body: null });
        expect(raw.nodes[2].rules.url).toBe('https://not-secret.example.com');
        expect((await Workflow.findOrFail(workflow.id)).graph).toEqual(graph);
    });

    it('reads 2FA secrets written by PHP (serialised encrypt)', async () => {
        const user = await UserFactory.new().withTwoFactor().create();
        expect(decrypt(user.two_factor_secret)).toBe('secret');
        expect(user.recoveryCodes()).toEqual(['recovery-code-1']);
        expect(user.hasEnabledTwoFactorAuthentication()).toBe(true);
        await user.replaceRecoveryCode('recovery-code-1');
        const [code] = user.recoveryCodes();
        expect(code).toMatch(/^[A-Za-z0-9]{10}-[A-Za-z0-9]{10}$/);
        expect(typeof encrypt('x')).toBe('string');
    });
});
