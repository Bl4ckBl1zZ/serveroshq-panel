/**
 * App\Http\Controllers\ServiceGroupController (app/Http/Controllers/ServiceGroupController.php):
 * a machine's service groups: made, renamed, filled, deleted, and their icons.
 *
 *   store        POST   {workspace}/machines/{machine}/service-groups                #[Audited]
 *   update       PUT    {workspace}/machines/{machine}/service-groups/{group}        #[Audited]
 *   destroy      DELETE {workspace}/machines/{machine}/service-groups/{group}        #[Audited]
 *   updateIcon   POST   {workspace}/machines/{machine}/service-groups/{group}/icon   #[NotAudited]
 *   destroyIcon  DELETE {workspace}/machines/{machine}/service-groups/{group}/icon   #[NotAudited]
 */
import { Gate } from '@/server/auth/gate';
import type { Request } from '@/server/http/Request';
import { Str } from '@/server/laravel/str';
import { inspectFile } from '@/server/laravel/validation/files';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { ServiceGroup } from '@/server/models/ServiceGroup';
import type { Workspace } from '@/server/models/Workspace';
import { Storage } from '@/server/storage';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { back } from '../redirect';
import { abortIf, abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    store: Audited,
    update: Audited,
    destroy: Audited,
    updateIcon: NotAudited('Cosmetic'),
    destroyIcon: NotAudited('Cosmetic'),
};

async function authorizeFor(workspace: Workspace, machine: Machine, group: ServiceGroup | null = null): Promise<void> {
    abortUnless(machine.workspace_id === workspace.id, 404);
    abortIf(group !== null && group.machine_id !== machine.id, 404);
    await Gate.authorize('manageMachines', workspace);
}

async function validated(req: Request): Promise<{ name: string; services: string[] }> {
    const data = await req.validate({
        name: ['required', 'string', 'max:60'],
        services: ['present', 'array', 'max:500'],
        'services.*': ['string', 'max:200'],
    });
    const services = Array.isArray(data.services) ? data.services : Object.values(data.services as Record<string, unknown>);

    return { name: String(data.name).trim(), services: [...new Set(services.map(String))] };
}

const sorted = (list: string[]): string => JSON.stringify([...list].sort());

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    await authorizeFor(workspace, machine);

    const data = await validated(req);
    const group = await ServiceGroup.put(machine, new ServiceGroup(), data.name, data.services);
    await Activity.record(workspace, 'service_group.create', group.name, machine, null, { services: data.services.length });

    return back();
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const group = req.routeParameter<ServiceGroup>('group');
    await authorizeFor(workspace, machine, group);

    const before = { name: group.name, services: [...(group.services ?? [])] };
    const data = await validated(req);
    await ServiceGroup.put(machine, group, data.name, data.services);

    const renamed = before.name !== group.name;
    const moved = sorted(before.services) !== sorted(data.services);
    if (renamed || moved) {
        await Activity.record(workspace, 'service_group.update', group.name, machine, null, Object.fromEntries(Object.entries({
            from: renamed ? before.name : null,
            services: moved ? data.services.length : null,
        }).filter(([, v]) => v !== null)));
    } else {
        AuditContext.nothingChanged();
    }

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const group = req.routeParameter<ServiceGroup>('group');
    await authorizeFor(workspace, machine, group);

    if (group.icon_path !== null) {
        await Storage.disk('public').delete(group.icon_path);
    }
    await group.delete();
    await Activity.record(workspace, 'service_group.delete', group.name, machine);

    return back();
};

export const updateIcon: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const group = req.routeParameter<ServiceGroup>('group');
    await authorizeFor(workspace, machine, group);
    await req.validate({ icon: ['required', 'image', 'mimes:png,jpg,jpeg,webp,gif', 'max:2048', 'dimensions:max_width=4000,max_height=4000'] });

    const previous = group.icon_path;
    const file = req.file('icon')!;
    // UploadedFile::store(dir, 'public'): Str::random(40) plus the extension guessed from the content.
    const extension = (await inspectFile(file)).extension;
    const path = await Storage.disk('public').putFileAs(`service-icons/${machine.id}`, file, Str.random(40) + (extension ? `.${extension}` : ''));
    await group.forceFill({ icon_path: path }).save();
    if (previous !== null) {
        await Storage.disk('public').delete(previous);
    }

    return back();
};

export const destroyIcon: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const group = req.routeParameter<ServiceGroup>('group');
    await authorizeFor(workspace, machine, group);

    if (group.icon_path !== null) {
        await Storage.disk('public').delete(group.icon_path);
        await group.forceFill({ icon_path: null }).save();
    }

    return back();
};
