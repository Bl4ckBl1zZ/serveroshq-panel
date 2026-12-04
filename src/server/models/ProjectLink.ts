/**
 * App\Models\ProjectLink (app/Models/ProjectLink.php), table `project_links`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Project } from './Project';
import { ProjectNode } from './ProjectNode';

export interface ProjectLinkAttributes {
    id: number;
    project_id: number;
    app_node_id: number;
    resource_node_id: number;
    env: string[] | null;
    state: string;
    error: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ProjectLink extends ProjectLinkAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ProjectLink extends Model {
    static override table = 'project_links';
    static override phpClass = 'App\\Models\\ProjectLink';
    static override fillable = ['app_node_id', 'resource_node_id'];
    static override casts = {
        env: 'array',
    } as const;

    project(): BelongsTo<Project> {
        return this.belongsTo(Project, 'project_id', 'id');
    }

    app(): BelongsTo<ProjectNode> {
        return this.belongsTo(ProjectNode, 'app_node_id', 'id');
    }

    resource(): BelongsTo<ProjectNode> {
        return this.belongsTo(ProjectNode, 'resource_node_id', 'id');
    }
}
