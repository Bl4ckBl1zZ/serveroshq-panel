/**
 * The SCIM half of App\Providers\IdentityServiceProvider (app/Providers/IdentityServiceProvider.php):
 * provisioning is panel code, registered when the Extensions singleton boots. It adds the
 * `scim` props to Settings › Members for people who can manage members, marks members a
 * provider keeps active as `scim: true`, and renders errors under /scim as SCIM errors.
 * The routes are in port/manifest/routes.json (routes/scim.php and the workspace settings).
 *
 * Modules load inside the callbacks, so booting Extensions doesn't import the models.
 */
import type { Extensions } from '@/server/support/Extensions/Extensions';

export function registerScim(extensions: Extensions): void {
    extensions.addPageProps('workspace/settings/Members', async (_req, workspace) => {
        if (workspace === null) return { scim: null };
        const { Gate } = await import('@/server/auth/gate');
        if (!(await Gate.allows('manageMembers', workspace))) return { scim: null };
        const { props } = await import('@/server/http/controllers/vendor/App/Scim/Http/WorkspaceScimController');

        return { scim: await props(workspace) };
    });

    extensions.addMemberProps(async (workspace, userIds) => {
        const { ScimUser } = await import('./Models/ScimUser');
        const provisioned = new Set((await ScimUser.forWorkspace(workspace).where('active', true).pluck('user_id')).map(Number));

        return Object.fromEntries(userIds.map((id) => [id, { scim: provisioned.has(id) }]));
    });

    extensions.addExceptionRenderer(async (e, req) => {
        const { Scim } = await import('./Scim');

        return Scim.renderException(e, req);
    });
}
