/**
 * App\Models\ProjectEnvironment (app/Models/ProjectEnvironment.php), table `project_environments`.
 *
 * Columns read with `attr('…')` because a model member has the same name: `refresh`
 * (daily, weekly or null: how often the environment's data is copied again from
 * its source). `environment.refresh` is Model.refresh(), which reloads the row;
 * read the column with `environment.attr<string | null>('refresh')` and write it
 * with `setAttribute('refresh', ...)` or `fill({ refresh })`.
 */
import type { Carbon, CarbonInput } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { Project } from './Project';
import { ProjectNode } from './ProjectNode';

export interface ProjectEnvironmentAttributes {
    id: number;
    project_id: number;
    name: string;
    position: number;
    source_id: number | null;
    refreshed_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    pull_request: number | null;
    head: string | null;
    removing_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ProjectEnvironment extends ProjectEnvironmentAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ProjectEnvironment extends Model {
    static override table = 'project_environments';
    static override phpClass = 'App\\Models\\ProjectEnvironment';
    static override fillable = ['name', 'position', 'source_id', 'refresh'];
    static override casts = {
        refreshed_at: 'immutable_datetime',
        removing_at: 'immutable_datetime',
    } as const;

    static readonly REFRESH = ['daily', 'weekly'] as const;

    project(): BelongsTo<Project> {
        return this.belongsTo(Project, 'project_id', 'id');
    }

    source(): BelongsTo<ProjectEnvironment> {
        return this.belongsTo(ProjectEnvironment, 'source_id', 'id');
    }

    nodes(): HasMany<ProjectNode> {
        return this.hasMany(ProjectNode, 'environment_id', 'id');
    }

    refreshDue(now: CarbonInput): boolean {
        const refresh = this.attr<string | null>('refresh');
        if (refresh === null || refresh === undefined || this.source_id === null) return false;
        const every = refresh === 'weekly' ? 7 * 24 : 24;
        return this.refreshed_at === null || this.refreshed_at.diffInHours(now) >= every - 1;
    }
}
