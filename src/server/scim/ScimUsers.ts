/**
 * App\Scim\ScimUsers (app/Scim/ScimUsers.php): creating, replacing, patching and deleting
 * provisioned users. A new userName finds the ServerOS account with the same email or makes
 * one; people who aren't members yet have to be on a domain the workspace verified.
 */
import { sql } from 'kysely';
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { validateEmailValue } from '@/server/laravel/validation/email';
import { Activity } from '@/server/models/Activity';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WaysIn } from '@/server/support/Auth/WaysIn';
import { ScimUser } from './Models/ScimUser';
import { Scim } from './Scim';
import { ScimException } from './ScimException';
import { ScimFilter } from './ScimFilter';
import { ScimMembership } from './ScimMembership';
import { ScimPatch } from './ScimPatch';
import { copy, isArray, isList, isObject, isScalar, listOf, mbCut, mbLength, phpString, type ScimObject } from './php';

export type ScimCore = { userName: string; externalId: string | null; active: boolean; email: string | null; name: string };

function isEmail(value: string): boolean {
    return validateEmailValue(value, ['filter']);
}

async function scimParts(scim: ScimUser): Promise<[Workspace, User]> {
    const workspace = (scim.relationLoaded('workspace') ? scim.getRelation('workspace') : await scim.related('workspace')) as Workspace;
    const user = (scim.relationLoaded('user') ? scim.getRelation('user') : await scim.related('user')) as User;

    return [workspace, user];
}

export const ScimUsers = {
    phpClass: 'App\\Scim\\ScimUsers',

    async create(workspace: Workspace, body: ScimObject): Promise<ScimUser> {
        const resource = ScimUsers.clean(body);
        const core = ScimUsers.core(resource);

        if (await ScimUser.forWorkspace(workspace).where('user_name_key', ScimUser.key(core.userName)).exists()) {
            throw ScimException.uniqueness(`A user with userName ${core.userName} is already provisioned in ${workspace.name}.`);
        }
        const email = core.email;
        if (email === null) throw ScimException.invalidValue('The user needs an email: a work email in emails, or an email address as userName.');

        const user = await User.query()
            .whereRaw(sql`lower(email) = ${email.toLowerCase()}`)
            .first();
        const isMember = user !== null && (await workspace.hasMember(user));
        if (!isMember) await requireVerifiedDomain(workspace, email);
        if (user !== null) {
            const other = await ScimUser.forWorkspace(workspace).where('user_id', user.id).first();
            if (other !== null) throw ScimException.uniqueness(`${email} is already provisioned in ${workspace.name}, with userName ${other.user_name}.`);
        }
        if (!core.active && user !== null && workspace.owner_id === user.id) {
            throw new ScimException(403, `${email} owns ${workspace.name}, so they can't be provisioned as inactive.`, 'mutability');
        }
        // An account that never confirmed this address may belong to someone who doesn't own it.
        const unconfirmed = user !== null && (user.email_verified_at === null || user.email_verified_at === undefined);
        if (user !== null && unconfirmed && (user.is_admin || !(await onVerifiedDomain(workspace, email)))) {
            throw ScimException.uniqueness(`${email} already has a ServerOS account that never confirmed its email, so SCIM can't add it. Ask them to confirm their email, then try again.`);
        }

        return transaction(async () => {
            if (user !== null && unconfirmed) {
                // The directory speaks for addresses on a domain the workspace proved. Whoever set the account up loses
                // every way in to it, and the person it's provisioned for gets in with SSO or a password reset.
                await WaysIn.clear(user, 'scim', { password: true });
                await user.forceFill({ email_verified_at: now() }).save();
                await Activity.system(workspace, 'scim.account_reclaimed', user.name, null, { email: user.email });
            }
            const made = user === null;
            let account = user;
            if (account === null) {
                account = new User();
                account.forceFill({
                    name: core.name,
                    email: email.toLowerCase(),
                    password: Str.password(64),
                    email_verified_at: now(),
                    dashboard_design: User.NEW_ACCOUNT_DASHBOARD,
                });
                await account.save();
            }

            const scim = await ScimUser.forWorkspace(workspace).create({
                user_id: account.id,
                external_id: core.externalId,
                user_name: core.userName,
                active: core.active,
                created_user: made,
                resource,
            });
            scim.setRelation('workspace', workspace);
            scim.setRelation('user', account);

            if (isMember) await Activity.system(workspace, 'scim.user_link', account.name, null, { email: account.email });
            if (core.active) await ScimMembership.activate(scim);
            else await ScimMembership.deactivate(scim, 'deactivated');

            return scim;
        });
    },

    async replace(scim: ScimUser, body: ScimObject): Promise<ScimUser> {
        return update(scim, ScimUsers.clean(body));
    },

    async patch(scim: ScimUser, body: ScimObject): Promise<ScimUser> {
        const stored = isObject(scim.resource) && !Array.isArray(scim.resource) ? copy(scim.resource as ScimObject) : {};
        const current: ScimObject = { ...stored, userName: scim.user_name, active: scim.active };
        if (scim.external_id !== null && scim.external_id !== undefined) current.externalId = scim.external_id;

        return update(scim, ScimUsers.clean(ScimPatch.apply(current, body, ['userName'])));
    },

    async delete(scim: ScimUser): Promise<void> {
        await ScimMembership.guardOwner(scim, 'delete');

        await transaction(async () => {
            const [workspace, user] = await scimParts(scim);
            await ScimMembership.deactivate(scim, 'deleted');
            const groups = await scim.groups().count();
            await scim.groups().detach();
            await scim.delete();
            const meta: Record<string, unknown> = { email: user.email };
            if (groups) meta.groups = groups;
            await Activity.system(workspace, 'scim.user_delete', user.name, null, meta);
        });
    },

    clean(body: ScimObject): ScimObject {
        const out: ScimObject = {};
        for (const [key, value] of Object.entries(body)) {
            if (['id', 'meta', 'schemas', 'groups', 'password'].includes(key.toLowerCase()) || value === null || value === undefined || value === '') continue;
            out[key] = value;
        }

        for (const [key, value] of Object.entries(out)) {
            if (!Array.isArray(value)) continue;
            const primaries = value.flatMap((item, i) => (isArray(item) && Scim.bool(ScimFilter.get(item, 'primary'), false) ? [i] : []));
            if (primaries.length < 2) continue;
            const list = [...value];
            for (const i of primaries.slice(0, -1)) {
                const item = { ...(list[i] as ScimObject) };
                item[ScimFilter.key(item, 'primary') ?? 'primary'] = false;
                list[i] = item;
            }
            out[key] = list;
        }

        return out;
    },

    core(resource: ScimObject): ScimCore {
        const rawUserName = ScimFilter.get(resource, 'userName');
        if (!isScalar(rawUserName) || phpString(rawUserName).trim() === '') throw ScimException.invalidValue('userName is required.');
        const userName = phpString(rawUserName).trim();
        if (mbLength(userName) > 255) throw ScimException.invalidValue('userName is longer than 255 characters.');

        const rawExternalId = ScimFilter.get(resource, 'externalId');
        const externalId = isScalar(rawExternalId) && phpString(rawExternalId).trim() !== '' ? phpString(rawExternalId).trim() : null;

        const email = emailOf(resource) ?? (isEmail(userName) ? userName : null);

        return {
            userName,
            externalId: externalId !== null ? mbCut(externalId, 255) : null,
            active: Scim.bool(ScimFilter.get(resource, 'active'), true),
            email,
            name: nameOf(resource, email ?? userName),
        };
    },
};

async function update(scim: ScimUser, resource: ScimObject): Promise<ScimUser> {
    const [workspace, user] = await scimParts(scim);
    const core = ScimUsers.core(resource);

    if (
        ScimUser.key(core.userName) !== scim.user_name_key &&
        (await ScimUser.forWorkspace(workspace).where('user_name_key', ScimUser.key(core.userName)).whereKeyNot(scim.id).exists())
    ) {
        throw ScimException.uniqueness(`Another user here already has userName ${core.userName}.`);
    }
    const leaving = !core.active && (scim.active || (await workspace.hasMember(user)));
    if (leaving) await ScimMembership.guardOwner(scim, 'deactivate');

    const stored = isObject(scim.resource) && !Array.isArray(scim.resource) ? (scim.resource as ScimObject) : {};
    const before = ScimUsers.core(ScimUsers.clean({ ...stored, userName: scim.user_name }));

    return transaction(async () => {
        scim.fill({
            user_name: core.userName,
            external_id: core.externalId,
            active: core.active,
            resource,
        });
        await scim.save();

        if (scim.created_user && user.name !== core.name) {
            user.forceFill({ name: core.name });
            await user.save();
        }
        if (core.email !== null && core.email.toLowerCase() !== user.email.toLowerCase() && core.email.toLowerCase() !== (before.email ?? '').toLowerCase()) {
            await Activity.system(workspace, 'scim.email_kept', user.name, null, { email: user.email, sent: core.email });
        }

        if (core.active) await ScimMembership.activate(scim);
        else if (leaving) await ScimMembership.deactivate(scim, 'deactivated');

        return scim;
    });
}

function emailOf(resource: ScimObject): string | null {
    const raw = ScimFilter.get(resource, 'emails');
    if (!isArray(raw)) return null;
    const emails = (isList(raw) ? listOf(raw) : [raw]).filter((e): e is ScimObject => {
        if (!isArray(e)) return false;
        const value = ScimFilter.get(e, 'value');
        return typeof value === 'string' && isEmail(value.trim());
    });

    const pick =
        emails.find((e) => Scim.bool(ScimFilter.get(e, 'primary'), false)) ??
        emails.find((e) => phpString(ScimFilter.get(e, 'type')).toLowerCase() === 'work') ??
        emails[0] ??
        null;

    return pick === null ? null : phpString(ScimFilter.get(pick, 'value')).trim();
}

function nameOf(resource: ScimObject, fallback: string): string {
    const raw = ScimFilter.get(resource, 'name');
    const name = isArray(raw) ? raw : {};
    const part = (key: string): string => {
        const v = ScimFilter.get(name, key);
        return isScalar(v) ? phpString(v).trim() : '';
    };
    const d = ScimFilter.get(resource, 'displayName');
    const display = isScalar(d) ? phpString(d).trim() : '';

    let full = `${part('givenName')} ${part('familyName')}`.trim();
    full = full !== '' ? full : part('formatted') !== '' ? part('formatted') : display;
    if (full === '') full = fallback.includes('@') ? Str.before(fallback, '@') : fallback;

    return mbCut(full, 255);
}

async function onVerifiedDomain(workspace: Workspace, email: string): Promise<boolean> {
    return workspace.emailDomains().whereNotNull('verified_at').where('domain', Str.afterLast(email, '@').toLowerCase()).exists();
}

async function requireVerifiedDomain(workspace: Workspace, email: string): Promise<void> {
    const domain = Str.afterLast(email, '@').toLowerCase();
    const verified = (await workspace.emailDomains().whereNotNull('verified_at').pluck('domain')).map(String);
    if (verified.includes(domain)) return;

    throw ScimException.invalidValue(
        verified.length === 0
            ? `${workspace.name} hasn't verified an email domain yet, so SCIM can't add ${email}. Verify your company's domain in Settings › Security first, or invite them.`
            : `${email} isn't on a domain ${workspace.name} has verified (${verified.join(', ')}). SCIM can only add people on those domains, or people who are already members.`,
    );
}
