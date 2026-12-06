/**
 * App\Scim\Http\WorkspaceScimController (app/Scim/Http/WorkspaceScimController.php): the
 * Provisioning (SCIM) part of Settings › Members: its page props, SCIM tokens and the role
 * provisioned people join as.
 *
 *   store       POST   {workspace}/settings/scim/tokens          #[Audited]
 *   destroy     DELETE {workspace}/settings/scim/tokens/{token}  #[Audited]
 *   updateRole  PUT    {workspace}/settings/scim/role            #[Audited]
 */
import { sql, type RawBuilder } from 'kysely';
import { Gate } from '@/server/auth/gate';
import { driver } from '@/server/db';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { ScimGroup } from '@/server/scim/Models/ScimGroup';
import { ScimUser } from '@/server/scim/Models/ScimUser';
import { WorkspaceScimToken } from '@/server/scim/Models/WorkspaceScimToken';
import { Scim } from '@/server/scim/Scim';
import { ScimMembership } from '@/server/scim/ScimMembership';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { RoleChoice } from '@/server/support/Workspaces/RoleChoice';
import { Inertia } from '../../../../../inertia';
import { back } from '../../../../../redirect';
import { abortUnless, json } from '../../../../../responses';
import type { Handler } from '../../../../../types';

export const audit: ControllerAudit = { store: Audited, destroy: Audited, updateRole: Audited };

/** Laravel's JSON path column `meta->via`, per driver. */
function metaVia(): RawBuilder<unknown> {
    if (driver() === 'pgsql') return sql`("meta"->>'via')`;
    if (driver() === 'mysql' || driver() === 'mariadb') return sql`json_unquote(json_extract(\`meta\`, '$."via"'))`;
    return sql`json_extract("meta", '$."via"')`;
}

export async function props(workspace: Workspace): Promise<Record<string, unknown>> {
    const tokens = await WorkspaceScimToken.forWorkspace(workspace)
        .scope('active')
        .with({ creator: (q) => q.select('id', 'name') })
        .latest('id')
        .get();

    const events = await Activity.query()
        .where('workspace_id', workspace.id)
        .where((q) => q.where('action', 'like', 'scim.%').orWhereRaw(sql`${metaVia()} = ${'scim'}`))
        .with('machine')
        .latest('id')
        .limit(10)
        .get();

    const eventRows: Record<string, unknown>[] = [];
    for (const a of events) {
        eventRows.push({
            id: a.id,
            text: await ActivityLine.sentence(a),
            tone: ActivityLine.describe(a, false).tone,
            at: a.created_at?.toIso8601String() ?? null,
        });
    }

    return {
        available: workspace.hasScim(),
        baseUrl: Scim.baseUrl(workspace),
        tokens: tokens.map((token) => ({
            id: token.id,
            name: token.name,
            prefix: token.token_prefix,
            createdBy: (token.getRelation('creator') as User | null)?.name ?? null,
            createdAt: token.created_at?.toIso8601String() ?? null,
            lastUsedAt: token.last_used_at?.toIso8601String() ?? null,
        })),
        defaultRole: RoleChoice.value(workspace.scim_default_role ?? 'member', workspace.hasCustomRoles() ? (workspace.scim_default_custom_role_id ?? null) : null),
        verifiedDomains: (await workspace.emailDomains().whereNotNull('verified_at').pluck('domain')).map(String),
        users: await ScimUser.forWorkspace(workspace).where('active', true).count(),
        groups: await ScimGroup.forWorkspace(workspace).count(),
        events: eventRows,
    };
}

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMembers', workspace);
    const data = await req.validate({ name: ['required', 'string', 'max:80'] });

    if (!workspace.hasScim()) {
        return json({ errors: { name: ['Provisioning with SCIM needs a plan. Choose one first.'] } }, 422);
    }
    if ((await WorkspaceScimToken.forWorkspace(workspace).scope('active').count()) >= WorkspaceScimToken.MAX) {
        return json({ errors: { name: [`There are ${WorkspaceScimToken.MAX} SCIM tokens here. Revoke one you no longer use first.`] } }, 422);
    }

    const joinAs = await ScimMembership.defaultRole(workspace);
    if (!(await workspace.canGrant(req.user<User>()!, joinAs.permissions(), await Edition.withoutBilling()))) {
        return json(
            {
                errors: {
                    name: [
                        `People provisioned with SCIM join as ${joinAs.label()}, which has more access than your role. Pick a lower provisioning role first, or ask someone with that access to make the token.`,
                    ],
                },
            },
            422,
        );
    }

    const [token, secret] = await WorkspaceScimToken.issue(workspace, req.user<User>() ?? null, String(data.name).trim());
    await Activity.record(workspace, 'scim.token_create', token.name);

    return json({ id: token.id, secret, baseUrl: Scim.baseUrl(workspace) }, 201);
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const token = req.routeParameter<WorkspaceScimToken>('token');
    await Gate.authorize('manageMembers', workspace);
    abortUnless(token.workspace_id === workspace.id, 404);

    if (token.revoked_at != null) {
        AuditContext.nothingChanged();

        return back();
    }

    await token.revoke();
    await Activity.record(workspace, 'scim.token_revoke', token.name);
    Inertia.flash('toast', { type: 'success', message: `Revoked ${token.name}.` });

    return back();
};

export const updateRole: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    await Gate.authorize('manageMembers', workspace);
    await req.validate({ role: ['required', 'string'] });

    if (!workspace.hasScim()) {
        throw ValidationException.withMessages({ role: 'Provisioning with SCIM needs a plan. Choose one first.' });
    }
    const choice = await RoleChoice.parse(workspace, req.input('role'));
    if (typeof choice === 'string') throw ValidationException.withMessages({ role: choice });
    if (!(await workspace.canGrant(user, choice.permissions(), await Edition.withoutBilling()))) {
        throw ValidationException.withMessages({ role: 'You can’t give a role with more access than your own.' });
    }

    workspace.forceFill({ scim_default_role: choice.role, scim_default_custom_role_id: choice.custom?.id ?? null });
    if (!workspace.isDirty()) {
        AuditContext.nothingChanged();

        return back();
    }

    await workspace.save();
    await Activity.record(workspace, 'scim.default_role', null, null, null, { role: choice.label() });
    Inertia.flash('toast', { type: 'success', message: `People provisioned with SCIM now join as ${choice.label()}.` });

    return back();
};
