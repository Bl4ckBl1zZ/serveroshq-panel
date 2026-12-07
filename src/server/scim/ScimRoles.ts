/**
 * App\Scim\ScimRoles (app/Scim/ScimRoles.php): the role a provisioned person's groups give
 * them, from single sign-on's role mappings (App\Sso\GroupRoles::resolve), or null when no
 * group is mapped. Tests can fake it.
 */
import type { Workspace } from '@/server/models/Workspace';
import { GroupRoles } from '@/server/sso/GroupRoles';
import type { RoleChoice } from '@/server/support/Workspaces/RoleChoice';

type Resolver = (workspace: Workspace, groupNames: string[]) => RoleChoice | null | Promise<RoleChoice | null>;

let fake: Resolver | null = null;

export const ScimRoles = {
    phpClass: 'App\\Scim\\ScimRoles',

    async for(workspace: Workspace, groupNames: string[]): Promise<RoleChoice | null> {
        if (fake !== null) return await fake(workspace, groupNames);

        return GroupRoles.resolve(workspace, groupNames);
    },

    fake(resolve: Resolver | null): void {
        fake = resolve;
    },
};
