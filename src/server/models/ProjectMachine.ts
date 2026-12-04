/**
 * App\Models\ProjectMachine (app/Models/ProjectMachine.php), table `project_machines`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';
import { Project } from './Project';

export interface ProjectMachineAttributes {
    id: number;
    project_id: number;
    machine_id: number;
    host: number;
    listen_port: number;
    public_key: string | null;
    state: string;
    error: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ProjectMachine extends ProjectMachineAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ProjectMachine extends Model {
    static override table = 'project_machines';
    static override phpClass = 'App\\Models\\ProjectMachine';

    static readonly FIRST_PORT = 51820;

    project(): BelongsTo<Project> {
        return this.belongsTo(Project, 'project_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    /** Its address on the project's network: the project prefix and its host number. */
    async address(): Promise<string> {
        const project = await this.related<Project>('project');
        return `${project.prefix()}.${this.host}`;
    }
}
