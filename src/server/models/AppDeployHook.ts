/**
 * App\Models\AppDeployHook (app/Models/AppDeployHook.php), table `app_deploy_hooks`.
 *
 * An app's secret deploy address: a POST to it deploys the app. Only a
 * hash of its token is kept, so the address is shown once, when it's made.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';
import { User } from './User';

export interface AppDeployHookAttributes {
    id: number;
    machine_id: number;
    service: string;
    token_hash: string;
    hint: string;
    user_id: number | null;
    last_used_at: Carbon | null;
    last_trigger: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface AppDeployHook extends AppDeployHookAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class AppDeployHook extends Model {
    static override table = 'app_deploy_hooks';
    static override phpClass = 'App\\Models\\AppDeployHook';
    static override guarded = [];
    static override hidden = ['token_hash'];
    static override casts = {
        last_used_at: 'datetime',
    } as const;

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }
}
