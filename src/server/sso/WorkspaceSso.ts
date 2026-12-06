/** App\Sso\WorkspaceSso (app/Sso/WorkspaceSso.php): a workspace's connections, and whether a session meets its Require SSO rule. */
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { SsoIdentity } from './models/SsoIdentity';
import { WorkspaceSsoConnection } from './models/WorkspaceSsoConnection';

export class WorkspaceSso {
    static phpClass = 'App\\Sso\\WorkspaceSso';

    static async connectionForEmail(workspace: Workspace, email: string): Promise<WorkspaceSsoConnection | null> {
        const at = email.lastIndexOf('@');
        if (at === -1) return null;
        const domain = email.slice(at + 1).toLowerCase();
        const connection = await WorkspaceSsoConnection.forWorkspace(workspace)
            .where('enabled', true)
            .whereHas('domains', (query) => query.where('domain', domain).whereNotNull('verified_at'))
            .first();
        return connection?.isConfigured() ? connection : null;
    }

    static async usableConnections(workspace: Workspace): Promise<WorkspaceSsoConnection[]> {
        return (await WorkspaceSsoConnection.forWorkspace(workspace).where('enabled', true).get()).filter((connection) => connection.isConfigured());
    }

    static async signedInThrough(workspace: Workspace, connectionId: number | null): Promise<boolean> {
        if (connectionId === null || !workspace.hasSso()) return false;
        return WorkspaceSsoConnection.forWorkspace(workspace).whereKey(connectionId).where('enabled', true).exists();
    }

    /**
     * Whether someone could get in at all while SSO is required: they have signed in through a connection that is
     * still on. Keys and tokens are held to this, as they have no session to ask.
     */
    static async couldSatisfy(workspace: Workspace, user: User): Promise<boolean> {
        if (!workspace.require_sso || workspace.owner_id === user.id || !workspace.hasSso()) return true;

        return SsoIdentity.query()
            .where('user_id', user.id)
            .whereIn('connection_id', WorkspaceSsoConnection.forWorkspace(workspace).where('enabled', true).reorder().select('id'))
            .exists();
    }

    static async satisfies(workspace: Workspace, user: User, via: string | null, connectionId: number | null): Promise<boolean> {
        if (!workspace.require_sso || workspace.owner_id === user.id || !workspace.hasSso()) return true;
        return via === 'sso' && (await WorkspaceSso.signedInThrough(workspace, connectionId));
    }
}
