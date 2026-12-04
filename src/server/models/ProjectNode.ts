/**
 * App\Models\ProjectNode (app/Models/ProjectNode.php), table `project_nodes`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';
import { Project } from './Project';
import { ProjectEnvironment } from './ProjectEnvironment';

export interface ProjectNodeAttributes {
    id: number;
    project_id: number;
    machine_id: number;
    name: string;
    kind: string;
    template: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    environment_id: number | null;
    origin_id: number | null;
    data_state: string | null;
    data_error: string | null;
    data_job_id: string | null;
    data_at: Carbon | null;
    removing_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ProjectNode extends ProjectNodeAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ProjectNode extends Model {
    static override table = 'project_nodes';
    static override phpClass = 'App\\Models\\ProjectNode';
    static override fillable = ['machine_id', 'environment_id', 'name', 'kind', 'template', 'origin_id'];
    static override casts = {
        data_at: 'immutable_datetime',
        removing_at: 'immutable_datetime',
    } as const;

    static readonly KINDS = ['app', 'database', 'cache', 'storage', 'websockets'] as const;

    project(): BelongsTo<Project> {
        return this.belongsTo(Project, 'project_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    environment(): BelongsTo<ProjectEnvironment> {
        return this.belongsTo(ProjectEnvironment, 'environment_id', 'id');
    }

    origin(): BelongsTo<ProjectNode> {
        return this.belongsTo(ProjectNode, 'origin_id', 'id');
    }

    isApp(): boolean {
        return this.kind === 'app';
    }

    /** Its machine went to another workspace than the project's. */
    async machineMoved(): Promise<boolean> {
        const machine = await this.related<Machine>('machine');
        const project = await this.related<Project>('project');
        return machine.workspace_id !== project.workspace_id;
    }
}
