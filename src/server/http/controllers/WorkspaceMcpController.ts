/**
 * App\Http\Controllers\WorkspaceMcpController: Settings › AI and MCP, the workspace's MCP
 * keys and OAuth connections (McpToken audience `workspace`), recent tool calls and usage.
 *
 *   show     GET    {workspace}/settings/mcp
 *   store    POST   {workspace}/settings/mcp/keys                  #[Audited]
 *   destroy  DELETE {workspace}/settings/mcp/connections/{token}   #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { now } from '@/server/laravel/clock';
import { Scopes } from '@/server/mcp/Scopes';
import { Activity } from '@/server/models/Activity';
import type { McpOAuthClient } from '@/server/models/McpOAuthClient';
import { McpToken } from '@/server/models/McpToken';
import { McpToolCall } from '@/server/models/McpToolCall';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { Builder } from '@/server/orm/Builder';
import { AiFeatures } from '@/server/support/Ai/AiFeatures';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { ConsoleLock } from '@/server/support/ConsoleLock';
import { DocsUrl } from '@/server/support/Docs/DocsUrl';
import { extensions } from '@/server/support/Extensions/Extensions';
import { McpUsage } from '@/server/support/Mcp/McpUsage';
import { OAuth } from '@/server/support/Mcp/OAuth';
import { Inertia, inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';
import { props as aiProps } from './WorkspaceAiController';

export const audit: ControllerAudit = { store: Audited, destroy: Audited };

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    const seesAll = await Gate.allows('manageMembers', workspace);
    const console = new ConsoleLock(req.session());

    const tokensQuery = McpToken.query().where('workspace_id', workspace.id).where('audience', McpToken.WORKSPACE).scope('active');
    if (!seesAll) tokensQuery.where('user_id', user.id);
    const tokens = await tokensQuery
        .where((q: Builder<McpToken>) => q.where('kind', 'key').orWhere('refresh_expires_at', '>', now()))
        .with('user', 'client')
        .latest('id')
        .get();

    const callsQuery = McpToolCall.query().where('workspace_id', workspace.id).where('via', 'mcp');
    if (!seesAll) callsQuery.where('user_id', user.id);
    const calls = await callsQuery.with('token.client').latest('id').limit(40).get();

    const connections: Record<string, unknown>[] = [];
    for (const t of tokens) {
        const client = await t.related<McpOAuthClient | null>('client');
        const owner = (await t.related<User>('user'))!;
        connections.push({
            id: t.id,
            kind: t.kind,
            name: await t.label(),
            known: client ? OAuth.knownApp(client.redirect_uris?.[0] ?? '') : null,
            prefix: t.kind === 'key' ? t.token_prefix : null,
            scopes: t.scopes,
            owner: { id: owner.id, name: owner.name, email: owner.email, you: t.user_id === user.id },
            lastUsedAt: t.last_used_at?.toIso8601String() ?? null,
            createdAt: t.created_at?.toIso8601String() ?? null,
        });
    }

    const callRows: Record<string, unknown>[] = [];
    for (const c of calls) {
        const token = await c.related<McpToken | null>('token');
        callRows.push({
            id: c.id,
            tool: c.tool,
            ok: c.ok,
            error: c.error,
            arguments: c.arguments,
            via: token ? await token.label() : null,
            durationMs: c.duration_ms,
            at: c.created_at?.toIso8601String() ?? null,
        });
    }

    return inertia('workspace/settings/Mcp', {
        workspace: await workspace.toPageProps(),
        mcpUrl: OAuth.resource(workspace),
        guideUrl: DocsUrl.page('guides', 'ai-apps-setup'),
        termsAccepted: user.mcp_terms_accepted_at != null,
        twoFactor: user.hasEnabledTwoFactorAuthentication(),
        consoleUnlocked: await console.isUnlocked(user),
        ai: await aiProps(workspace, await Gate.allows('manageSettings', workspace)),
        aiModels: Inertia.defer(() => AiFeatures.props(workspace)),
        canChange: await workspace.allows(user, WorkspacePermission.ManageMachines),
        seesAll,
        scopes: Scopes.describe(),
        mcpCalls: await McpUsage.summary(workspace),
        billingUrl: extensions().upgradeUrl(workspace),
        canManageBilling: await Gate.allows('manageBilling', workspace),
        connections,
        calls: callRows,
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

    if (user.mcp_terms_accepted_at == null) {
        return json({ message: 'Accept the MCP terms first: it’s experimental and can change real machines.' }, 422);
    }
    if (data.access === 'commands' && !user.hasEnabledTwoFactorAuthentication()) {
        return json({ errors: { access: ['Running commands needs two-factor authentication on your account.'] } }, 422);
    }
    if (data.access === 'commands') {
        const error = await console.confirm(user, (data.code ?? null) as string | null);
        if (error !== null) return json({ errors: { code: [error] }, code: 'console_locked' }, 422);
    }
    const count = await McpToken.query().where('workspace_id', workspace.id).where('user_id', user.id).where('audience', McpToken.WORKSPACE).where('kind', 'key').scope('active').count();
    if (count >= 20) {
        return json({ errors: { name: ['You have 20 keys here. Revoke one you no longer use first.'] } }, 422);
    }

    const scopes = data.access === 'read' ? [Scopes.READ] : data.access === 'write' ? [Scopes.READ, Scopes.WRITE] : [...Scopes.ALL];
    const [token, secret] = await McpToken.issueKey(workspace, user, String(data.name).trim(), scopes);
    await Activity.record(workspace, 'mcp.key_create', token.name, null, null, { scopes: token.scopes });

    return json({ id: token.id, secret, scopes: token.scopes }, 201);
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const token = req.routeParameter<McpToken>('token');
    abortUnless(token.workspace_id === workspace.id, 404);
    abortUnless(token.user_id === req.user<User>()!.id || (await Gate.allows('manageMembers', workspace)), 403);

    await token.revoke();
    const label = await token.label();
    await Activity.record(workspace, 'mcp.revoke', label, null, null, { kind: token.kind, owner: token.user_id });
    Inertia.flash('toast', { type: 'success', message: token.kind === 'key' ? `Revoked ${token.name}.` : `Disconnected ${label}.` });

    return back();
};
