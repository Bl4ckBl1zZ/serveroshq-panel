/**
 * App\Http\Controllers\WorkspaceApiController: Settings › API, the workspace's REST API keys
 * (McpToken audience `api`) and its recent requests.
 *
 *   show     GET    {workspace}/settings/api
 *   store    POST   {workspace}/settings/api/keys          #[Audited]
 *   destroy  DELETE {workspace}/settings/api/keys/{key}    #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { Limit } from '@/server/enums/Limit';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { config } from '@/server/laravel/config';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import { McpToken } from '@/server/models/McpToken';
import { McpToolCall } from '@/server/models/McpToolCall';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { ConsoleLock } from '@/server/support/ConsoleLock';
import { DocsUrl } from '@/server/support/Docs/DocsUrl';
import { Inertia, inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless, json } from '../responses';
import { route } from '../router';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, destroy: Audited };

export const MAX_KEYS = 20;

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    const seesAll = await Gate.allows('manageMembers', workspace);
    const console = new ConsoleLock(req.session());

    const keysQuery = McpToken.query().where('workspace_id', workspace.id).where('audience', McpToken.API).scope('active');
    if (!seesAll) keysQuery.where('user_id', user.id);
    const keys = await keysQuery.with('user').latest('id').get();

    const requestsQuery = McpToolCall.query().where('workspace_id', workspace.id).where('via', 'api');
    if (!seesAll) requestsQuery.where('user_id', user.id);
    const requests = await requestsQuery.with('token').latest('id').limit(50).get();

    const keyRows: Record<string, unknown>[] = [];
    for (const k of keys) {
        const owner = (await k.related<User>('user'))!;
        keyRows.push({
            id: k.id,
            name: k.name,
            prefix: k.token_prefix,
            scopes: k.scopes,
            owner: { id: owner.id, name: owner.name, you: k.user_id === user.id },
            lastUsedAt: k.last_used_at?.toIso8601String() ?? null,
            createdAt: k.created_at?.toIso8601String() ?? null,
        });
    }

    const requestRows: Record<string, unknown>[] = [];
    for (const c of requests) {
        requestRows.push({
            id: c.id,
            tool: c.tool,
            status: c.status,
            error: c.error,
            key: (await c.related<McpToken | null>('token'))?.name ?? null,
            durationMs: c.duration_ms,
            at: c.created_at?.toIso8601String() ?? null,
        });
    }

    return inertia('workspace/settings/Api', {
        workspace: await workspace.toPageProps(),
        baseUrl: String(config('app.url') ?? '').replace(/\/+$/, '') + '/api/v1',
        openapiUrl: route('api.v1.openapi'),
        guideUrl: DocsUrl.page('guides', 'api'),
        referenceUrl: DocsUrl.page('reference', 'api-reference'),
        rateLimit: workspace.isActive() ? workspace.limitOf(Limit.ApiRequestsPerMinute) : null,
        twoFactor: user.hasEnabledTwoFactorAuthentication(),
        consoleUnlocked: await console.isUnlocked(user),
        canChange: await workspace.allows(user, WorkspacePermission.ManageMachines),
        seesAll,
        keys: keyRows,
        requests: requestRows,
    });
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    const console = new ConsoleLock(req.session());
    const data = await req.validate({
        name: ['required', 'string', 'max:80'],
        access: ['required', 'in:read,write,commands'],
        code: ['nullable', 'string', 'max:12'],
    });

    if (data.access !== 'read' && !(await workspace.allows(user, WorkspacePermission.ManageMachines))) {
        return json({ errors: { access: ['Your role can only make read-only keys.'] } }, 422);
    }
    if (data.access === 'commands' && !user.hasEnabledTwoFactorAuthentication()) {
        return json({ errors: { access: ['Running commands needs two-factor authentication on your account.'] } }, 422);
    }
    if (data.access === 'commands') {
        const error = await console.confirm(user, (data.code ?? null) as string | null);
        if (error !== null) return json({ errors: { code: [error] }, code: 'console_locked' }, 422);
    }
    const count = await McpToken.query().where('workspace_id', workspace.id).where('user_id', user.id).where('audience', McpToken.API).scope('active').count();
    if (count >= MAX_KEYS) {
        return json({ errors: { name: [`You have ${MAX_KEYS} keys here. Revoke one you no longer use first.`] } }, 422);
    }

    const scopes = data.access === 'read' ? [Scopes.READ] : data.access === 'write' ? [Scopes.READ, Scopes.WRITE] : [...Scopes.ALL];
    const [key, secret] = await McpToken.issueKey(workspace, user, String(data.name).trim(), scopes, McpToken.API);
    await Activity.record(workspace, 'api.key_create', key.name, null, null, { scopes: key.scopes });

    return json({ id: key.id, secret, scopes: key.scopes }, 201);
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const key = req.routeParameter<McpToken>('key');
    abortUnless(key.workspace_id === workspace.id && key.audience === McpToken.API, 404);
    abortUnless(key.user_id === req.user<User>()!.id || (await Gate.allows('manageMembers', workspace)), 403);

    await key.revoke();
    await Activity.record(workspace, 'api.key_revoke', key.name, null, null, { owner: key.user_id });
    Inertia.flash('toast', { type: 'success', message: `Revoked ${key.name}.` });

    return back();
};
