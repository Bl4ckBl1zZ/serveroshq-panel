/**
 * App\Mcp\Tools\Project\Projects (app/Mcp/Tools/Project/Projects.php): what the Project tools
 * share: finding a project, an environment and a part of it by id or name, and a project as
 * get_project shows it.
 */
import { sql } from 'kysely';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { ProjectLink } from '@/server/models/ProjectLink';
import type { ProjectMachine } from '@/server/models/ProjectMachine';
import type { ProjectNode } from '@/server/models/ProjectNode';
import { ProjectActions } from '@/server/support/Projects/ProjectActions';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { ToolError } from '../../ToolError';

const isDigits = (value: string): boolean => /^[0-9]+$/.test(value);

export const Projects = {
    schema(): JsonSchema {
        return Schema.string('The project: its id (the end of its address, like bdvrhz14sn) or its name.', null, 80);
    },

    environmentSchema(): JsonSchema {
        return Schema.string('The environment, by id or name (like Production or Staging). Defaults to Production.', null, 40);
    },

    async find(context: McpContext, reference: unknown): Promise<Project> {
        const ref = String(reference ?? '').trim();
        if (ref === '') {
            throw new ToolError('Say which project: its id or name. list_projects shows them.');
        }
        const project =
            ((await context.workspace.projects().where('uid', ref.toLowerCase()).first()) as Project | null) ??
            ((await context.workspace.projects().whereRaw(sql`lower(name) = ${ref.toLowerCase()}`).first()) as Project | null);

        if (project === null) {
            throw new ToolError(`No project “${ref}” in ${context.workspace.name}. list_projects shows them.`);
        }
        return project;
    },

    async environment(project: Project, reference: unknown): Promise<ProjectEnvironment | null> {
        const ref = String(reference ?? '').trim();
        if (ref === '') return null;
        const found = isDigits(ref)
            ? await project.environments().whereKey(Number(ref)).first()
            : await project.environments().whereRaw(sql`lower(name) = ${ref.toLowerCase()}`).first();
        if (found === null) {
            throw new ToolError(`${project.name} has no environment “${ref}”. get_project shows its environments.`);
        }

        return found;
    },

    async node(project: Project, reference: unknown, environment: ProjectEnvironment | null = null): Promise<ProjectNode> {
        const ref = String(reference ?? '').trim();
        const query = () => {
            const q = project.nodes();
            return environment !== null ? q.where('environment_id', environment.id) : q;
        };
        const matches = isDigits(ref) ? await query().whereKey(Number(ref)).get() : await query().whereRaw(sql`lower(name) = ${ref.toLowerCase()}`).get();
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) {
            throw new ToolError(`Several parts of ${project.name} are called “${ref}” (one per environment): use the id, or say the environment.`);
        }

        throw new ToolError(`Nothing called “${ref}” is in ${project.name}. get_project shows what is; add_to_project puts a deploy on it.`);
    },

    async view(context: McpContext, project: Project): Promise<Record<string, unknown>> {
        await project.production();
        await project.load('nodes.machine', 'links.app', 'links.resource', 'members.machine', 'environments');

        return {
            id: project.uid,
            name: project.name,
            tags: await project.tags().pluck<string>('name'),
            url: context.url(`/projects/${project.uid}`),
            environments: project.getRelation<ProjectEnvironment[]>('environments').map((e) => ({ id: e.id, name: e.name })),
            parts: project.getRelation<ProjectNode[]>('nodes').map((node) => {
                const machine = node.getRelation<Machine>('machine');
                return {
                    id: node.id,
                    name: node.name,
                    kind: node.kind,
                    template: node.template,
                    environment: node.environment_id,
                    machine: { id: node.machine_id, name: machine.name },
                    status: ProjectActions.status(machine, node.name),
                };
            }),
            connections: project.getRelation<ProjectLink[]>('links').map((link) => ({
                id: link.id,
                app: link.getRelation<ProjectNode>('app').name,
                resource: link.getRelation<ProjectNode>('resource').name,
                state: link.state,
                error: link.error,
                settings: link.env ?? [],
            })),
            network: project.getRelation<ProjectMachine[]>('members').map((member) => ({
                machine: member.getRelation<Machine>('machine').name,
                state: member.state,
                error: member.error,
            })),
        };
    },
};
