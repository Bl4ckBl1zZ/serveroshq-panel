/**
 * App\Http\Controllers\MachineSshAccessController (app/Http/Controllers/MachineSshAccessController.php):
 * giving people SSH access to a machine with their own key, asking for it, and taking it away.
 *
 *   store       POST   {workspace}/machines/{machine}/access                    workspace.machines.access.store        #[Audited]
 *   destroyAll  DELETE {workspace}/machines/{machine}/access                    workspace.machines.access.destroy-all  #[Audited]
 *   request     POST   {workspace}/machines/{machine}/access/request            workspace.machines.access.request      #[Audited]
 *   show        GET    {workspace}/machines/{machine}/access/{access}           workspace.machines.access.show         (workspace/SshAccessApproval)
 *   destroy     DELETE {workspace}/machines/{machine}/access/{access}           workspace.machines.access.destroy      #[Audited]
 *   approve     POST   {workspace}/machines/{machine}/access/{access}/approve   workspace.machines.access.approve      #[Audited]
 *   decline     POST   {workspace}/machines/{machine}/access/{access}/decline   workspace.machines.access.decline      #[Audited]
 *   retry       POST   {workspace}/machines/{machine}/access/{access}/retry     workspace.machines.access.retry        #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { now } from '@/server/laravel/clock';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { MachineSshAccess } from '@/server/models/MachineSshAccess';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { SshAccess, type ParsedKey } from '@/server/support/Machines/SshAccess';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import type { Request } from '../Request';
import { inertia, Inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

type Bag = Record<string, unknown>;

export const audit: ControllerAudit = {
    store: Audited,
    request: Audited,
    approve: Audited,
    decline: Audited,
    retry: Audited,
    destroy: Audited,
    destroyAll: Audited,
};

const blank = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
const filled = (v: unknown): boolean => !blank(v);

function currentUser(req: Request): User {
    const user = req.user<User>();
    abortUnless(user instanceof User, 403);

    return user as User;
}

function guard(workspace: Workspace, machine: Machine, access: MachineSshAccess): void {
    abortUnless(machine.workspace_id === workspace.id && access.machine_id === machine.id && access.workspace_id === workspace.id, 404);
}

/**
 * The key as it goes into authorized_keys: its own comment, or the
 * person's email so it can be told apart on the machine.
 */
function keyColumns(key: ParsedKey, email: string, login: string): Bag {
    return {
        public_key: `${key.type} ${key.body} ${key.comment ?? email.replace(/[^\x21-\x7E]/g, '')}`,
        key_type: key.type,
        fingerprint: key.fingerprint,
        key_comment: key.comment,
        login,
    };
}

async function create(workspace: Workspace, machine: Machine, user: User | null, email: string, name: string | null, login: string, key: ParsedKey | null, columns: Bag): Promise<MachineSshAccess> {
    const access = new MachineSshAccess();
    await access
        .forceFill({
            workspace_id: workspace.id,
            machine_id: machine.id,
            user_id: user?.id ?? null,
            email,
            name: name !== null && name.trim() !== '' ? name.trim() : null,
            external: user === null,
            login,
            ...(key === null ? {} : keyColumns(key, email, login)),
            ...columns,
        })
        .save();
    access.setRelation('machine', machine);
    access.setRelation('workspace', workspace);
    access.setRelation('user', user);

    return access;
}

async function sendOrFail(access: MachineSshAccess, actor: User): Promise<void> {
    try {
        await SshAccess.make().add(access, actor);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        await access.forceFill({ state: MachineSshAccess.FAILED, error: e.message }).save();
    }
}

async function takeOff(access: MachineSshAccess, user: User): Promise<void> {
    if (access.state !== MachineSshAccess.ACTIVE) {
        await access.forceFill({ state: MachineSshAccess.REMOVED, removed_by_id: user.id, removed_at: now() }).save();

        return;
    }

    try {
        await SshAccess.make().remove(access, user);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        throw ValidationException.withMessages({ access: e.message });
    }
    await access.forceFill({ removed_by_id: user.id }).save();
}

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMembers', workspace);
    const data = await req.validate({
        people: ['required', 'array', 'min:1', 'max:20'],
        'people.*.userId': ['nullable', 'integer'],
        'people.*.email': ['nullable', 'email:rfc', 'max:255'],
        'people.*.name': ['nullable', 'string', 'max:120'],
        'people.*.key': ['nullable', 'string', 'max:16000'],
        login: ['required', Rule.in([...MachineSshAccess.LOGINS])],
        expiresInDays: ['nullable', 'integer', Rule.in(SshAccess.EXPIRY_DAYS)],
    });
    const giver = currentUser(req);
    const login = String(data.login);

    const members = await workspace.members().get();
    const byId = new Map(members.map((m) => [m.id, m]));
    const byEmail = new Map(members.map((m) => [m.email.toLowerCase(), m]));

    const chosen: { user: User | null; email: string; name: string | null; key: ParsedKey | null }[] = [];
    const errors: Record<string, string> = {};
    const seen = new Set<string>();
    const people = (Array.isArray(data.people) ? data.people : Object.values(data.people as Bag)) as Bag[];
    for (const [i, person] of people.entries()) {
        const hasId = person.userId !== null && person.userId !== undefined;
        const hasEmail = person.email !== null && person.email !== undefined;
        const user = hasId ? (byId.get(Number.parseInt(String(person.userId), 10)) ?? null) : hasEmail ? (byEmail.get(String(person.email).toLowerCase()) ?? null) : null;
        if (hasId && user === null) {
            errors[`people.${i}.userId`] = 'They aren’t in this workspace any more.';
            continue;
        }
        if (user === null && blank(person.email)) {
            errors[`people.${i}.email`] = 'Add their email.';
            continue;
        }

        let key: ParsedKey | null = null;
        if (filled(person.key)) {
            key = SshAccess.parseKey(String(person.key));
            if (key === null) {
                errors[`people.${i}.key`] = 'That isn’t a public key ServerOS can add. Paste one line from a .pub file, like ~/.ssh/id_ed25519.pub.';
                continue;
            }
            if (seen.has(key.fingerprint) || (await SshAccess.taken(machine, key.fingerprint, login))) {
                errors[`people.${i}.key`] = `That key already has access to ${machine.name}.`;
                continue;
            }
            seen.add(key.fingerprint);
        } else if (user === null) {
            errors[`people.${i}.key`] = 'Paste their public key. People outside the workspace can’t add their own.';
            continue;
        }
        chosen.push({
            user,
            email: user?.email ?? String(person.email).toLowerCase(),
            name: user?.name ?? (person.name === undefined || person.name === null ? null : String(person.name)),
            key,
        });
    }

    const external = chosen.some((p) => p.user === null);
    if (external && (data.expiresInDays === undefined || data.expiresInDays === null)) {
        errors.expiresInDays = 'Pick when their access ends.';
    }
    if (Object.keys(errors).length > 0) {
        throw ValidationException.withMessages(errors);
    }
    if (chosen.some((p) => p.key !== null)) {
        const reason = await DaemonJobQueue.make().unavailable(machine, SshAccess.KIND);
        if (reason !== null) {
            throw ValidationException.withMessages({ access: reason });
        }
    }

    let added = 0;
    for (const person of chosen) {
        const user = person.user;
        if (
            person.key === null &&
            user !== null &&
            (await MachineSshAccess.query().where('machine_id', machine.id).where('user_id', user.id).where('state', MachineSshAccess.WAITING_KEY).exists())
        ) {
            continue;
        }

        const access = await create(workspace, machine, user, person.email, person.name, login, person.key, {
            state: person.key === null ? MachineSshAccess.WAITING_KEY : MachineSshAccess.ADDING,
            decided_by_id: giver.id,
            decided_at: now(),
            expires_at: user === null ? now().addDays(Number.parseInt(String(data.expiresInDays), 10)) : null,
        });
        if (person.key !== null) {
            await sendOrFail(access, giver);
        }
        await Activity.record(
            workspace,
            'machine.ssh_access.give',
            await access.personName(),
            machine,
            null,
            SshAccess.meta(access, {
                expires: access.expires_at?.toDateString() ?? null,
                waiting_key: person.key === null ? true : null,
            }),
        );
        if (user !== null) {
            await SshAccess.notify(user, access, person.key === null ? 'waiting_key' : 'given', giver);
        }
        added++;
    }

    Inertia.flash('toast', { type: 'success', message: added === 1 ? `Gave 1 person access to ${machine.name}.` : `Gave ${added} people access to ${machine.name}.` });

    return back();
};

/** Ask for access with your own key, or add your key to access someone gave you. */
export const request: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    const data = await req.validate({
        key: ['required', 'string', 'max:16000'],
        note: ['nullable', 'string', 'max:300'],
        login: ['sometimes', Rule.in([...MachineSshAccess.LOGINS])],
    });
    const user = currentUser(req);
    const login = String(data.login ?? MachineSshAccess.LOGINS[0]);

    const key = SshAccess.parseKey(String(data.key));
    if (key === null) {
        throw ValidationException.withMessages({ key: 'That isn’t a public key ServerOS can add. Paste one line from a .pub file, like ~/.ssh/id_ed25519.pub.' });
    }
    if (await SshAccess.taken(machine, key.fingerprint, login)) {
        throw ValidationException.withMessages({ key: `That key already has access to ${machine.name}.` });
    }

    const waiting = await MachineSshAccess.query().where('machine_id', machine.id).where('user_id', user.id).where('state', MachineSshAccess.WAITING_KEY).first();
    const canApprove = await SshAccess.canApprove(workspace, user);

    if (waiting !== null || canApprove) {
        const reason = await DaemonJobQueue.make().unavailable(machine, SshAccess.KIND);
        if (reason !== null) {
            throw ValidationException.withMessages({ key: reason });
        }
        const access =
            waiting ??
            (await create(workspace, machine, user, user.email, user.name, login, null, {
                state: MachineSshAccess.ADDING,
                decided_by_id: user.id,
                decided_at: now(),
            }));
        await access.forceFill(keyColumns(key, user.email, login)).save();
        await sendOrFail(access, user);
        await Activity.record(
            workspace,
            waiting !== null ? 'machine.ssh_access.key' : 'machine.ssh_access.give',
            waiting !== null ? machine.name : await access.personName(),
            machine,
            null,
            SshAccess.meta(access),
        );
        Inertia.flash('toast', { type: 'success', message: `Adding your key to ${machine.name}.` });

        return back();
    }

    if (await MachineSshAccess.query().where('machine_id', machine.id).where('user_id', user.id).where('state', MachineSshAccess.REQUESTED).exists()) {
        throw ValidationException.withMessages({ key: 'You already asked for access here. An owner or admin will look at it.' });
    }

    const access = await create(workspace, machine, user, user.email, user.name, login, key, {
        state: MachineSshAccess.REQUESTED,
        requested_at: now(),
        note: filled(data.note) ? String(data.note).trim() : null,
    });
    await Activity.record(workspace, 'machine.ssh_access.request', machine.name, machine, null, SshAccess.meta(access));
    await SshAccess.notify(await SshAccess.approvers(workspace), access, 'requested', user);
    Inertia.flash('toast', { type: 'success', message: 'Asked. Owners and admins get an email to approve it.' });

    return back();
};

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const access = req.routeParameter<MachineSshAccess>('access');
    guard(workspace, machine, access);
    const user = currentUser(req);
    const canDecide = await SshAccess.canApprove(workspace, user);
    abortUnless(canDecide || access.belongsToPerson(user), 403);
    const person = await access.related<User | null>('user');
    const decidedBy = await access.related<User | null>('decidedBy');

    return inertia('workspace/SshAccessApproval', {
        workspace: { name: workspace.name, slug: workspace.slug },
        machine: { id: machine.id, name: machine.name, provider: machine.provider, iconUrl: machine.iconUrl() },
        access: {
            id: access.id,
            state: access.state,
            name: await access.personName(),
            email: await access.personEmail(),
            avatar: person?.avatar ?? null,
            external: access.isExternal(),
            mine: access.belongsToPerson(user),
            login: access.login,
            keyType: SshAccess.typeLabel(access.key_type),
            fingerprint: access.fingerprint,
            comment: access.key_comment,
            note: access.note,
            requestedAt: access.requested_at?.toIso8601String() ?? null,
            expiresAt: access.expires_at?.toIso8601String() ?? null,
            decidedBy: decidedBy?.name ?? null,
            decidedAt: access.decided_at?.toIso8601String() ?? null,
            error: access.error,
        },
        viewer: { email: user.email },
        canDecide,
        accessUrl: await SshAccess.tabUrl(machine),
    });
};

export const approve: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const access = req.routeParameter<MachineSshAccess>('access');
    guard(workspace, machine, access);
    await Gate.authorize('manageMembers', workspace);
    const user = currentUser(req);
    if (access.state !== MachineSshAccess.REQUESTED) {
        throw ValidationException.withMessages({ access: 'This request has already been answered.' });
    }

    try {
        await SshAccess.make().add(access, user);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        throw ValidationException.withMessages({ access: e.message });
    }
    await access.forceFill({ decided_by_id: user.id, decided_at: now() }).save();
    await Activity.record(workspace, 'machine.ssh_access.approve', await access.personName(), machine, null, SshAccess.meta(access));
    const person = await access.related<User | null>('user');
    if (person !== null) {
        await SshAccess.notify(person, access, 'approved', user);
    }
    Inertia.flash('toast', { type: 'success', message: `Approved. Adding ${await access.personName()}’s key to ${machine.name}.` });

    return back();
};

export const decline: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const access = req.routeParameter<MachineSshAccess>('access');
    guard(workspace, machine, access);
    await Gate.authorize('manageMembers', workspace);
    const user = currentUser(req);
    if (access.state !== MachineSshAccess.REQUESTED) {
        throw ValidationException.withMessages({ access: 'This request has already been answered.' });
    }

    await access.forceFill({ state: MachineSshAccess.DECLINED, decided_by_id: user.id, decided_at: now() }).save();
    await Activity.record(workspace, 'machine.ssh_access.decline', await access.personName(), machine, null, SshAccess.meta(access));
    const person = await access.related<User | null>('user');
    if (person !== null) {
        await SshAccess.notify(person, access, 'declined', user);
    }
    Inertia.flash('toast', { type: 'success', message: 'Turned down. Nothing changed on ' + machine.name + '.' });

    return back();
};

export const retry: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const access = req.routeParameter<MachineSshAccess>('access');
    guard(workspace, machine, access);
    const user = currentUser(req);
    abortUnless((await SshAccess.canApprove(workspace, user)) || access.belongsToPerson(user), 403);
    if (access.state !== MachineSshAccess.FAILED) {
        throw ValidationException.withMessages({ access: 'Only a key that couldn’t be added can be tried again.' });
    }

    try {
        await SshAccess.make().add(access, user);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        throw ValidationException.withMessages({ access: e.message });
    }
    await Activity.record(workspace, 'machine.ssh_access.retry', await access.personName(), machine, null, SshAccess.meta(access));
    Inertia.flash('toast', { type: 'success', message: `Trying again on ${machine.name}.` });

    return back();
};

/** Take someone's key off, or withdraw a request that hasn't been answered. */
export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    const access = req.routeParameter<MachineSshAccess>('access');
    guard(workspace, machine, access);
    const user = currentUser(req);
    abortUnless((await SshAccess.canApprove(workspace, user)) || access.belongsToPerson(user), 403);
    if (![MachineSshAccess.ACTIVE, MachineSshAccess.REQUESTED, MachineSshAccess.WAITING_KEY, MachineSshAccess.FAILED].includes(access.state)) {
        throw ValidationException.withMessages({ access: `${machine.name} is still working on this key. Try again in a moment.` });
    }

    const withdrawn = access.state === MachineSshAccess.REQUESTED && access.belongsToPerson(user);
    await takeOff(access, user);
    await Activity.record(
        workspace,
        withdrawn ? 'machine.ssh_access.withdraw' : 'machine.ssh_access.revoke',
        withdrawn ? machine.name : await access.personName(),
        machine,
        null,
        SshAccess.meta(access),
    );
    const message = withdrawn
        ? 'Withdrew your request.'
        : access.state === MachineSshAccess.REMOVING
          ? `Taking ${await access.personName()}’s key off ${machine.name}.`
          : `Removed ${await access.personName()}.`;
    Inertia.flash('toast', { type: 'success', message });

    return back();
};

export const destroyAll: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const machine = req.routeParameter<Machine>('machine');
    abortUnless(machine.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMembers', workspace);
    const user = currentUser(req);

    const rows = await MachineSshAccess.query()
        .where('machine_id', machine.id)
        .whereIn('state', [MachineSshAccess.ACTIVE, MachineSshAccess.REQUESTED, MachineSshAccess.WAITING_KEY, MachineSshAccess.FAILED])
        .get();
    if (rows.length === 0) {
        throw ValidationException.withMessages({ access: `Nobody has access to ${machine.name} through ServerOS.` });
    }

    if (rows.some((access) => access.state === MachineSshAccess.ACTIVE)) {
        const reason = await DaemonJobQueue.make().unavailable(machine, SshAccess.KIND);
        if (reason !== null) {
            throw ValidationException.withMessages({ access: reason });
        }
    }

    let handled = 0;
    try {
        for (const access of rows) {
            access.setRelation('machine', machine);
            await takeOff(access, user);
            handled++;
        }
    } finally {
        if (handled > 0) {
            await Activity.record(workspace, 'machine.ssh_access.revoke_all', machine.name, machine, null, { count: handled });
        }
    }
    Inertia.flash('toast', { type: 'success', message: `Taking everyone’s access to ${machine.name} away.` });

    return back();
};
