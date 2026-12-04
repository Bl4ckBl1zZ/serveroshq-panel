/**
 * App\Enums\WorkspacePermission.
 *
 * `offered()` takes Edition::withoutBilling() as an argument: it depends on the
 * Extensions upgrade link, which lives with the extensions port.
 */
import { backedEnum, type EnumValue } from './enum';

const cases = {
    ManageBilling: 'manage-billing',
    ManageSettings: 'manage-settings',
    ManageMembers: 'manage-members',
    ManageMachines: 'manage-machines',
} as const;
type P = (typeof cases)[keyof typeof cases];

export const WorkspacePermission = backedEnum('App\\Enums\\WorkspacePermission', cases, {
    /** PHP offered(): pass `Edition::withoutBilling()`. */
    offered(withoutBilling: boolean): P[] {
        return withoutBilling ? [cases.ManageSettings, cases.ManageMembers, cases.ManageMachines] : Object.values(cases);
    },

    label(permission: P): string {
        return {
            'manage-billing': 'Change plan and billing',
            'manage-settings': 'Edit workspace settings',
            'manage-members': 'Invite and manage members',
            'manage-machines': 'Connect and manage machines',
        }[permission];
    },
});
export type WorkspacePermission = EnumValue<typeof WorkspacePermission>;
