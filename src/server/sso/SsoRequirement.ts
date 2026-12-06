/**
 * App\Sso\SsoRequirement (app/Sso/SsoRequirement.php): an email on a verified domain of a
 * workspace that requires SSO signs in through its connection; the sign-in page is told where
 * (the `sso_steer` flash, shown by SsoSteer).
 */
import type { Request } from '@/server/http/Request';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { WorkspaceSsoConnection } from './models/WorkspaceSsoConnection';
import { WorkspaceSso } from './WorkspaceSso';

export class SsoRequirement {
    static phpClass = 'App\\Sso\\SsoRequirement';

    static readonly FLASH = 'sso_steer';

    static async workspaceFor(email: string): Promise<Workspace | null> {
        const connection = await SsoRequirement.connectionFor(email);
        return connection === null ? null : await connection.related<Workspace>('workspace');
    }

    static async connectionFor(email: string): Promise<WorkspaceSsoConnection | null> {
        const at = email.lastIndexOf('@');
        if (at === -1) return null;
        const domain = await WorkspaceEmailDomain.query().where('domain', email.slice(at + 1).toLowerCase()).whereNotNull('verified_at').first();
        const workspace = domain === null ? null : await domain.related<Workspace | null>('workspace');
        if (!workspace || !workspace.require_sso || !workspace.hasSso()) return null;
        return WorkspaceSso.connectionForEmail(workspace, email.toLowerCase());
    }

    static async steer(user: User | null, email: string): Promise<Workspace | null> {
        const workspace = await SsoRequirement.workspaceFor(email.trim().toLowerCase());
        if (workspace === null || (user !== null && workspace.owner_id === user.id)) return null;
        return workspace;
    }

    static message(workspace: Workspace): string {
        return `${workspace.name} signs in with SSO.`;
    }

    static async flash(req: Request, workspace: Workspace, email: string | null = null): Promise<void> {
        const connection = email !== null ? await WorkspaceSso.connectionForEmail(workspace, email.trim().toLowerCase()) : null;
        if (req.hasSession()) {
            req.session().flash(SsoRequirement.FLASH, {
                workspace: workspace.name,
                url: connection !== null ? await connection.connectionStartUrl() : WorkspaceSsoConnection.startUrl(workspace),
            });
        }
    }
}
