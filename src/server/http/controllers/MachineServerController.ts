/**
 * App\Http\Controllers\MachineServerController (app/Http/Controllers/MachineServerController.php):
 * what a machine linked to a cloud server can ask its provider to do.
 *
 *   reboot          POST   {workspace}/machines/{machine}/server/reboot                 workspace.machines.server.reboot              #[Audited]
 *   powerCycle      POST   {workspace}/machines/{machine}/server/power-cycle            workspace.machines.server.power-cycle         #[Audited]
 *   types           GET    {workspace}/machines/{machine}/server/types                  workspace.machines.server.types
 *   resize          POST   {workspace}/machines/{machine}/server/resize                 workspace.machines.server.resize              #[Audited]
 *   snapshots       GET    {workspace}/machines/{machine}/server/snapshots              workspace.machines.server.snapshots
 *   snapshot        POST   {workspace}/machines/{machine}/server/snapshots              workspace.machines.server.snapshots.store     #[Audited]
 *   deleteSnapshot  DELETE {workspace}/machines/{machine}/server/snapshots/{snapshot}   workspace.machines.server.snapshots.destroy   #[Audited]
 *   destroy         DELETE {workspace}/machines/{machine}/server                         workspace.machines.server.destroy             #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { now } from '@/server/laravel/clock';
import { boolval } from '@/server/laravel/php';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Integration } from '@/server/models/Integration';
import type { IntegrationServer } from '@/server/models/IntegrationServer';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Capability } from '@/server/support/Integrations/Capability';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import type { ManagesServers } from '@/server/support/Integrations/Servers/ManagesServers';
import { Server } from '@/server/support/Integrations/Servers/Server';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import { ServerRules } from '@/server/support/Integrations/Servers/ServerRules';
import { ServerSize } from '@/server/support/Integrations/Servers/ServerSize';
import type { ServerType } from '@/server/support/Integrations/Servers/ServerType';
import { sizesFreely, type SizesFreely } from '@/server/support/Integrations/Servers/SizesFreely';
import type { Provider } from '@/server/support/Integrations/Provider';
import { MachineMoves } from '@/server/support/Machines/MachineMoves';
import { Inertia } from '../inertia';
import type { Request } from '../Request';
import { back, toRoute } from '../redirect';
import { abortIf, abortUnless, json, type JsonResponse } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    reboot: Audited,
    powerCycle: Audited,
    resize: Audited,
    snapshot: Audited,
    deleteSnapshot: Audited,
    destroy: Audited,
};

type Linked = [IntegrationServer, ManagesServers, Integration];

const BUSY = 'Something else is changing this server. Wait for it to finish.';

/** `$manager instanceof SizesFreely`: the providers that size cores, memory and disk freely. */
function freely(manager: ManagesServers): manager is ManagesServers & SizesFreely {
    return sizesFreely(manager as unknown as Provider);
}

function noStore(response: JsonResponse): JsonResponse {
    response.headers.set('Cache-Control', 'no-store, private');
    return response;
}

function details(row: IntegrationServer): Record<string, unknown> {
    return (row.details ?? {}) as Record<string, unknown>;
}

async function linked(workspace: Workspace, machine: Machine, capability: Capability): Promise<Linked> {
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const found = await CloudServers.of(machine);
    const integration = found === null ? null : await found[0].related<Integration>('integration');
    abortIf(found === null || integration === null || !CloudServers.capabilities(integration, Server.fromArray(details(found[0]))).includes(capability), 404);

    return [found![0], found![1], integration!];
}

/** call(): an IntegrationFailed becomes a validation error on the field. */
async function call<T>(work: () => Promise<T>, field = 'form'): Promise<T> {
    try {
        return await work();
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ [field]: e.message });
    }
}

function typeProps(type: ServerType, location: string, diskGb: number | null = null): Record<string, unknown> {
    const price = type.priceIn(location);

    return {
        name: type.name,
        label: type.label,
        cores: type.cores,
        memoryGb: type.memoryGb,
        diskGb: diskGb ?? type.diskGb,
        cpu: type.cpu,
        architecture: type.architecture,
        monthly: price?.monthly ?? null,
        hourly: price?.hourly ?? null,
    };
}

function providerName(integration: Integration): string {
    return integration.integrationProvider().name();
}

export const reboot: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const [row, manager, integration] = await linked(workspace, machine, Capability.Power);
    await call(() => manager.reboot(integration, row.server_id));
    await Activity.record(workspace, 'machine.server_reboot', machine.name, machine, req.user<User>(), { provider: providerName(integration) });

    return json({ message: __('Restarting :machine through :provider.', { machine: machine.name, provider: providerName(integration) }) });
};

export const powerCycle: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const [row, manager, integration] = await linked(workspace, machine, Capability.Power);
    let operation = null;
    if (manager.rules().powerCycleSteps) {
        if (await ServerOperations.busy(machine)) {
            throw ValidationException.withMessages({ form: __(BUSY) });
        }
        operation = await ServerOperations.make().powerCycle(row, machine, req.user<User>()!);
    } else {
        await call(() => manager.powerCycle(integration, row.server_id));
    }
    const provider = providerName(integration);
    await Activity.record(workspace, 'machine.server_power_cycle', machine.name, machine, req.user<User>(), { provider });

    return json({
        message:
            operation === null
                ? __('Power cycling :machine through :provider.', { machine: machine.name, provider })
                : __('Power cycling :machine through :provider. It turns off and starts again, which takes a few minutes.', { machine: machine.name, provider }),
        operation: operation === null ? null : await ServerOperations.props(await operation.refresh()),
    });
};

export const types: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const [row, manager, integration] = await linked(workspace, machine, Capability.Resize);
    let server = Server.fromArray(details(row));
    let types: ServerType[];
    let currency: string;
    let current: ServerType | null;

    try {
        const fresh = await manager.server(integration, row.server_id);
        if (fresh !== null) {
            server = fresh;
            await row.forceFill({ details: fresh.toArray(), synced_at: now() }).save();
        }
        if (freely(manager)) {
            return noStore(
                json({
                    server: server.toArray(),
                    sizing: ServerRules.SIZING_CUSTOM,
                    limits: (await manager.sizeLimits(integration, server)).toArray(),
                    current: null,
                    types: [],
                    currency: null,
                    needsPowerOff: false,
                    rules: manager.rules().toArray(),
                    busy: await ServerOperations.busy(machine),
                }),
            );
        }
        types = await manager.resizeTypes(integration, server);
        currency = (await manager.plans(integration)).currency;
        current = (await manager.plans(integration)).type(server.type);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        return json({ error: e.message }, 422);
    }

    return noStore(
        json({
            server: server.toArray(),
            current: current === null ? null : typeProps(current, server.location, manager.rules().resizeDisk === ServerRules.DISK_KEPT ? server.diskGb : null),
            types: types.map((type) => typeProps(type, server.location)),
            currency,
            needsPowerOff: manager.rules().resizeNeedsPowerOff,
            rules: manager.rules().toArray(),
            busy: await ServerOperations.busy(machine),
        }),
    );
};

export const resize: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const [row, manager, integration] = await linked(workspace, machine, Capability.Resize);
    if (freely(manager)) {
        return resizeTo(req, workspace, machine, row, manager, integration);
    }
    const data = await req.validate({ type: ['required', 'string', 'max:40'], grow_disk: ['sometimes', 'boolean'] });
    if (await ServerOperations.busy(machine)) {
        throw ValidationException.withMessages({ type: __(BUSY) });
    }

    const server = Server.fromArray(details(row));
    const allowed = await call(() => manager.resizeTypes(integration, server));
    const type = allowed.find((t) => t.name === data.type) ?? null;
    if (type === null) {
        throw ValidationException.withMessages({ type: __('This server can’t move to that type. Pick another from the list.') });
    }

    const growDisk = manager.rules().resizeDisk === ServerRules.DISK_ALWAYS || boolval(data.grow_disk ?? false);
    const operation = await ServerOperations.make().resize(row, machine, req.user<User>()!, type, growDisk);
    await Activity.record(workspace, 'machine.server_resize', machine.name, machine, req.user<User>(), {
        provider: providerName(integration),
        from: server.typeLabel || server.type,
        to: type.label,
    });

    return json({ operation: await ServerOperations.props(await operation.refresh()) }, 201);
};

// Cores and memory within what the host has, and a disk that only grows.
async function resizeTo(req: Request, workspace: Workspace, machine: Machine, row: IntegrationServer, manager: ManagesServers & SizesFreely, integration: Integration): Promise<JsonResponse> {
    const data = await req.validate({
        cores: ['required', 'integer', 'min:1', 'max:512'],
        memory_gb: ['required', 'numeric', 'min:0.5', 'max:4096'],
        disk_gb: ['required', 'integer', 'min:1', 'max:65536'],
        restart: ['sometimes', 'boolean'],
    });
    if (await ServerOperations.busy(machine)) {
        throw ValidationException.withMessages({ form: __(BUSY) });
    }

    const server = Server.fromArray(details(row));
    const limits = await call(() => manager.sizeLimits(integration, server));
    const size = new ServerSize(Math.trunc(Number(data.cores)), Math.round(Number(data.memory_gb) * 100) / 100, Math.trunc(Number(data.disk_gb)));
    const errors: Record<string, string> = {};
    if (size.cores > limits.maxCores) errors.cores = __('Its host has :count cores, so it can’t have more.', { count: limits.maxCores });
    if (size.memoryGb > limits.maxMemoryGb) errors.memory_gb = __('Its host has :size GB of memory, so it can’t have more.', { size: limits.maxMemoryGb });
    if (size.diskGb < limits.minDiskGb) errors.disk_gb = __('Disks only grow. It has :size GB now.', { size: limits.minDiskGb });
    if (Object.keys(errors).length > 0) {
        throw ValidationException.withMessages(errors);
    }
    if (size.cores === server.cores && Math.abs(size.memoryGb - server.memoryGb) < 0.01 && size.diskGb <= limits.minDiskGb) {
        throw ValidationException.withMessages({ form: __('That’s the size it has now.') });
    }

    const operation = await ServerOperations.make().resizeTo(row, machine, req.user<User>()!, size, boolval(data.restart ?? true));
    await Activity.record(workspace, 'machine.server_resize', machine.name, machine, req.user<User>(), {
        provider: providerName(integration),
        from: ServerSize.of(server).label(),
        to: size.label(),
    });

    return json({ operation: await ServerOperations.props(await operation.refresh()) }, 201);
}

export const snapshots: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const [row, manager, integration] = await linked(workspace, machine, Capability.Snapshots);

    let list;
    try {
        list = await manager.snapshots(integration, row.server_id);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        return json({ error: e.message }, 422);
    }

    return noStore(json({ snapshots: list.map((s) => s.toArray()) }));
};

export const snapshot: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const [row, manager, integration] = await linked(workspace, machine, Capability.Snapshots);
    const data = await req.validate({ name: ['required', 'string', 'max:100'] });
    const name = String(data.name).trim();

    const taken = await call(() => manager.snapshot(integration, row.server_id, name), 'name');
    await Activity.record(workspace, 'machine.snapshot_create', machine.name, machine, req.user<User>(), { provider: providerName(integration), name });

    return json({ snapshot: taken.toArray() }, 201);
};

export const deleteSnapshot: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const id = String(req.routeParameter<string>('snapshot'));
    const [row, manager, integration] = await linked(workspace, machine, Capability.Snapshots);
    const found = (await call(() => manager.snapshots(integration, row.server_id))).find((s) => s.id === id) ?? null;
    abortIf(found === null, 404);
    if (found!.status === 'creating') {
        throw ValidationException.withMessages({ form: __('It’s still being taken. Delete it once it’s ready.') });
    }

    await call(() => manager.deleteSnapshot(integration, found!.id));
    await Activity.record(workspace, 'machine.snapshot_delete', machine.name, machine, req.user<User>(), { provider: providerName(integration), name: found!.name });

    return json({ deleted: found!.id });
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const [row, manager, integration] = await linked(workspace, machine, Capability.DeleteServers);
    const data = await req.validate({ confirm: ['required', 'string'], keep: ['sometimes', 'boolean'] });
    if (String(data.confirm).trim() !== machine.name) {
        throw ValidationException.withMessages({ confirm: __('Type :name to delete its server.', { name: machine.name }) });
    }
    if (await ServerOperations.busy(machine)) {
        throw ValidationException.withMessages({ confirm: __(BUSY) });
    }
    // Keeping the panel's record still deletes the server itself.
    const moving = await MachineMoves.blocksRemoval(machine);
    if (moving !== null) {
        throw ValidationException.withMessages({ confirm: moving });
    }

    const provider = providerName(integration);
    await call(() => manager.delete(integration, row.server_id), 'confirm');
    const keep = boolval(data.keep ?? false);
    await Activity.record(workspace, 'machine.server_delete', machine.name, keep ? machine : null, req.user<User>(), { provider, kept: keep });
    await row.delete();

    if (keep) {
        Inertia.flash('toast', { type: 'success', message: __('Deleted the server at :provider. :machine stays in ServerOS.', { provider, machine: machine.name }) });

        return back();
    }

    const name = machine.name;
    await machine.delete();
    Inertia.flash('toast', { type: 'success', message: __('Deleted :machine and its server at :provider.', { machine: name, provider }) });

    return toRoute('workspace.machines.index', workspace.slug);
};
