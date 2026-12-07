/**
 * App\Support\Mcp\WorkspaceAudience (app/Support/Mcp/WorkspaceAudience.php): the panel's own
 * OAuth audience: a workspace's MCP server. Extensions loads this module early, so everything
 * past key() imports what it needs lazily (a top-level import would make a cycle).
 */
import { scoped } from '@/server/context';
import type { Request } from '@/server/http/Request';
import type { HttpResponse } from '@/server/http/responses';
import type { McpOAuthClient } from '@/server/models/McpOAuthClient';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { OAuthAudience } from './OAuthAudience';
import { OAuthConsent } from './OAuthConsent';
import { OAuthGrant } from './OAuthGrant';

const READ = 'workspace:read';
const WRITE = 'workspace:write';
const COMMANDS = 'workspace:commands';
const ALL = [READ, WRITE, COMMANDS];

function request(): Request {
    return scoped<Request>('request')!;
}

async function signedInAsRequired(workspace: Workspace, user: User): Promise<boolean> {
    const { GoogleTeamAccess } = await import('@/server/support/Auth/GoogleTeamAccess');
    const req = scoped<Request>('request');
    const session = req?.hasSession() ? req.session() : null;
    const via = session?.get(GoogleTeamAccess.VIA, null);
    const hd = session?.get(GoogleTeamAccess.HD, null);
    return workspace.satisfiesGoogleSignIn(user, typeof via === 'string' ? via : null, typeof hd === 'string' ? hd : null);
}

export class WorkspaceAudience extends OAuthAudience {
    key(): string {
        // McpToken::WORKSPACE
        return 'workspace';
    }

    scopes(): string[] {
        return [...ALL];
    }

    describe(): Record<string, { label: string; description: string }> {
        return {
            [READ]: { label: 'See your workspace', description: 'Machines, services, monitors, status pages, workflows, backups, logs and activity.' },
            [WRITE]: { label: 'Make changes', description: 'Deploy, restart, rename, organise, and change settings, as far as your role allows.' },
            [COMMANDS]: { label: 'Run commands', description: 'Run shell commands inside your containers. Needs two-factor authentication.' },
        };
    }

    normalise(requested: string | string[] | null): string[] {
        const list = Array.isArray(requested) ? requested : String(requested ?? '').trim().split(/\s+/).filter((s) => s !== '');
        const wanted = new Set<string>([READ, ...list]);
        let scopes = ALL.filter((s) => wanted.has(s));
        if (scopes.includes(COMMANDS) && !scopes.includes(WRITE)) scopes = scopes.filter((s) => s !== COMMANDS);
        return scopes;
    }

    async claims(resource: unknown): Promise<boolean> {
        if (resource === null || resource === undefined) return true;
        if (typeof resource !== 'string') return false;
        const { OAuth } = await import('./OAuth');
        return (await OAuth.workspaceFor(resource)) !== null;
    }

    async consent(req: Request, user: User, resource: unknown): Promise<OAuthConsent | HttpResponse> {
        const { OAuth } = await import('./OAuth');
        const { OAuthPage } = await import('./OAuthPage');
        const { WorkspaceRole } = await import('@/server/enums/WorkspaceRole');
        const { WorkspacePermission } = await import('@/server/enums/WorkspacePermission');

        let workspaces = (await user.workspaces().orderBy('name').get()) as Workspace[];
        if (resource !== null && resource !== undefined) {
            const workspace = await OAuth.workspaceFor(typeof resource === 'string' ? resource : null);
            if (workspace === null || !workspaces.some((w) => w.id === workspace.id)) {
                return OAuthPage.problem(
                    `You’re signed in as ${user.email}, who isn’t a member of the workspace this app asked for. Sign in as someone who is, or ask to be invited.`,
                    req,
                );
            }
            if (!(await signedInAsRequired(workspace, user))) {
                return OAuthPage.problem(`${workspace.name} asks you to sign in with Google using your company account. Sign out, sign in that way, then connect again.`, req);
            }
            const why = await workspace.signInRefusal(user, req);
            if (why !== null) {
                return OAuthPage.problem(`${why} Sign out, sign in that way, then connect again.`, req);
            }
            workspaces = workspaces.filter((w) => w.id === workspace.id);
        }
        if (workspaces.length === 0) {
            return OAuthPage.problem('You’re not in any workspace yet. Create one first, then connect again.', req);
        }
        const signedIn: Workspace[] = [];
        for (const w of workspaces) if (await signedInAsRequired(w, user)) signedIn.push(w);
        if (signedIn.length === 0) {
            return OAuthPage.problem('Your workspaces ask you to sign in with Google using your company account. Sign out, sign in that way, then connect again.', req);
        }
        const allowed: Workspace[] = [];
        const refusals: string[] = [];
        for (const w of signedIn) {
            const why = await w.signInRefusal(user, req);
            if (why === null) allowed.push(w);
            else refusals.push(why);
        }
        if (allowed.length === 0) {
            return OAuthPage.problem(`${refusals[0]} Sign out, sign in that way, then connect again.`, req);
        }

        const scope = req.query.scope;
        const requested = this.normalise(scope === undefined ? ALL.join(' ') : scope === null ? '' : String(scope));

        const rows: Record<string, unknown>[] = [];
        for (const w of allowed) {
            const role = await w.roleOf(user);
            rows.push({
                id: w.id,
                name: w.name,
                host: w.address(),
                role: role === null ? null : WorkspaceRole.label(role),
                canChange: await w.allows(user, WorkspacePermission.ManageMachines),
            });
        }

        return new OAuthConsent(
            {
                scopes: requested,
                workspace: resource !== null && resource !== undefined ? allowed[0].id : null,
                resource: typeof resource === 'string' ? resource : null,
            },
            {
                workspaces: rows,
                fixedWorkspace: resource !== null && resource !== undefined,
                requested,
                scopes: this.describe(),
                twoFactor: user.hasEnabledTwoFactorAuthentication(),
                account: user.email,
            },
        );
    }

    async approve(user: User, pending: Record<string, unknown>, choices: Record<string, unknown>): Promise<OAuthGrant | HttpResponse> {
        const { OAuth } = await import('./OAuth');
        const { back } = await import('@/server/http/redirect');
        const { ConsoleLock } = await import('@/server/support/ConsoleLock');
        const req = request();

        const id = pending.workspace ?? choices.workspace ?? 0;
        const workspace = (await user.workspaces().whereKey(id).first()) as Workspace | null;
        if (workspace === null) {
            return back().withErrors({ workspace: 'Choose a workspace you’re a member of.' });
        }
        if (!(await workspace.satisfiesTwoFactor(user, req))) {
            return back().withErrors({
                workspace: (await user.passkeys().exists())
                    ? `${workspace.name} requires two-factor sign-in. Confirm it’s you with your passkey in ServerOS, or set up an authenticator app.`
                    : `${workspace.name} requires two-factor sign-in; set it up first.`,
            });
        }
        if (!(await signedInAsRequired(workspace, user))) {
            return back().withErrors({ workspace: `${workspace.name} asks you to sign in with Google using your company account.` });
        }
        const why = await workspace.signInRefusal(user, req);
        if (why !== null) {
            return back().withErrors({ workspace: why });
        }

        const { WorkspacePermission } = await import('@/server/enums/WorkspacePermission');
        const asked = (pending.scopes ?? []) as string[];
        const scopes = [READ];
        if (truthy(choices.write) && asked.includes(WRITE) && (await workspace.allows(user, WorkspacePermission.ManageMachines))) {
            scopes.push(WRITE);
            if (truthy(choices.commands) && asked.includes(COMMANDS)) {
                if (!user.hasEnabledTwoFactorAuthentication()) {
                    return back().withErrors({ commands: 'Running commands needs two-factor authentication on your account.' });
                }
                if (!(await new ConsoleLock(req.session()).unlockedWith(user, choices.code ?? null))) {
                    return back().withErrors({ commands: 'Enter the code from your authenticator app to allow running commands.' });
                }
                scopes.push(COMMANDS);
            }
        }

        return new OAuthGrant(scopes, await OAuth.resourceFor(workspace, pending.resource ?? null), workspace);
    }

    override async approved(user: User, client: McpOAuthClient, grant: OAuthGrant): Promise<void> {
        if (grant.workspace !== null) {
            const { Activity } = await import('@/server/models/Activity');
            await Activity.record(grant.workspace, 'mcp.connect', client.name, null, user, { scopes: grant.scopes });
        }
    }
}

/** PHP truthiness for a form value. */
function truthy(value: unknown): boolean {
    return !(value === undefined || value === null || value === false || value === 0 || value === '' || value === '0' || (Array.isArray(value) && value.length === 0));
}
