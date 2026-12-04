/**
 * App\Http\Controllers\TailnetController: putting machines on a connected tailnet and
 * taking them off, from the machine's settings and from the Tailscale account's page. A
 * one-off key only ever leaves the server in the commands someone asked to see.
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Integration } from '@/server/models/Integration';
import { Machine } from '@/server/models/Machine';
import { TailscaleDevice } from '@/server/models/TailscaleDevice';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit, NotAudited } from '@/server/support/Audit/AuditCoverage';
import { TailnetChanges } from '@/server/support/Integrations/Tailscale/TailnetChanges';
import { TailnetRefused } from '@/server/support/Integrations/Tailscale/TailnetRefused';
import { TailscaleDevices } from '@/server/support/Integrations/Tailscale/TailscaleDevices';
import { TailscaleProvider } from '@/server/support/Integrations/Tailscale/TailscaleProvider';
import type { Request } from '../Request';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

const BULK = 25;

export const audit: ControllerAudit = {
    show: NotAudited('Only reads'),
    store: Audited,
    commands: Audited,
    destroy: Audited,
    join: Audited,
    update: Audited,
};

async function authorizeFor(workspace: Workspace, machine: Machine): Promise<void> {
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
}

async function authorizeAccount(workspace: Workspace, integration: Integration): Promise<void> {
    abortUnless(integration.workspace_id === workspace.id && integration.provider === 'tailscale', 404);
    await Gate.authorize('manageMachines', workspace);
}

async function account(req: Request, workspace: Workspace): Promise<Integration> {
    const accounts = () => workspace.integrations().where('provider', 'tailscale').orderBy('created_at').orderBy('id');
    const integration = req.filled('integration') ? await accounts().whereKey(req.integer('integration')).first() : await accounts().first();
    if (integration === null) {
        throw ValidationException.withMessages({ integration: __('Connect a Tailscale account first.') });
    }

    return integration;
}

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);

    return json({ tailnet: await TailscaleDevices.machineProps(machine) });
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);
    const integration = await account(req, workspace);
    const user = req.user<User>()!;

    let change;
    try {
        change = await TailnetChanges.make().join(integration, machine, user);
    } catch (e) {
        if (e instanceof TailnetRefused) return json({ error: e.message, manual: e.manual }, 409);
        throw e;
    }
    await Activity.record(workspace, 'machine.tailnet_join', machine.name, machine, user, { tailnet: integration.label });

    return json({ change: await TailnetChanges.props(change), tailnet: await TailscaleDevices.machineProps(machine) }, 202);
};

export const commands: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);
    const integration = await account(req, workspace);
    const user = req.user<User>()!;

    let made;
    try {
        made = await TailnetChanges.make().commands(integration, machine, user);
    } catch (e) {
        if (e instanceof TailnetRefused) return json({ error: e.message }, 409);
        throw e;
    }
    await Activity.record(workspace, 'machine.tailnet_key', machine.name, machine, user, { tailnet: integration.label });

    return json(
        {
            commands: made.commands,
            expiresAt: made.change.key_expires_at?.toIso8601String() ?? null,
            change: await TailnetChanges.props(made.change),
        },
        201,
        { 'Cache-Control': 'no-store, private' },
    );
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);
    const user = req.user<User>()!;
    let query = TailscaleDevice.query()
        .where('machine_id', machine.id)
        .whereHas('integration', (q) => q.where('workspace_id', workspace.id).where('provider', 'tailscale'));
    if (req.filled('integration')) query = query.where('integration_id', req.integer('integration'));
    const device = await query.with('integration', 'machine').latest('id').first();
    if (device === null) {
        return json({ error: __(':name isn’t on a tailnet ServerOS knows about.', { name: machine.name }) }, 404);
    }

    let left;
    try {
        left = await TailnetChanges.make().leave(device, user);
    } catch (e) {
        if (e instanceof TailnetRefused) return json({ error: e.message }, 409);
        throw e;
    }
    const integration = await device.related<Integration>('integration');
    await Activity.record(workspace, 'machine.tailnet_leave', machine.name, machine, user, { tailnet: integration.label, ...(left.commands === null ? {} : { manual: true }) });

    return json({ change: await TailnetChanges.props(left.change), commands: left.commands, tailnet: await TailscaleDevices.machineProps(machine) }, 202);
};

export const join: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await authorizeAccount(workspace, integration);
    const user = req.user<User>()!;
    const data = await req.validate(
        {
            machines: ['required', 'array', 'min:1', `max:${BULK}`],
            'machines.*': ['integer', 'distinct', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        },
        {},
        { machines: __('machines') },
    );

    const ids = Object.values(data.machines as Record<string, unknown>).map((v) => Math.trunc(Number(v)));
    const results: Record<string, unknown>[] = [];
    let started = 0;
    const changes = TailnetChanges.make();
    for (const machine of await Machine.query().whereIn('id', ids).where('workspace_id', workspace.id).orderBy('name').get()) {
        try {
            const change = await changes.join(integration, machine, user);
            await Activity.record(workspace, 'machine.tailnet_join', machine.name, machine, user, { tailnet: integration.label });
            started++;
            results.push({ machine: machine.id, name: machine.name, ok: true, change: await TailnetChanges.props(change) });
        } catch (e) {
            if (!(e instanceof TailnetRefused)) throw e;
            results.push({ machine: machine.id, name: machine.name, ok: false, error: e.message, manual: e.manual });
        }
    }
    if (started === 0) AuditContext.nothingChanged();

    return json({ results, started }, started > 0 ? 202 : 409);
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    await authorizeAccount(workspace, integration);
    const data = await req.validate(
        {
            tags: ['present', 'array', 'max:10'],
            'tags.*': ['string', 'distinct', `regex:${TailscaleProvider.TAG_PATTERN.toString()}`],
        },
        { 'tags.*.regex': __('Each tag starts with tag: and has only letters, numbers and dashes, like tag:serveros.') },
    );
    const tags: string[] = [];
    for (const tag of Object.values(data.tags as Record<string, unknown>).map((v) => String(v).trim())) {
        if (!tags.includes(tag)) tags.push(tag);
    }
    if (integration.meta?.oauth && tags.length === 0) {
        throw ValidationException.withMessages({ tags: __('Keys made by an OAuth client need at least one tag.') });
    }

    if (JSON.stringify(tags) === JSON.stringify(TailscaleProvider.tags(integration))) {
        AuditContext.nothingChanged();

        return json({ tags });
    }
    await integration.forceFill({ settings: { ...(integration.settings ?? {}), tags } }).save();
    await Activity.record(workspace, 'integration.tailscale_tags', integration.label, null, req.user<User>(), { tags: tags.length === 0 ? '' : tags.join(', ') });

    return json({ tags });
};
