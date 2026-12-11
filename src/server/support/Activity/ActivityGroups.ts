/**
 * App\Support\Activity\ActivityGroups (app/Support/Activity/ActivityGroups.php):
 * the kinds of action the Activity page filters by, matched on the action's prefix.
 *
 *   ActivityGroups.of('service.deploy')   // 'deploys'
 *   ActivityGroups.scope(query, 'backups')
 */
import { __ } from '@/server/laravel/translator';
import { sql } from 'kysely';
import type { Builder } from '@/server/orm/Builder';
import type { Model } from '@/server/orm/Model';

type Group = readonly [label: string, patterns: readonly string[], except?: readonly string[]];

const GROUPS = {
    deploys: ['Deploys and apps', ['service.deploy', 'service.rollback', 'app.', 'github.', 'registry.', 'project.', 'import.']],
    services: ['Services', ['service.', 'service_group.', 'external_service.'], ['service.deploy', 'service.rollback']],
    machines: ['Machines and console', ['machine.', 'machines.', 'cloud.', 'machine_group.', 'tag.', 'tags.', 'machine_policy.', 'updates.', 'daemon.', 'console.', 'file.', 'job.']],
    monitors: ['Monitors and alerts', ['monitor.', 'alerts.', 'issues.', 'status_page.']],
    backups: ['Backups', ['backup.', 'backups.', 'backup_destination.']],
    workflows: ['Workflows, agents and fixes', ['workflow.', 'fix.', 'agent.']],
    members: ['Members and roles', ['member.', 'role.']],
    workspace: ['Workspace and billing', ['workspace.', 'plan.', 'billing.', 'domain.', 'panel.', 'integration.']],
    security: ['Security, MCP and API', ['security.', 'sign_in.', 'sso.', 'email_domain.', 'mcp.', 'ai.', 'api.', 'scim.', 'activity.', 'secret.']],
} as const satisfies Record<string, Group>;

export type ActivityGroup = keyof typeof GROUPS;

function matches(action: string, pattern: string): boolean {
    return pattern.endsWith('.') ? action.startsWith(pattern) : action === pattern;
}

export const ActivityGroups = {
    GROUPS: GROUPS as Record<ActivityGroup, Group>,

    of(action: string): ActivityGroup | null {
        for (const [key, group] of Object.entries(GROUPS) as [ActivityGroup, Group][]) {
            if ((group[2] ?? []).includes(action)) continue;
            if (group[1].some((pattern) => matches(action, pattern))) return key;
        }
        return null;
    },

    options(): { value: string; label: string }[] {
        return (Object.entries(GROUPS) as [ActivityGroup, Group][]).map(([key, [label]]) => ({ value: key, label: __(label) }));
    },

    scope<T extends Model>(query: Builder<T>, group: ActivityGroup): void {
        const [, patterns, except] = GROUPS[group] as Group;
        query.where((q: Builder<T>) => {
            for (const pattern of patterns) {
                if (pattern.endsWith('.')) q.orWhereRaw(sql`substr(action, 1, ${pattern.length}) = ${pattern}`);
                else q.orWhere('action', pattern);
            }
        });
        if (except !== undefined && except.length > 0) query.whereNotIn('action', [...except]);
    },
};
