/**
 * App\Models\Tag (app/Models/Tag.php), table `tags`.
 *
 * A workspace's own word for some of its machines and projects. A name like
 * "team:infra" is scoped: a resource has one tag per scope at most.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, MorphToMany } from '@/server/orm/relations';
import { Machine } from './Machine';
import { Project } from './Project';
import { Workspace } from './Workspace';

export interface TagAttributes {
    id: number;
    workspace_id: number;
    name: string;
    /** the name in lower case, unique in the workspace */
    key: string;
    /** one of Tags::COLORS */
    color: string;
    description: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface Tag extends TagAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Tag extends Model {
    static override table = 'tags';
    static override phpClass = 'App\\Models\\Tag';
    static override guarded = ['id'];

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    machines(): MorphToMany<Machine> {
        return this.morphedByMany(Machine, 'taggable', 'taggables', 'tag_id', 'taggable_id');
    }

    projects(): MorphToMany<Project> {
        return this.morphedByMany(Project, 'taggable', 'taggables', 'tag_id', 'taggable_id');
    }

    /** The part before the first colon, when there is something on both sides (Tags::scopeOf). */
    scope(): string | null {
        return Tag.scopeOf(this.name);
    }

    /** App\Support\Tags\Tags::scopeOf(). */
    static scopeOf(name: string): string | null {
        const at = name.indexOf(':');
        if (at === -1) return null;
        const scope = phpTrim(name.slice(0, at));
        const value = phpTrim(name.slice(at + 1));
        return scope === '' || value === '' ? null : scope;
    }

    toPageProps(): { id: number; name: string; color: string; description: string | null; scope: string | null } {
        return { id: this.id, name: this.name, color: this.color, description: this.description ?? null, scope: this.scope() };
    }
}

/** PHP trim(): spaces, tabs, newlines, NUL and vertical tab only. */
function phpTrim(value: string): string {
    return value.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}
