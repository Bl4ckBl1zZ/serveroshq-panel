/**
 * Relations that carry a where, order or pivot columns on top of their keys
 * (Models.test.ts checks only class and keys). Each compiles to the SQL
 * Eloquent builds for the same relation, and a few are run against rows.
 */
import { describe, expect, it } from 'vitest';
import { travelTo } from '@/server/laravel/clock';
import { AgentTask, Machine, Monitor, MonitorIncident, PackageRollout, Project, ProjectEnvironment, StatusIncident, Tag, User, Workflow, Workspace } from '@/server/models';
import type { Model } from '@/server/orm/Model';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';

type Compiles = { toSql(): { sql: string } };

function owner<M extends Model>(cls: new () => M): M {
    const model = new cls();
    model.setAttribute('id', 1);
    return model;
}

const sqlOf = (relation: unknown) => (relation as Compiles).toSql().sql;

const PIVOT_TAGS = 'select "tags".*, "taggables"."taggable_id" as "pivot_taggable_id", "taggables"."tag_id" as "pivot_tag_id", "taggables"."taggable_type" as "pivot_taggable_type" from "tags" inner join "taggables" on "taggables"."tag_id" = "tags"."id" where ("taggables"."taggable_id" = ? and "taggables"."taggable_type" = ?) order by "tags"."key" asc';

const CASES: [string, () => unknown, string][] = [
    ['User notifications', () => owner(User).notifications(), 'select "notifications".* from "notifications" where ("notifications"."notifiable_id" = ? and "notifications"."notifiable_type" = ?) order by "created_at" desc'],
    ['User workspaces', () => owner(User).workspaces(), 'select "workspaces".*, "user_workspace"."user_id" as "pivot_user_id", "user_workspace"."workspace_id" as "pivot_workspace_id", "user_workspace"."role" as "pivot_role", "user_workspace"."pinned_at" as "pivot_pinned_at", "user_workspace"."created_at" as "pivot_created_at", "user_workspace"."updated_at" as "pivot_updated_at" from "workspaces" inner join "user_workspace" on "user_workspace"."workspace_id" = "workspaces"."id" where "user_workspace"."user_id" = ?'],
    ['Workspace members', () => owner(Workspace).members(), 'select "users".*, "user_workspace"."workspace_id" as "pivot_workspace_id", "user_workspace"."user_id" as "pivot_user_id", "user_workspace"."role" as "pivot_role", "user_workspace"."custom_role_id" as "pivot_custom_role_id", "user_workspace"."created_at" as "pivot_created_at", "user_workspace"."updated_at" as "pivot_updated_at" from "users" inner join "user_workspace" on "user_workspace"."user_id" = "users"."id" where "user_workspace"."workspace_id" = ?'],
    ['Workspace workflows', () => owner(Workspace).workflows(), 'select "workflows".* from "workflows" where ("workflows"."workspace_id" = ? and "internal" = ?)'],
    ['Workspace countedMachines', () => owner(Workspace).countedMachines(), 'select "machines".* from "machines" where ("machines"."workspace_id" = ? and "hosted_by" is null)'],
    ['Workspace tags', () => owner(Workspace).tags(), 'select "tags".* from "tags" where "tags"."workspace_id" = ? order by "key" asc'],
    ['Workspace customRoles', () => owner(Workspace).customRoles(), 'select "workspace_custom_roles".* from "workspace_custom_roles" where "workspace_custom_roles"."workspace_id" = ? order by "name" asc'],
    ['Workspace emailDomains', () => owner(Workspace).emailDomains(), 'select "workspace_email_domains".* from "workspace_email_domains" where "workspace_email_domains"."workspace_id" = ? order by "domain" asc'],
    ['Monitor openIncident', () => owner(Monitor).openIncident(), 'select "monitor_incidents".* from "monitor_incidents" where ("monitor_incidents"."monitor_id" = ? and "resolved_at" is null) order by "started_at" desc'],
    ['Project environments', () => owner(Project).environments(), 'select "project_environments".* from "project_environments" where ("project_environments"."project_id" = ? and "removing_at" is null) order by "position" asc, "id" asc'],
    ['Project tags', () => owner(Project).tags(), PIVOT_TAGS],
    ['Machine tags', () => owner(Machine).tags(), PIVOT_TAGS],
    ['StatusIncident updates', () => owner(StatusIncident).updates(), 'select "status_incident_updates".* from "status_incident_updates" where "status_incident_updates"."status_incident_id" = ? order by "created_at" desc, "id" desc'],
    ['AgentTask queued', () => owner(AgentTask).queued(), 'select "agent_task_queue".* from "agent_task_queue" where "agent_task_queue"."agent_task_id" = ? order by "id" asc'],
    ['PackageRollout targets', () => owner(PackageRollout).targets(), 'select "package_rollout_machines".* from "package_rollout_machines" where "package_rollout_machines"."package_rollout_id" = ? order by "position" asc'],
];

describe('relation modifiers', () => {
    it.each(CASES)('%s compiles like Eloquent', (_name, relation, sql) => {
        expect(sqlOf(relation())).toBe(sql);
    });

    it('leaves internal workflows and hosted machines out', async () => {
        const workspace = await WorkspaceFactory.new().onPlan('pro').create();
        await Workflow.forceCreate({ workspace_id: workspace.id, name: 'Mine', internal: false, graph: { nodes: [], edges: [] } });
        await Workflow.forceCreate({ workspace_id: workspace.id, name: 'Ours', internal: true, graph: { nodes: [], edges: [] } });
        expect((await workspace.workflows()).map((w) => w.name)).toEqual(['Mine']);
        await MachineFactory.new().for(workspace).create({ name: 'own' });
        await MachineFactory.new().for(workspace).create({ name: 'hosted', hosted_by: 'agents' });
        expect((await workspace.countedMachines()).map((m) => m.name)).toEqual(['own']);
    });

    it('orders tags by key and finds the latest open incident', async () => {
        travelTo('2026-12-03 10:00:00');
        const machine = await MachineFactory.new().create();
        for (const key of ['zone:b', 'app:x', 'env:prod']) {
            const tag = await Tag.forceCreate({ workspace_id: machine.workspace_id, name: key, key, color: 'blue' });
            await machine.tags().attach(tag.id);
        }
        expect((await machine.tags()).map((t) => t.key)).toEqual(['app:x', 'env:prod', 'zone:b']);

        const monitor = await Monitor.forceCreate({ workspace_id: machine.workspace_id, name: 'Site', type: 'http', url: 'https://example.com' });
        const incident = (started: string, resolved: string | null) => MonitorIncident.forceCreate({ monitor_id: monitor.id, cause: 'down', started_at: started, resolved_at: resolved });
        await incident('2026-12-01 10:00:00', '2026-12-01 11:00:00');
        const open = await incident('2026-12-02 10:00:00', null);
        await incident('2026-12-03 09:00:00', '2026-12-03 09:30:00');
        expect((await monitor.openIncident())?.id).toBe(open.id);
    });

    it('hides environments being removed, in position order', async () => {
        const workspace = await WorkspaceFactory.new().create();
        const project = await Project.forceCreate({ workspace_id: workspace.id, name: 'Shop' });
        const env = (name: string, position: number, removing: string | null = null) => ProjectEnvironment.forceCreate({ project_id: project.id, name, position, removing_at: removing });
        await env('staging', 2);
        await env('old', 0, '2026-12-01 10:00:00');
        await env('production', 1);
        expect((await project.environments()).map((e) => e.name)).toEqual(['production', 'staging']);
    });
});
