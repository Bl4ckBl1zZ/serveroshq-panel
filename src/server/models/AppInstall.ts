/**
 * App\Models\AppInstall (app/Models/AppInstall.php), table `app_installs`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { Machine } from './Machine';
import type { User } from './User';

export interface AppInstallAttributes {
    id: number;
    workspace_id: number;
    machine_id: number | null;
    user_id: number | null;
    daemon_job_id: string | null;
    template: string;
    source: string;
    created_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface AppInstall extends AppInstallAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class AppInstall extends Model {
    static override table = 'app_installs';
    static override phpClass = 'App\\Models\\AppInstall';
    static override UPDATED_AT = null;
    static override fillable = ['workspace_id', 'machine_id', 'user_id', 'daemon_job_id', 'template', 'source', 'created_at'];
    static override casts = {
        created_at: 'datetime',
    } as const;

    static async record(machine: Machine, user: User | null, template: string, jobId: string | null, source: string): Promise<void> {
        await AppInstall.query().create({
            workspace_id: machine.workspace_id,
            machine_id: machine.id,
            user_id: user?.id ?? null,
            daemon_job_id: jobId,
            template,
            source,
        });
    }
}
