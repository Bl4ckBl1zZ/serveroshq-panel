/**
 * App\Http\Controllers\CloudServerController (app/Http/Controllers/CloudServerController.php):
 * making a server in a connected cloud account, following it, and the regions ServerOS
 * looks in.
 *
 *   options    GET   {workspace}/integrations/{integration}/server-options             workspace.integrations.servers.options
 *   regions    PUT   {workspace}/integrations/{integration}/regions                    workspace.integrations.servers.regions
 *   store      POST  {workspace}/integrations/{integration}/servers                    workspace.integrations.servers.store
 *   operation  GET   {workspace}/integrations/{integration}/operations/{operation}     workspace.integrations.operations.show
 */
import { isIPv4 } from 'node:net';
import { Gate } from '@/server/auth/gate';
import { __, transChoice } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import type { Integration } from '@/server/models/Integration';
import type { IntegrationOperation } from '@/server/models/IntegrationOperation';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Capability } from '@/server/support/Integrations/Capability';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import '@/server/support/Integrations/IntegrationProviders';
import { filterList, withoutNulls } from '@/server/support/Integrations/php';
import { choosesRegions } from '@/server/support/Integrations/Servers/ChoosesRegions';
import { CloudRegions } from '@/server/support/Integrations/Servers/CloudRegions';
import { CloudServers } from '@/server/support/Integrations/Servers/CloudServers';
import type { ManagesServers } from '@/server/support/Integrations/Servers/ManagesServers';
import { NewServer } from '@/server/support/Integrations/Servers/NewServer';
import { ServerOperations } from '@/server/support/Integrations/Servers/ServerOperations';
import { ServerRules } from '@/server/support/Integrations/Servers/ServerRules';
import { ServerSize } from '@/server/support/Integrations/Servers/ServerSize';
import { Inertia } from '../inertia';
import type { Request } from '../Request';
import { back } from '../redirect';
import { abort, abortUnless, json, type JsonResponse } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, regions: Audited };

const NAME_RULE = ['required', 'string', 'max:63', 'regex:/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i'];
const SSH_KEY = /^(?:ssh-(?:rsa|ed25519|dss)|ecdsa-sha2-nistp\d+|sk-[a-z0-9-]+@openssh\.com) [A-Za-z0-9+/=]+(?: .*)?$/;

/** array_filter() on the errors: only the fields that have one. */
const errorsOf = (errors: Record<string, string | null>): Record<string, string> => withoutNulls(errors) as Record<string, string>;

export const options: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    abortUnless(integration.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const manager = CloudServers.manager(integration) ?? abort(404);

    try {
        return json({ ...(await manager.plans(integration)).toArray(), rules: manager.rules().toArray() }).header('Cache-Control', 'no-store, private');
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        return json({ error: e.message }, 422);
    }
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    abortUnless(integration.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const manager = CloudServers.manager(integration);
    abortUnless(manager !== null && integration.integrationProvider().can(Capability.CreateServers), 404);
    if (manager === null) return;
    const operations = ServerOperations.make();
    if (manager.rules().sizing === ServerRules.SIZING_CUSTOM) {
        return storeSized(req, workspace, integration, manager, operations);
    }

    const data = await req.validate(
        {
            name: NAME_RULE,
            location: ['required', 'string', 'max:40'],
            type: ['required', 'string', 'max:40'],
            image: ['required', 'string', 'max:80'],
            keys: ['sometimes', 'array', 'max:20'],
            'keys.*': ['string', 'max:200'],
        },
        { 'name.regex': __('Use letters, numbers and dashes, like web-3.') },
    );

    let plans;
    try {
        plans = await manager.plans(integration);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ form: e.message });
    }
    const type = plans.type(String(data.type));
    const image = plans.image(String(data.image), type?.architecture ?? null);
    const location = plans.location(String(data.location));
    const keys = plans.keys.map((k) => k.toArray().id);
    const given = Object.values((data.keys ?? []) as Record<string, string>);
    const errors = errorsOf({
        location: location === null ? __('Pick a location from the list.') : null,
        type: type === null || !type.locations.includes(String(data.location)) ? __('That server type can’t be made in this location. Pick another.') : null,
        image: image === null || (type !== null && image.architecture !== type.architecture) ? __('That system doesn’t run on this server type. Pick another.') : null,
        keys: given.some((key) => !keys.includes(key)) ? __('One of the SSH keys isn’t in this project any more.') : null,
    });
    if (Object.keys(errors).length > 0) {
        throw ValidationException.withMessages(errors);
    }

    const user = req.user<User>()!;
    const name = String(data.name).toLowerCase();
    let operation: IntegrationOperation;
    try {
        operation = await operations.create(
            integration,
            user,
            new NewServer({
                name,
                location: String(data.location),
                type: String(data.type),
                image: String(data.image),
                keys: given,
            }),
        );
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ form: e.message });
    }

    await Activity.record(workspace, 'machine.server_create', name, null, user, {
        provider: integration.integrationProvider().name(),
        account: integration.label,
        type: type!.label,
        location: location!.city,
    });

    return json({ operation: await ServerOperations.props(operation) }, 201);
};

/** A server sized by hand from a template (Proxmox): the template says where it's made and its smallest disk. */
async function storeSized(req: Request, workspace: Workspace, integration: Integration, manager: ManagesServers, operations: ServerOperations): Promise<JsonResponse> {
    const data = await req.validate(
        {
            name: NAME_RULE,
            image: ['required', 'string', 'max:80'],
            cores: ['required', 'integer', 'min:1', 'max:512'],
            memory_gb: ['required', 'numeric', 'min:0.5', 'max:4096'],
            disk_gb: ['required', 'integer', 'min:1', 'max:65536'],
            user: ['nullable', 'string', 'max:32', 'regex:/^[a-z_][a-z0-9_-]*$/'],
            ssh_keys: ['nullable', 'string', 'max:16000'],
            address: ['nullable', 'string', 'max:18', 'regex:/^(\\d{1,3}\\.){3}\\d{1,3}\\/\\d{1,2}$/'],
            gateway: ['nullable', 'required_with:address', 'ip'],
        },
        {
            'name.regex': __('Use letters, numbers and dashes, like web-3.'),
            'user.regex': __('Use lowercase letters, numbers, dashes and underscores, like deploy.'),
            'address.regex': __('Use an IPv4 address with its prefix, like 192.168.1.50/24.'),
        },
    );

    const keys = filterList(String(data.ssh_keys ?? '').split(/\r\n|[\n\v\f\r\x85\u2028\u2029]/).map((line) => line.trim()));
    const badKey = keys.find((key) => !SSH_KEY.test(key)) ?? null;
    const address = (data.address ?? null) as string | null;
    const prefix = address === null ? null : Math.trunc(Number.parseInt(address.split('/')[1] ?? '0', 10) || 0);

    let image;
    try {
        image = (await manager.plans(integration)).image(String(data.image));
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ form: e.message });
    }
    if (image === null || image.location === null) {
        throw ValidationException.withMessages({ image: __('Pick a template from the list.') });
    }
    const gateway = (data.gateway ?? null) as string | null;
    const errors = errorsOf({
        disk_gb: image.size !== null && Math.trunc(Number(data.disk_gb)) < image.size.diskGb ? __('The template’s disk is :size GB, so it can’t be smaller.', { size: image.size.diskGb }) : null,
        ssh_keys: badKey !== null ? __('Each line needs one public key, like ssh-ed25519 AAAA… you@laptop.') : null,
        address: address !== null && (!isIPv4(address.split('/')[0]) || prefix! < 1 || prefix! > 32) ? __('Use an IPv4 address with its prefix, like 192.168.1.50/24.') : null,
        gateway: gateway !== null && !isIPv4(gateway) ? __('Use an IPv4 address, like 192.168.1.1.') : null,
    });
    if (Object.keys(errors).length > 0) {
        throw ValidationException.withMessages(errors);
    }

    const size = new ServerSize(Math.trunc(Number(data.cores)), Math.round(Number(data.memory_gb) * 100) / 100, Math.trunc(Number(data.disk_gb)));
    const name = String(data.name).toLowerCase();
    const user = req.user<User>()!;
    let operation: IntegrationOperation;
    try {
        operation = await operations.create(
            integration,
            user,
            new NewServer({
                name,
                location: image.location,
                type: '',
                image: image.id,
                size,
                user: typeof data.user === 'string' && data.user !== '' && data.user !== '0' ? data.user : null,
                publicKeys: keys,
                address,
                gateway: address === null ? null : gateway,
            }),
        );
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ form: e.message });
    }

    await Activity.record(workspace, 'machine.server_create', name, null, user, {
        provider: integration.integrationProvider().name(),
        account: integration.label,
        type: size.label(),
        location: image.location,
        template: image.label,
    });

    return json({ operation: await ServerOperations.props(operation) }, 201);
}

export const operation: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    const op = req.routeParameter<IntegrationOperation>('operation');
    abortUnless(integration.workspace_id === workspace.id && op.integration_id === integration.id, 404);
    await Gate.authorize('manageMachines', workspace);
    await ServerOperations.expireLost();

    return json({ operation: await ServerOperations.props(await op.refresh()) }).header('Cache-Control', 'no-store, private');
};

/** The regions ServerOS lists servers in and makes them in, for providers that choose regions. */
export const regions: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    abortUnless(integration.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const provider = integration.integrationProvider();
    abortUnless(choosesRegions(provider), 404);
    if (!choosesRegions(provider)) return;
    const data = await req.validate({ regions: ['required', 'array', 'min:1', 'max:50'], 'regions.*': ['string', 'max:40'] });
    const wanted = Object.values(data.regions as Record<string, unknown>).map(String);

    let available: string[];
    try {
        available = (await provider.regions(integration)).map((region) => region.name);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        throw ValidationException.withMessages({ regions: e.message });
    }
    if (wanted.some((region) => !available.includes(region))) {
        throw ValidationException.withMessages({ regions: __('Pick regions from the list.') });
    }
    const before = provider.chosenRegions(integration);
    const fallback = provider.defaultRegion(integration);
    const picked = [...new Set([fallback, ...wanted])];
    const stuck = await CloudRegions.linkedIn(
        integration,
        before.filter((region) => !picked.includes(region)),
    );
    const stuckRegions = Object.keys(stuck);
    if (stuckRegions.length > 0) {
        const region = stuckRegions[0];
        throw ValidationException.withMessages({
            regions: transChoice('Keep :region: :machines is linked to a server there.|Keep :region: :machines are linked to servers there.', stuck[region].length, { region, machines: stuck[region].join(', ') }),
        });
    }

    await integration.forceFill({ settings: { ...(integration.settings ?? {}), regions: picked.filter((region) => region !== fallback) } }).save();
    const after = provider.chosenRegions(integration);
    if (JSON.stringify(after) === JSON.stringify(before)) {
        AuditContext.nothingChanged();
        return back();
    }
    await Activity.record(workspace, 'integration.regions', integration.label, null, req.user<User>(), {
        provider: provider.name(),
        regions: after.join(', '),
    });
    try {
        await CloudServers.make().sync(integration);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
    }
    Inertia.flash('toast', {
        type: 'success',
        message: transChoice('Saved. ServerOS looks for servers in :count region.|Saved. ServerOS looks for servers in :count regions.', after.length, { count: after.length }),
    });

    return back();
};
