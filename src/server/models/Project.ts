/**
 * App\Models\Project (app/Models/Project.php), table `projects`.
 *
 * Routes bind it by `uid` (getRouteKeyName). Hooks: deleted (HasTags) drops its tag
 * links; creating gives it a random lowercase 10 character `uid`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Str } from '@/server/laravel/str';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany, MorphToMany } from '@/server/orm/relations';
import { ProjectEnvironment } from './ProjectEnvironment';
import { ProjectLink } from './ProjectLink';
import { ProjectMachine } from './ProjectMachine';
import { ProjectNode } from './ProjectNode';
import { Tag } from './Tag';
import { Workspace } from './Workspace';

export interface ProjectAttributes {
    id: number;
    workspace_id: number;
    uid: string;
    name: string;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    previews: { enabled?: boolean; repo?: string; machine_id?: number; copy_data?: boolean; domain?: string | null; limit?: number; user_id?: number } | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface Project extends ProjectAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Project extends Model {
    static override table = 'projects';
    static override phpClass = 'App\\Models\\Project';
    static override fillable = ['name'];
    static override routeKeyName = 'uid';
    static override casts = {
        previews: 'array',
    } as const;

    static readonly MAX_NETWORKS = 16384;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    nodes(): HasMany<ProjectNode> {
        return this.hasMany(ProjectNode, 'project_id', 'id');
    }

    environments(): HasMany<ProjectEnvironment> {
        return this.hasMany(ProjectEnvironment, 'project_id', 'id').whereNull('removing_at').orderBy('position').orderBy('id');
    }

    links(): HasMany<ProjectLink> {
        return this.hasMany(ProjectLink, 'project_id', 'id');
    }

    members(): HasMany<ProjectMachine> {
        return this.hasMany(ProjectMachine, 'project_id', 'id');
    }

    tags(): MorphToMany<Tag> {
        return this.morphToMany(Tag, 'taggable', 'taggables', 'taggable_id', 'tag_id').orderBy('tags.key');
    }

    protected static override booted(): void {
        // HasTags::bootHasTags
        this.deleted(async (project: Project) => {
            await project.tags().detach();
        });
        this.creating((project: Project) => {
            project.uid ??= Str.random(10).toLowerCase();
        });
    }

    /** HasTags::tagIds(). */
    async tagIds(): Promise<number[]> {
        return (await this.related<Tag[]>('tags')).map((tag) => tag.id);
    }

    /** HasTags::hasTag(). */
    async hasTag(id: number): Promise<boolean> {
        return (await this.related<Tag[]>('tags')).some((tag) => tag.id === id);
    }

    /** Its first environment, made as "Production" when it has none. */
    async production(): Promise<ProjectEnvironment> {
        return (await this.environments().first()) ?? (await this.environments().create({ name: 'Production', position: 0 }));
    }

    prefix(): string {
        const index = this.id % Project.MAX_NETWORKS;
        return `10.${64 + Math.trunc(index / 256)}.${index % 256}`;
    }

    cidr(): string {
        return `${this.prefix()}.0/24`;
    }

    interface(): string {
        return `sos${this.uid}`;
    }
}
