/**
 * App\Http\Controllers\WorkspaceRegistryController (app/Http/Controllers/WorkspaceRegistryController.php):
 * logins for container registries, for deploying private images. Kept in the dashboard
 * only: the password never passes through an AI app.
 *
 *   store    POST    {workspace}/settings/registries             workspace.registries.store    #[Audited]
 *   destroy  DELETE  {workspace}/settings/registries/{registry}  workspace.registries.destroy  #[Audited]
 *   props(workspace)  the rows Settings › General shows
 */
import { Gate } from '@/server/auth/gate';
import { Activity } from '@/server/models/Activity';
import { ContainerRegistry } from '@/server/models/ContainerRegistry';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, destroy: Audited };

export const MAX = 20;

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);

    req.merge({ host: ContainerRegistry.normalizeHost(req.input('host')) });
    const data = await req.validate(
        {
            host: ['required', 'string', 'max:253', `regex:${ContainerRegistry.HOST_PATTERN}`],
            username: ['required', 'string', 'max:255', 'not_regex:/[:\\s]/'],
            password: ['required', 'string', 'max:4096'],
        },
        {
            'host.regex': 'Enter the registry’s address, like ghcr.io or registry.example.com:5000.',
            'username.not_regex': 'A username can’t have spaces or a colon in it.',
        },
    );

    let registry = (await workspace.containerRegistries().where('host', data.host).first()) as ContainerRegistry | null;
    if (registry === null && (await workspace.containerRegistries().count()) >= MAX) {
        return back().withErrors({ host: `A workspace can keep up to ${MAX} registry logins.` });
    }

    registry ??= workspace.containerRegistries().make({ host: data.host }) as ContainerRegistry;
    await registry
        .fill({ username: data.username, password: data.password, user_id: req.user<User>()!.id })
        .forceFill({ integration_id: null })
        .save();
    await Activity.record(workspace, registry.wasRecentlyCreated ? 'registry.add' : 'registry.update', registry.host, null, null, { username: registry.username });
    Inertia.flash('toast', { type: 'success', message: `Saved the login for ${registry.label()}. Deploys pull from it with this login.` });

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const registry = req.routeParameter<ContainerRegistry>('registry');
    await Gate.authorize('manageMachines', workspace);
    abortUnless(registry.workspace_id === workspace.id, 404);

    await registry.delete();
    await Activity.record(workspace, 'registry.remove', registry.host);

    return back();
};

/** WorkspaceRegistryController::props(): the logins, never their passwords. */
export async function props(workspace: Workspace): Promise<{ id: number; host: string; label: string; username: string; addedAt: string | null; integration: number | null }[]> {
    return ((await workspace.containerRegistries().orderBy('host').get()) as ContainerRegistry[]).map((registry) => ({
        id: registry.id,
        host: registry.host,
        label: registry.label(),
        username: registry.username,
        addedAt: registry.created_at?.toIso8601String() ?? null,
        integration: registry.integration_id ?? null,
    }));
}
