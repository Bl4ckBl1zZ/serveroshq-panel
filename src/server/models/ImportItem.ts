/**
 * App\Models\ImportItem (app/Models/ImportItem.php), table `import_items`.
 *
 * One thing an import made in ServerOS, keyed by what it came from in Dokploy, so running the
 * import again picks up only what isn't done: a project (`project:<id>`), an environment
 * (`environment:<id>`), or a service (`<kind>:<id>`) and the deploy that moves it.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { DaemonJob } from './DaemonJob';
import { Import } from './Import';
import { Project } from './Project';
import { ProjectNode } from './ProjectNode';

export interface ImportItemAttributes {
    id: number;
    import_id: number;
    key: string;
    project_id: number | null;
    environment_id: number | null;
    project_node_id: number | null;
    /** the app's name on the machine */
    service: string | null;
    /** the deploy that moves it */
    daemon_job_id: string | null;
    /** deploying, done or failed */
    state: string;
    error: string | null;
    /** for a database: adopting, copying, copied, failed or skipped */
    data_state: string | null;
    /** the job copying its data (adopting Dokploy's container first) */
    data_job_id: string | null;
    /** what the copy said: its row check, or why it failed */
    data_note: string | null;
    /** when its data last copied */
    data_at: Carbon | null;
    /** the Dokploy container ServerOS adopted to copy from, until the machine says it let go of it */
    data_adopted: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ImportItem extends ImportItemAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ImportItem extends Model {
    static override table = 'import_items';
    static override phpClass = 'App\\Models\\ImportItem';
    static override guarded = ['id'];
    static override casts = { data_at: 'datetime' } as const;

    static readonly DEPLOYING = 'deploying';
    static readonly DONE = 'done';
    static readonly FAILED = 'failed';

    import(): BelongsTo<Import> {
        return this.belongsTo(Import, 'import_id', 'id');
    }

    job(): BelongsTo<DaemonJob> {
        return this.belongsTo(DaemonJob, 'daemon_job_id', 'id');
    }

    node(): BelongsTo<ProjectNode> {
        return this.belongsTo(ProjectNode, 'project_node_id', 'id');
    }

    project(): BelongsTo<Project> {
        return this.belongsTo(Project, 'project_id', 'id');
    }
}
