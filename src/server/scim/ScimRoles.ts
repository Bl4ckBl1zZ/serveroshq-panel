/**
 * App\Scim\ScimRoles (app/Scim/ScimRoles.php): the role a provisioned person's groups give
 * them, or null when no group is mapped. Upstream asks single sign-on's role mappings
 * (App\Sso\GroupRoles::resolve); that code isn't in this panel yet, so the resolver is a seam:
 * single sign-on sets it with ScimRoles.resolveWith(...) when it boots, and tests use fake().
 */
import type { Workspace } from '@/server/models/Workspace';
import type { RoleChoice } from '@/server/support/Workspaces/RoleChoice';

type Resolver = (workspace: Workspace, groupNames: string[]) => RoleChoice | null | Promise<RoleChoice | null>;

let resolver: Resolver | null = null;
let fake: Resolver | null = null;

export const ScimRoles = {
    phpClass: 'App\\Scim\\ScimRoles',

    async for(workspace: Workspace, groupNames: string[]): Promise<RoleChoice | null> {
        const resolve = fake ?? resolver;

        return resolve === null ? null : await resolve(workspace, groupNames);
    },

    /** Where group to role mappings come from (single sign-on's GroupRoles.resolve). */
    resolveWith(resolve: Resolver | null): void {
        resolver = resolve;
    },

    fake(resolve: Resolver | null): void {
        fake = resolve;
    },
};
