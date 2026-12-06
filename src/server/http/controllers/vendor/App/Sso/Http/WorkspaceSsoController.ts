/**
 * App\Sso\Http\WorkspaceSsoController (app/Sso/Http/WorkspaceSsoController.php): a workspace's
 * SSO settings on the Security page: connections (OIDC or SAML), the domains each signs in,
 * SAML encryption certificates and their rotation, linked people, Require SSO, and roles from
 * identity provider groups. props() is the page's `sso` prop.
 */
import { Auth } from '@/server/auth';
import { Gate } from '@/server/auth/gate';
import { sql } from 'kysely';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { Inertia } from '@/server/http/inertia';
import { back } from '@/server/http/redirect';
import type { Request } from '@/server/http/Request';
import { abort, abortIf, abortUnless, response } from '@/server/http/responses';
import type { Handler, RouteParams } from '@/server/http/types';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import type { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { GroupRoles } from '@/server/sso/GroupRoles';
import { SsoIdentity } from '@/server/sso/models/SsoIdentity';
import { WorkspaceSsoConnection } from '@/server/sso/models/WorkspaceSsoConnection';
import { WorkspaceSsoRoleMapping } from '@/server/sso/models/WorkspaceSsoRoleMapping';
import { OidcClient } from '@/server/sso/OidcClient';
import { SamlClient } from '@/server/sso/SamlClient';
import { SsoException } from '@/server/sso/SsoException';
import { SsoHttp } from '@/server/sso/SsoHttp';
import { SsoSession } from '@/server/sso/SsoSession';
import { SsoSignIn } from '@/server/sso/SsoSignIn';
import { WorkspaceSso } from '@/server/sso/WorkspaceSso';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { RoleChoice } from '@/server/support/Workspaces/RoleChoice';
import { testOutcome } from './SsoController';

const LISTED_IDENTITIES = 200;

export const audit: ControllerAudit = {
    store: Audited,
    update: Audited,
    updateEnabled: Audited,
    destroy: Audited,
    startRotation: Audited,
    finishRotation: Audited,
    unlink: Audited,
    updateRequire: Audited,
    storeMapping: Audited,
    updateMapping: Audited,
    destroyMapping: Audited,
    signInAgain: Audited,
};

type Data = Record<string, unknown>;

const has = (data: Data, key: string): boolean => Object.prototype.hasOwnProperty.call(data, key);
const filled = (value: unknown): boolean => value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '') && !(Array.isArray(value) && value.length === 0);
const text = (value: unknown): string => (value === null || value === undefined ? '' : String(value)).trim();

function pem(cert: string): string {
    return '-----BEGIN CERTIFICATE-----\n' + (cert.match(/.{1,64}/g) ?? []).map((line) => line + '\n').join('') + '-----END CERTIFICATE-----';
}

function workspaceOf(req: Request): Workspace {
    return req.routeParameter<Workspace>('workspace');
}

/** WorkspaceSsoController::props(): the Security page's `sso` prop. */
export async function props(req: Request, workspace: Workspace): Promise<Record<string, unknown>> {
    const user = req.user<User>()!;
    const connections = (await WorkspaceSsoConnection.forWorkspace(workspace).with('domains').withCount('identities').get()) as WorkspaceSsoConnection[];
    const verified = (await workspace.emailDomains().whereNotNull('verified_at').get()) as WorkspaceEmailDomain[];
    const owners: Record<number, string> = {};
    for (const connection of connections) {
        for (const domain of (await connection.related<WorkspaceEmailDomain[]>('domains')) ?? []) owners[domain.id] = connection.uid;
    }

    const listed: Record<string, unknown>[] = [];
    for (const connection of connections) {
        const identities = (await connection.identities().with('user').latest('last_login_at').limit(LISTED_IDENTITIES).get()) as SsoIdentity[];
        const people: Record<string, unknown>[] = [];
        for (const identity of identities) {
            const person = await identity.related<User>('user');
            people.push({
                id: identity.id,
                name: person.name,
                email: identity.email,
                lastLoginAt: identity.last_login_at?.toIso8601String() ?? null,
                canUnlink: identity.user_id !== workspace.owner_id || user.id === workspace.owner_id,
            });
        }
        listed.push({
            ...(await connection.toPageProps()),
            idpCertificatesPem: (connection.idp_certificates ?? []).map(pem).join('\n'),
            members: Number((connection as unknown as { identities_count?: number }).identities_count ?? 0),
            identities: people,
        });
    }

    const mappings: unknown[] = [];
    for (const mapping of (await WorkspaceSsoRoleMapping.forWorkspace(workspace).with('customRole').get()) as WorkspaceSsoRoleMapping[]) {
        mappings.push(await mapping.toPageProps());
    }

    const customRoles = workspace.hasCustomRoles() ? ((await workspace.customRoles().get()) as WorkspaceCustomRole[]).map((role) => ({ id: role.id, name: role.name })) : [];

    return {
        available: workspace.hasSso(),
        connections: listed,
        domains: verified.map((domain) => ({ id: domain.id, domain: domain.domain, connection: owners[domain.id] ?? null })),
        redirectUri: WorkspaceSsoConnection.redirectUri(),
        backchannelLogoutUrl: WorkspaceSsoConnection.backchannelLogoutUrl(),
        postLogoutRedirectUri: WorkspaceSsoConnection.postLogoutRedirectUri(),
        startUrl: WorkspaceSsoConnection.startUrl(workspace),
        mappings,
        requireSso: Boolean(workspace.require_sso),
        requireGoogle: Boolean(workspace.require_google_sign_in),
        verifiedDomains: verified.map((domain) => domain.domain),
        isOwner: workspace.owner_id === user.id,
        signedInWithSso: await WorkspaceSso.signedInThrough(workspace, SsoSession.connectionId(req)),
        test: await testOutcome(req, workspace),
        hasStaffRoles: workspace.hasStaffRoles(),
        hasCustomRoles: workspace.hasCustomRoles(),
        customRoles,
    };
}

export const store: Handler = async (req: Request) => {
    const workspace = workspaceOf(req);
    await authorizeChange(workspace);
    const data = await req.validate({
        type: ['required', `in:${WorkspaceSsoConnection.TYPES.join(',')}`],
        name: ['nullable', 'string', 'max:80'],
        domains: ['sometimes', 'array'],
        'domains.*': ['integer'],
    });

    const type = String(data.type);
    const connection = WorkspaceSsoConnection.forWorkspace(workspace).make({
        type,
        name: text(data.name) || (type === 'saml' ? 'SAML' : 'OpenID Connect'),
    }) as WorkspaceSsoConnection;
    const domains = has(data, 'domains')
        ? await domainIds(workspace, connection, data.domains as unknown[])
        : ((await workspace
              .emailDomains()
              .whereNotNull('verified_at')
              .whereNotExists((eb) =>
                  eb
                      .selectFrom('workspace_sso_connections')
                      .innerJoin('workspace_sso_connection_domains', 'workspace_sso_connection_domains.connection_id', 'workspace_sso_connections.id')
                      .select(sql`1`.as('one'))
                      .whereRef('workspace_sso_connection_domains.email_domain_id', '=', 'workspace_email_domains.id'),
              )
              .pluck('id')) as number[]);
    // People join as Member unless whoever makes the connection couldn't give that role themselves.
    const actor = req.user<User>()!;
    connection.setRelation('workspace', workspace);
    connection.default_role = WorkspaceRole.Member;
    if (!(await workspace.canGrant(actor, (await connection.defaultRole()).permissions(), await Edition.withoutBilling()))) {
        connection.default_role = WorkspaceRole.Viewer;
    }
    await mustBeAbleToGive(workspace, connection, actor, 'type');
    await connection.answeredForBy(actor, true);
    await connection.save();
    await connection.domains().sync(domains);
    try {
        await SamlClient.instance().ensureKeys(connection);
    } catch (e) {
        if (e instanceof SsoException) throw ValidationException.withMessages({ type: e.message });
        throw e;
    }
    await Activity.record(workspace, 'sso.connection_create', connection.name, null, null, { type: connection.type });

    return back();
};

export const update: Handler = async (req: Request, params: RouteParams) => {
    const workspace = workspaceOf(req);
    await Gate.authorize('manageSettings', workspace);
    const model = await connectionFor(workspace, params.connection);
    const wasEnabled = Boolean(model.enabled);

    const data: Data = await req.validate({
        name: ['sometimes', 'required', 'string', 'max:80'],
        domains: ['sometimes', 'array'],
        'domains.*': ['integer'],
        issuer: ['sometimes', 'nullable', 'string', 'max:500'],
        client_id: ['sometimes', 'nullable', 'string', 'max:500'],
        client_secret: ['sometimes', 'nullable', 'string', 'max:2000'],
        scopes: ['sometimes', 'nullable', 'string', 'max:500'],
        idp_metadata_xml: ['sometimes', 'nullable', 'string', 'max:200000'],
        idp_metadata_url: ['sometimes', 'nullable', 'string', 'max:1000'],
        refresh_metadata: ['sometimes', 'boolean'],
        idp_entity_id: ['sometimes', 'nullable', 'string', 'max:500'],
        idp_sso_url: ['sometimes', 'nullable', 'string', 'max:1000'],
        idp_slo_url: ['sometimes', 'nullable', 'string', 'max:1000'],
        idp_certificates: ['sometimes', 'nullable', 'string', 'max:50000'],
        sign_requests: ['sometimes', 'boolean'],
        want_assertions_signed: ['sometimes', 'boolean'],
        require_encrypted_assertions: ['sometimes', 'boolean'],
        allow_idp_initiated: ['sometimes', 'boolean'],
        email_attribute: ['sometimes', 'nullable', 'string', 'max:255'],
        name_attribute: ['sometimes', 'nullable', 'string', 'max:255'],
        group_attribute: ['sometimes', 'nullable', 'string', 'max:255'],
        default_role: ['sometimes', 'string'],
        sync_roles: ['sometimes', 'boolean'],
    });

    if (has(data, 'name')) model.name = text(data.name);
    if (has(data, 'group_attribute')) model.group_attribute = text(data.group_attribute) || 'groups';
    if (has(data, 'sync_roles')) model.sync_roles = toBool(data.sync_roles);
    if (has(data, 'default_role')) {
        const choice = await RoleChoice.parse(workspace, data.default_role);
        if (typeof choice === 'string') throw ValidationException.withMessages({ default_role: choice });
        if (!(await workspace.canGrant(req.user<User>()!, choice.permissions(), await Edition.withoutBilling()))) {
            throw ValidationException.withMessages({ default_role: 'You can’t give a role with more access than your own.' });
        }
        model.forceFill({ default_role: choice.role, default_custom_role_id: choice.custom?.id ?? null });
    }

    if (model.isOidc()) await fillOidc(model, data);
    else await fillSaml(model, data);

    let domainsChanged = false;
    let ids: number[] = [];
    if (has(data, 'domains')) {
        ids = await domainIds(workspace, model, data.domains as unknown[]);
        const before = ((await model.domains().pluck('workspace_email_domains.id')) as unknown[]).map(Number).sort((a, b) => a - b);
        ids.sort((a, b) => a - b);
        domainsChanged = before.length !== ids.length || before.some((id, i) => id !== ids[i]);
    }

    if (!model.isDirty() && !domainsChanged) {
        AuditContext.nothingChanged();

        return back();
    }

    if (domainsChanged || Object.keys(model.getDirty()).some((field) => field !== 'name')) {
        await mustBeAbleToGive(workspace, model, req.user<User>()!, 'default_role');
        await model.answeredForBy(req.user<User>()!);
    }

    // A connection pointed at another provider or client is set up again there, with its own redirect URI.
    if (model.isDirty(['issuer', 'client_id'])) {
        model.shared_redirect_uri = false;
    }
    const identity = ['issuer', 'client_id', 'client_secret', 'idp_entity_id', 'idp_sso_url', 'idp_certificates', 'want_assertions_signed', 'sign_requests', 'require_encrypted_assertions'];
    const changed = Object.keys(model.getDirty());
    if (changed.some((field) => identity.includes(field))) model.tested_at = null;
    const newTrust = trustsSomethingNew(model);
    await model.save();
    if (newTrust) await unlinkProvedAccounts(workspace, model);
    if (domainsChanged) {
        await model.domains().sync(ids);
        changed.push('domains');
    }
    try {
        await SamlClient.instance().ensureKeys(model);
    } catch (e) {
        if (e instanceof SsoException) throw ValidationException.withMessages({ sign_requests: e.message });
        throw e;
    }

    const hidden = [
        'discovery', 'discovery_fetched_at', 'jwks', 'jwks_fetched_at', 'sp_private_key', 'sp_certificate', 'shared_redirect_uri', 'ceiling',
        'sp_encryption_certificate', 'sp_encryption_private_key', 'tested_at', 'idp_metadata_refreshed_at', 'idp_metadata_error',
    ];
    await Activity.record(workspace, 'sso.connection_update', model.name, null, null, { changed: changed.filter((field) => !hidden.includes(field)) });
    Inertia.flash('toast', { type: 'success', message: wasEnabled && model.tested_at === null ? 'Saved. Run a test sign-in to check it still works.' : 'Saved.' });

    return back();
};

export const updateEnabled: Handler = async (req: Request, params: RouteParams) => {
    const workspace = workspaceOf(req);
    await Gate.authorize('manageSettings', workspace);
    const enabled = toBool((await req.validate({ enabled: ['required', 'boolean'] })).enabled);
    const model = await connectionFor(workspace, params.connection);

    if (enabled) {
        await authorizeChange(workspace);
        if (!model.isConfigured()) throw ValidationException.withMessages({ enabled: 'Fill in the connection’s details first.' });
    } else if (model.enabled && (await isLastRequired(workspace, model))) {
        throw ValidationException.withMessages({ enabled: 'Turn off Require SSO first, or only the owner could get in.' });
    }

    if (Boolean(model.enabled) === enabled) {
        AuditContext.nothingChanged();

        return back();
    }

    if (enabled) {
        await mustBeAbleToGive(workspace, model, req.user<User>()!, 'enabled');
        await model.answeredForBy(req.user<User>()!, true);
    }
    await model.forceFill({ enabled }).save();
    await Activity.record(workspace, enabled ? 'sso.connection_enable' : 'sso.connection_disable', model.name);
    Inertia.flash('toast', { type: 'success', message: enabled ? `People can sign in with ${model.name} now.` : `Sign-in with ${model.name} is off.` });

    return back();
};

export const destroy: Handler = async (req: Request, params: RouteParams) => {
    const workspace = workspaceOf(req);
    await Gate.authorize('manageSettings', workspace);
    const model = await connectionFor(workspace, params.connection);
    if (model.enabled && (await isLastRequired(workspace, model))) {
        throw ValidationException.withMessages({ connection: 'Turn off Require SSO first, or only the owner could get in.' });
    }

    await model.delete();
    await Activity.record(workspace, 'sso.connection_delete', model.name, null, null, { type: model.type });
    Inertia.flash('toast', { type: 'success', message: 'SSO connection removed.' });

    return back();
};

export const startRotation: Handler = async (req: Request, params: RouteParams) => {
    const workspace = workspaceOf(req);
    await authorizeChange(workspace, 'rotation');
    const model = await connectionFor(workspace, params.connection);
    if (!model.isSaml()) abort(404);
    if (filled(model.sp_encryption_next_certificate)) {
        throw ValidationException.withMessages({ rotation: 'A rotation is under way already. Finish it first.' });
    }

    try {
        await SamlClient.instance().startRotation(model);
    } catch (e) {
        if (e instanceof SsoException) throw ValidationException.withMessages({ rotation: e.message });
        throw e;
    }
    await Activity.record(workspace, 'sso.encryption_rotation_start', model.name);
    Inertia.flash('toast', { type: 'success', message: 'New certificate made. Upload it to your identity provider, then finish the rotation.' });

    return back();
};

export const finishRotation: Handler = async (req: Request, params: RouteParams) => {
    const workspace = workspaceOf(req);
    await Gate.authorize('manageSettings', workspace);
    const model = await connectionFor(workspace, params.connection);
    if (!model.isSaml()) abort(404);

    try {
        await SamlClient.instance().finishRotation(model);
    } catch (e) {
        if (e instanceof SsoException) throw ValidationException.withMessages({ rotation: e.message });
        throw e;
    }
    await Activity.record(workspace, 'sso.encryption_rotation_finish', model.name);
    Inertia.flash('toast', { type: 'success', message: 'Rotation finished. The old certificate no longer works.' });

    return back();
};

export const certificate: Handler = async (req: Request, params: RouteParams) => {
    const workspace = workspaceOf(req);
    await Gate.authorize('manageSettings', workspace);
    const model = await connectionFor(workspace, params.connection);
    if (!model.isSaml()) abort(404);
    await SamlClient.instance().ensureKeys(model);
    const use = req.queryParam<unknown>('use', 'encryption');
    const certificates: Record<string, unknown> = {
        next: model.sp_encryption_next_certificate,
        signing: model.sp_certificate,
        encryption: model.sp_encryption_certificate,
    };
    const body = typeof use === 'string' && has(certificates, use) ? certificates[use] : null;
    abortIf(!filled(body), 404);

    const file = `serveros-sso-${workspace.slug}-${use === 'next' ? 'encryption-next' : use === 'signing' ? 'signing' : 'encryption'}.pem`;

    return response(String(body), 200, {
        'Content-Type': 'application/x-pem-file',
        'Content-Disposition': `attachment; filename="${file}"`,
    });
};

export const unlink: Handler = async (req: Request, params: RouteParams) => {
    const workspace = workspaceOf(req);
    await Gate.authorize('manageSettings', workspace);
    const model = await SsoIdentity.query().whereKey(Number(params.identity)).with('connection', 'user').first();
    const connection = model === null ? null : await model.related<WorkspaceSsoConnection | null>('connection');
    abortIf(model === null || connection === null || connection.workspace_id !== workspace.id, 404);
    abortIf(model!.user_id === workspace.owner_id && req.user<User>()!.id !== workspace.owner_id, 403, __('Only the owner can unlink their own SSO sign-in.'));

    await model!.delete();
    const person = await model!.related<User>('user');
    await Activity.record(workspace, 'sso.identity_unlink', person.name, null, null, { connection: connection!.name, email: model!.email });
    Inertia.flash('toast', { type: 'success', message: 'Unlinked. Their next SSO sign-in links them again.' });

    return back();
};

export const updateRequire: Handler = async (req: Request) => {
    const workspace = workspaceOf(req);
    await Gate.authorize('manageSettings', workspace);
    const require = toBool((await req.validate({ require: ['required', 'boolean'] })).require);

    if (require) {
        await authorizeChange(workspace, 'require');
        const enabled = (await WorkspaceSsoConnection.forWorkspace(workspace).where('enabled', true).get()) as WorkspaceSsoConnection[];
        if (enabled.length === 0) throw ValidationException.withMessages({ require: 'Turn on an SSO connection first.' });
        if (enabled.every((c) => c.tested_at === null || c.tested_at === undefined)) {
            throw ValidationException.withMessages({ require: 'Run a test sign-in that works first.' });
        }
        if (workspace.require_google_sign_in) {
            throw ValidationException.withMessages({ require: 'Turn off Require Google sign-in first. Members can only be held to one.' });
        }
        if (!(await workspace.emailDomains().whereNotNull('verified_at').exists())) {
            throw ValidationException.withMessages({ require: 'Verify your company’s email domain first.' });
        }
        if (workspace.owner_id !== req.user<User>()!.id && !(await WorkspaceSso.signedInThrough(workspace, SsoSession.connectionId(req)))) {
            throw ValidationException.withMessages({ require: 'Sign in with SSO first, so you can still get in.' });
        }
    }

    if (Boolean(workspace.require_sso) === require) {
        AuditContext.nothingChanged();

        return back();
    }

    await workspace.forceFill({ require_sso: require }).save();
    await Activity.record(workspace, require ? 'sso.require_on' : 'sso.require_off');
    Inertia.flash('toast', { type: 'success', message: require ? 'SSO is now required.' : 'SSO is no longer required.' });

    return back();
};

export const storeMapping: Handler = async (req: Request) => {
    const workspace = workspaceOf(req);
    await authorizeChange(workspace, 'group');
    const data = await req.validate({
        group: ['required', 'string', 'max:255'],
        role: ['required', 'string'],
    });
    const group = text(data.group);
    const choice = await mappingRole(req, workspace, data.role);
    await mustBeAbleToGiveJoinRoles(req, workspace, 'group');

    const existing = (await WorkspaceSsoRoleMapping.forWorkspace(workspace).get()) as WorkspaceSsoRoleMapping[];
    if (existing.some((m) => GroupRoles.key(m.group) === GroupRoles.key(group))) {
        throw ValidationException.withMessages({ group: 'That group already has a role.' });
    }

    await WorkspaceSsoRoleMapping.forWorkspace(workspace).create({ group, role: choice.role, custom_role_id: choice.custom?.id ?? null });
    await Activity.record(workspace, 'sso.role_mapping_add', group, null, null, { role: choice.label() });

    return back();
};

export const updateMapping: Handler = async (req: Request, params: RouteParams) => {
    const workspace = workspaceOf(req);
    await authorizeChange(workspace, 'role');
    const mapping = params.mapping as WorkspaceSsoRoleMapping;
    abortUnless(mapping.workspace_id === workspace.id, 404);
    const choice = await mappingRole(req, workspace, (await req.validate({ role: ['required', 'string'] })).role);
    await mustBeAbleToGiveMapped(req, workspace, mapping, 'change');
    await mustBeAbleToGiveJoinRoles(req, workspace, 'role');

    if (choice.matches(mapping.role, mapping.custom_role_id ?? null)) {
        AuditContext.nothingChanged();

        return back();
    }

    await mapping.forceFill({ role: choice.role, custom_role_id: choice.custom?.id ?? null }).save();
    await Activity.record(workspace, 'sso.role_mapping_update', mapping.group, null, null, { role: choice.label() });

    return back();
};

export const destroyMapping: Handler = async (req: Request, params: RouteParams) => {
    const workspace = workspaceOf(req);
    await Gate.authorize('manageSettings', workspace);
    const mapping = params.mapping as WorkspaceSsoRoleMapping;
    abortUnless(mapping.workspace_id === workspace.id, 404);
    await mustBeAbleToGiveMapped(req, workspace, mapping, 'remove');
    await mustBeAbleToGiveJoinRoles(req, workspace, 'role');

    await mapping.delete();
    await Activity.record(workspace, 'sso.role_mapping_remove', mapping.group);

    return back();
};

export const signInAgain: Handler = async (req: Request) => {
    const workspace = workspaceOf(req);
    const email = String(req.user<User>()?.email ?? '');
    await Auth.guard('web').logout();
    await req.session().invalidate();
    req.session().regenerateToken();
    AuditContext.nothingChanged();

    req.session().put('url.intended', workspace.url());
    const connection = await WorkspaceSso.connectionForEmail(workspace, email);

    return Inertia.location(connection !== null ? await connection.connectionStartUrl() : WorkspaceSsoConnection.startUrl(workspace));
};

function toBool(value: unknown): boolean {
    return value === true || value === 1 || value === '1' || value === 'true' || value === 'on' || value === 'yes';
}

function trustsSomethingNew(connection: WorkspaceSsoConnection): boolean {
    if (!connection.exists) return false;
    if (connection.isOidc()) return connection.isDirty('issuer') && filled(connection.getOriginal('issuer'));
    if (connection.isDirty('idp_entity_id') && filled(connection.getOriginal('idp_entity_id'))) return true;
    const before = (connection.getOriginal('idp_certificates') as string[] | null) ?? [];
    return before.length > 0 && (connection.idp_certificates ?? []).some((cert) => !before.includes(cert));
}

async function unlinkProvedAccounts(workspace: Workspace, connection: WorkspaceSsoConnection): Promise<void> {
    let count = 0;
    for (const identity of (await connection.identities().with('user').get()) as SsoIdentity[]) {
        if (await SsoSignIn.needsProof(await identity.related<User>('user'), connection)) {
            await identity.delete();
            count++;
        }
    }
    if (count > 0) await Activity.record(workspace, 'sso.identities_reset', connection.name, null, null, { count });
}

async function fillOidc(connection: WorkspaceSsoConnection, data: Data): Promise<void> {
    if (has(data, 'client_id')) connection.client_id = text(data.client_id) || null;
    if (has(data, 'scopes')) connection.scopes = text(data.scopes) || 'openid email profile';
    if (filled(data.client_secret)) connection.client_secret = text(data.client_secret);

    if (has(data, 'issuer')) {
        const issuer = text(data.issuer);
        if (issuer === '') {
            connection.issuer = null;
        } else if (issuer !== connection.issuer || connection.discovery === null || connection.discovery === undefined) {
            const problem = await SsoHttp.problemWith(issuer);
            if (problem !== null) throw ValidationException.withMessages({ issuer: problem });
            let discovery: Record<string, unknown>;
            try {
                discovery = await OidcClient.instance().fetchDiscovery(issuer);
            } catch (e) {
                if (!(e instanceof SsoException)) throw e;
                throw ValidationException.withMessages({ issuer: e.message + (e.detail !== null ? ' ' + e.detail : '') });
            }
            connection.forceFill({
                // Exactly as the provider writes it: tokens must match.
                issuer: String(discovery.issuer),
                discovery,
                discovery_fetched_at: now(),
                jwks: null,
                jwks_fetched_at: null,
            });
        }
    }
}

async function fillSaml(connection: WorkspaceSsoConnection, data: Data): Promise<void> {
    const xml = text(data.idp_metadata_xml);
    const url = text(data.idp_metadata_url);
    if (has(data, 'idp_metadata_url')) connection.idp_metadata_url = url || null;
    if (xml !== '' || (url !== '' && (url !== connection.getOriginal('idp_metadata_url') || toBool(data.refresh_metadata ?? false)))) {
        const saml = SamlClient.instance();
        let parsed: Awaited<ReturnType<SamlClient['parseMetadata']>>;
        try {
            parsed = await saml.parseMetadata(xml !== '' ? xml : await saml.fetchMetadata(url));
        } catch (e) {
            if (!(e instanceof SsoException)) throw e;
            throw ValidationException.withMessages({ [xml !== '' ? 'idp_metadata_xml' : 'idp_metadata_url']: e.message });
        }
        data.idp_entity_id = parsed.entityId;
        data.idp_sso_url = parsed.ssoUrl;
        connection.idp_certificates = parsed.certificates;
        const typed = text(has(data, 'idp_slo_url') && data.idp_slo_url !== null ? data.idp_slo_url : connection.idp_slo_url);
        if (typed === '' || typed === connection.idp_metadata_slo_url) {
            data.idp_slo_url = parsed.sloUrl;
            connection.idp_slo_response_url = parsed.sloResponseUrl;
        }
        connection.idp_metadata_slo_url = parsed.sloUrl;
        if (xml === '') connection.forceFill({ idp_metadata_refreshed_at: now(), idp_metadata_error: null });
        delete data.idp_certificates;
    }

    for (const field of ['idp_entity_id', 'email_attribute', 'name_attribute'] as const) {
        if (has(data, field)) connection[field] = text(data[field]) || null;
    }
    const https: Record<'idp_sso_url' | 'idp_slo_url', string> = {
        idp_sso_url: 'The sign-in URL needs to start with https://.',
        idp_slo_url: 'The logout URL needs to start with https://.',
    };
    for (const [field, message] of Object.entries(https) as ['idp_sso_url' | 'idp_slo_url', string][]) {
        if (!has(data, field)) continue;
        const value = text(data[field]);
        if (value !== '' && !SsoHttp.isBrowserSafe(value)) {
            throw ValidationException.withMessages({ [field]: message });
        }
        connection[field] = value || null;
    }
    if (has(data, 'idp_certificates')) connection.idp_certificates = certificates(text(data.idp_certificates));
    for (const field of ['want_assertions_signed', 'allow_idp_initiated', 'sign_requests', 'require_encrypted_assertions'] as const) {
        if (has(data, field)) connection[field] = toBool(data[field]);
    }
}

async function domainIds(workspace: Workspace, connection: WorkspaceSsoConnection, given: unknown[]): Promise<number[]> {
    const ids = [...new Set((Array.isArray(given) ? given : []).map((id) => Math.trunc(Number(id)) || 0))];
    const domains = (await workspace.emailDomains().whereNotNull('verified_at').whereKey(ids).get()) as WorkspaceEmailDomain[];
    if (domains.length !== ids.length) throw ValidationException.withMessages({ domains: 'Pick from your verified domains.' });
    for (const domain of domains) {
        const others = (await WorkspaceSsoConnection.query()
            .whereHas('domains', (query) => query.whereKey(domain.id))
            .get()) as WorkspaceSsoConnection[];
        const other = others.find((c) => c.id !== connection.id) ?? null;
        if (other !== null) throw ValidationException.withMessages({ domains: `${domain.domain} already signs in through ${other.name}.` });
    }

    return ids;
}

async function isLastRequired(workspace: Workspace, connection: WorkspaceSsoConnection): Promise<boolean> {
    return Boolean(workspace.require_sso) && !(await WorkspaceSsoConnection.forWorkspace(workspace).where('enabled', true).whereKeyNot(connection.id).exists());
}

function certificates(value: string): string[] {
    if (value === '') return [];
    const matches = [...value.matchAll(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/g)].map((m) => m[1]);
    const blocks = matches.length > 0 ? matches : [value];

    const out: string[] = [];
    for (const block of blocks) {
        const cert = SamlClient.normalizeCertificate(block);
        if (cert === null) throw ValidationException.withMessages({ idp_certificates: 'That doesn’t look like an X.509 certificate.' });
        if (!out.includes(cert)) out.push(cert);
    }

    return out;
}

async function mappingRole(req: Request, workspace: Workspace, value: unknown): Promise<RoleChoice> {
    const choice = await RoleChoice.parse(workspace, value);
    if (typeof choice === 'string') throw ValidationException.withMessages({ role: choice });
    if (!(await workspace.canGrant(req.user<User>()!, choice.permissions(), await Edition.withoutBilling()))) {
        throw ValidationException.withMessages({ role: 'You can’t give a role with more access than your own.' });
    }

    return choice;
}

/** Nobody saves or turns on a connection that brings people in with more access than they have themselves. */
async function mustBeAbleToGive(workspace: Workspace, connection: WorkspaceSsoConnection, actor: User, field: string): Promise<void> {
    const joinAs = await connection.defaultRole();
    if (!(await workspace.canGrant(actor, joinAs.permissions(), await Edition.withoutBilling()))) {
        throw ValidationException.withMessages({
            [field]: `People who sign in with ${connection.name} join as ${joinAs.label()}, which has more access than your role. Pick a lower default role, or ask someone with that access to make this change.`,
        });
    }
}

/**
 * A mapping moves people off the role they would join with, and taking one away moves them back, so changing
 * one takes a role that could give those roles too.
 */
async function mustBeAbleToGiveJoinRoles(req: Request, workspace: Workspace, field: string): Promise<void> {
    const roles: RoleChoice[] = [];
    for (const connection of (await WorkspaceSsoConnection.forWorkspace(workspace).get()) as WorkspaceSsoConnection[]) {
        roles.push(await connection.setRelation('workspace', workspace).defaultRole());
    }
    // Upstream also counts the role SCIM gives (ScimMembership::defaultRole) once the workspace uses SCIM; that comes with the SCIM port.
    const withoutBilling = await Edition.withoutBilling();
    for (const role of roles) {
        if (!(await workspace.canGrant(req.user<User>()!, role.permissions(), withoutBilling))) {
            throw ValidationException.withMessages({ [field]: `People with no mapped group join as ${role.label()}, which has more access than your role, so you can’t change which groups get which roles.` });
        }
    }
}

async function mustBeAbleToGiveMapped(req: Request, workspace: Workspace, mapping: WorkspaceSsoRoleMapping, doing: string): Promise<void> {
    const custom = mapping.custom_role_id === null || mapping.custom_role_id === undefined ? null : await mapping.related<WorkspaceCustomRole | null>('customRole');
    const role = WorkspaceRole.tryFrom(mapping.role) ?? WorkspaceRole.Viewer;
    const permissions = Workspace.permissionsFor(custom !== null ? WorkspaceRole.Viewer : role, custom);
    if (!(await workspace.canGrant(req.user<User>()!, permissions, await Edition.withoutBilling()))) {
        throw ValidationException.withMessages({ role: `This group gets a role with access you don’t have, so you can’t ${doing} it.` });
    }
}

async function connectionFor(workspace: Workspace, uid: unknown): Promise<WorkspaceSsoConnection> {
    const connection = typeof uid === 'string' ? await WorkspaceSsoConnection.forWorkspace(workspace).where('uid', uid).first() : null;
    abortIf(connection === null, 404);

    return connection!;
}

async function authorizeChange(workspace: Workspace, field = 'type'): Promise<void> {
    await Gate.authorize('manageSettings', workspace);
    if (!workspace.hasSso()) {
        throw ValidationException.withMessages({ [field]: 'Single sign-on needs a plan. Choose one first.' });
    }
}
