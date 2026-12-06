/**
 * App\Scim\ScimCeiling (app/Scim/ScimCeiling.php): a SCIM token works for whoever made it, so
 * it gives and takes away no more access than they could in the dashboard. Outside a SCIM
 * request there is no ceiling.
 *
 *   await ScimCeiling.within(token, () => next(req));
 *   await ScimCeiling.require(choice.permissions(), `add people as ${choice.label()}`);
 *
 * PHP keeps the ceiling in a static (one request per process); here it is kept per async
 * context, so concurrent requests never see each other's.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Edition } from '@/server/support/Edition';
import type { WorkspaceScimToken } from './Models/WorkspaceScimToken';
import { ScimException } from './ScimException';

const shared = globalThis as unknown as Record<symbol, AsyncLocalStorage<{ held: WorkspacePermission[] | null }> | undefined>;
const storage = (shared[Symbol.for('serveros.scim.ceiling')] ??= new AsyncLocalStorage<{ held: WorkspacePermission[] | null }>());

export const ScimCeiling = {
    phpClass: 'App\\Scim\\ScimCeiling',

    async within<T>(token: WorkspaceScimToken, work: () => T | Promise<T>): Promise<T> {
        const held = await ScimCeiling.of(token);

        return storage.run({ held }, async () => await work());
    },

    /**
     * What the token's maker had when they made it, less anything they have lost since. Once
     * they have left the workspace, only a token made with an Admin's access keeps working.
     */
    async of(token: WorkspaceScimToken): Promise<WorkspacePermission[]> {
        const workspace = (token.relationLoaded('workspace') ? token.getRelation('workspace') : await token.related('workspace')) as Workspace;
        const maker = (await token.related<User | null>('creator')) ?? null;
        const now = maker !== null && (await workspace.hasMember(maker)) ? await workspace.permissionsOf(maker) : null;

        if (token.ceiling === null || token.ceiling === undefined) return now ?? [];

        const then = token.ceiling.map((p) => WorkspacePermission.tryFrom(p)).filter((p): p is WorkspacePermission => p !== null);
        if (now === null) return WorkspaceRole.permissions(WorkspaceRole.Admin).every((p) => then.includes(p)) ? then : [];

        return then.filter((p) => now.includes(p));
    },

    async covers(permissions: WorkspacePermission[]): Promise<boolean> {
        const held = storage.getStore()?.held ?? null;
        if (held === null) return true;
        const offered = WorkspacePermission.offered(await Edition.withoutBilling());

        return permissions.every((permission) => !offered.includes(permission) || held.includes(permission));
    },

    async require(permissions: WorkspacePermission[], doing: string): Promise<void> {
        if (!(await ScimCeiling.covers(permissions))) {
            throw new ScimException(403, `This SCIM token can’t ${doing}: whoever made it has less access than that. Ask someone with that access to make a new token.`, 'mutability');
        }
    },
};
