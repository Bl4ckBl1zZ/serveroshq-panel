/**
 * App\Models\ImpersonationView (app/Models/ImpersonationView.php), table `impersonation_views`.
 *
 * A page staff opened during a View as session. Append-only: updating or deleting one throws.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import { LogicException } from './exceptions';

export interface ImpersonationViewAttributes {
    id: number;
    impersonation_session_id: number;
    route: string;
    parameters: Record<string, string | null> | null;
    created_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ImpersonationView extends ImpersonationViewAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ImpersonationView extends Model {
    static override table = 'impersonation_views';
    static override phpClass = 'App\\Models\\ImpersonationView';
    static override UPDATED_AT = null;
    static override guarded = ['id'];
    static override casts = {
        parameters: 'array',
        created_at: 'datetime',
    } as const;

    protected static override booted(): void {
        this.updating(() => {
            throw new LogicException('View as pages are never edited.');
        });
        this.deleting(() => {
            throw new LogicException('View as pages are only pruned.');
        });
    }
}
