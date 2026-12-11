/** App\Enums\Feature: what a workspace may use. Ask the workspace (`workspace.hasFeature(Feature.Sso)`), not the plan. */
import { backedEnum, type EnumValue } from './enum';

export const Feature = backedEnum('App\\Enums\\Feature', {
    StaffRoles: 'staff_roles',
    CustomRoles: 'custom_roles',
    Sso: 'sso',
    Scim: 'scim',
    CustomDomains: 'custom_domains',
    OwnLogStorage: 'own_log_storage',
    FleetStatusPage: 'fleet_status_page',
    StatusPages: 'status_pages',
    Automations: 'automations',
    LoadBalancing: 'load_balancing',
    ElasticScaling: 'elastic_scaling',
});
export type Feature = EnumValue<typeof Feature>;
