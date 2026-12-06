/**
 * App\Http\Controllers\ServiceGroupController (app/Http/Controllers/ServiceGroupController.php):
 * the workspace's service groups, the folders of its Services list: made, renamed, filled,
 * moved inside one another, deleted, and their icons. A group holds services from any of the
 * workspace's machines and its external services.
 *
 *   store        POST   {workspace}/service-groups                #[Audited]
 *   update       PUT    {workspace}/service-groups/{group}        #[Audited]
 *   destroy      DELETE {workspace}/service-groups/{group}        #[Audited]
 *   updateIcon   POST   {workspace}/service-groups/{group}/icon   #[NotAudited]
 *   destroyIcon  DELETE {workspace}/service-groups/{group}/icon   #[NotAudited]
 *
 * `services` lists members as a group stores them (machine:<id>:<key>, external:<id>). With
 * `machine` (a machine's page), they replace only what the group holds on that machine.
 */
import { Gate } from '@/server/auth/gate';
import type { Request } from '@/server/http/Request';
import { Str } from '@/server/laravel/str';
import { ValidationException } from '@/server/laravel/validation';
import { inspectFile } from '@/server/laravel/validation/files';
import { Activity } from '@/server/models/Activity';
import { ExternalService } from '@/server/models/ExternalService';
import { Machine } from '@/server/models/Machine';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { Workspace } from '@/server/models/Workspace';
import { Storage } from '@/server/storage';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { back } from '../redirect';
import { abortIf } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    store: Audited,
    update: Audited,
    destroy: Audited,
    updateIcon: NotAudited('Cosmetic'),
    destroyIcon: NotAudited('Cosmetic'),
};

type Input = { name: string; services: string[]; parent: number | null | undefined; machine: Machine | null };

async function authorizeFor(workspace: Workspace, group: ServiceGroup | null = null): Promise<void> {
    abortIf(group !== null && group.workspace_id !== workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
}

async function validated(req: Request, workspace: Workspace): Promise<Input> {
    const data = await req.validate({
        name: ['required', 'string', 'max:60'],
        services: ['present', 'array', 'max:500'],
        'services.*': ['string', 'max:300'],
        parent: ['sometimes', 'nullable', 'integer'],
        machine: ['sometimes', 'nullable', 'integer'],
    });
    const list = Array.isArray(data.services) ? data.services : Object.values(data.services as Record<string, unknown>);
    const services = [...new Set(list.map(String))];
    const parent = !('parent' in data) ? undefined : data.parent === null || data.parent === undefined ? null : Number(data.parent);

    let machine: Machine | null = null;
    if (data.machine !== undefined && data.machine !== null) {
        machine = await Machine.query().where('workspace_id', workspace.id).whereKey(Number(data.machine)).first();
        if (machine === null) throw ValidationException.withMessages({ machine: 'Choose a machine in this workspace.' });
    }
    await checkMembers(workspace, services, machine);

    return { name: String(data.name).trim(), services, parent, machine };
}

/** Every member names one of the workspace's machines (with `machine`, that one) or external services. */
async function checkMembers(workspace: Workspace, services: string[], machine: Machine | null): Promise<void> {
    const parsed = services.map((member) => ServiceGroup.parse(member));
    const machineIds = new Set((await workspace.machines().get()).map((m) => m.id));
    const externalIds = new Set((await ExternalService.query().where('workspace_id', workspace.id).get()).map((s) => s.id));
    const ok = parsed.every((member) => {
        if (member === null || member.type === 'group') return false;
        if (member.type === 'external') return machine === null && externalIds.has(member.id);

        return machine === null ? machineIds.has(member.machineId) : member.machineId === machine.id;
    });
    if (!ok) throw ValidationException.withMessages({ services: 'Choose services from this workspace.' });
}

/** The group to put this one inside: one of the workspace's, and not the group itself or a group inside it. */
async function parentFor(workspace: Workspace, group: ServiceGroup | null, parent: number | null | undefined): Promise<ServiceGroup | null | undefined> {
    if (parent === undefined || parent === null) return parent;
    const groups = await ServiceGroup.of(workspace);
    const found = groups.find((g) => g.id === parent);
    if (!found) throw ValidationException.withMessages({ parent: 'Choose a group in this workspace.' });
    if (group !== null && !ServiceGroup.canNest(groups, group.id, found.id)) {
        throw ValidationException.withMessages({ parent: 'A group can’t go inside itself or a group inside it.' });
    }
    return found;
}

const sorted = (list: string[]): string => JSON.stringify([...list].sort());

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await authorizeFor(workspace);

    const data = await validated(req, workspace);
    const parent = await parentFor(workspace, null, data.parent);
    const group = await ServiceGroup.put(workspace, new ServiceGroup(), data.name, data.services, parent, data.machine?.id);
    await Activity.record(workspace, 'service_group.create', group.name, data.machine, null, { services: data.services.length });

    return back();
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const group = req.routeParameter<ServiceGroup>('group');
    await authorizeFor(workspace, group);

    const groups = await ServiceGroup.of(workspace);
    const before = { name: group.name, services: group.memberServices(), parent: ServiceGroup.parentOf(groups, group.id) };
    const data = await validated(req, workspace);
    const parent = await parentFor(workspace, group, data.parent);
    await ServiceGroup.put(workspace, group, data.name, data.services, parent, data.machine?.id);

    const renamed = before.name !== group.name;
    const moved = sorted(before.services) !== sorted(group.memberServices());
    const nested = parent !== undefined && (parent?.id ?? null) !== before.parent;
    if (renamed || moved || nested) {
        await Activity.record(workspace, 'service_group.update', group.name, data.machine, null, Object.fromEntries(Object.entries({
            from: renamed ? before.name : null,
            services: moved ? group.memberServices().length : null,
            inside: nested ? (parent?.name ?? '') : null,
        }).filter(([, v]) => v !== null)));
    } else {
        AuditContext.nothingChanged();
    }

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const group = req.routeParameter<ServiceGroup>('group');
    await authorizeFor(workspace, group);

    if (group.icon_path !== null) {
        await Storage.disk('public').delete(group.icon_path);
    }
    await ServiceGroup.remove(group);
    await Activity.record(workspace, 'service_group.delete', group.name);

    return back();
};

export const updateIcon: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const group = req.routeParameter<ServiceGroup>('group');
    await authorizeFor(workspace, group);
    await req.validate({ icon: ['required', 'image', 'mimes:png,jpg,jpeg,webp,gif', 'max:2048', 'dimensions:max_width=4000,max_height=4000'] });

    const previous = group.icon_path;
    const file = req.file('icon')!;
    // UploadedFile::store(dir, 'public'): Str::random(40) plus the extension guessed from the content.
    const extension = (await inspectFile(file)).extension;
    const path = await Storage.disk('public').putFileAs(ServiceGroup.iconDirectory(workspace.id), file, Str.random(40) + (extension ? `.${extension}` : ''));
    await group.forceFill({ icon_path: path }).save();
    if (previous !== null) {
        await Storage.disk('public').delete(previous);
    }

    return back();
};

export const destroyIcon: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const group = req.routeParameter<ServiceGroup>('group');
    await authorizeFor(workspace, group);

    if (group.icon_path !== null) {
        await Storage.disk('public').delete(group.icon_path);
        await group.forceFill({ icon_path: null }).save();
    }

    return back();
};
