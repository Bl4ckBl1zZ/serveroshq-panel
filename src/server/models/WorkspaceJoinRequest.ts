/**
 * App\Models\WorkspaceJoinRequest (app/Models/WorkspaceJoinRequest.php), table `workspace_join_requests`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import type { Builder } from '@/server/orm/Builder';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { User } from './User';
import { Workspace } from './Workspace';

export interface WorkspaceJoinRequestAttributes {
    id: number;
    workspace_id: number;
    user_id: number;
    domain: string | null;
    state: string;
    decided_by: number | null;
    decided_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceJoinRequest extends WorkspaceJoinRequestAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceJoinRequest extends Model {
    static override table = 'workspace_join_requests';
    static override phpClass = 'App\\Models\\WorkspaceJoinRequest';
    static override guarded = ['id'];
    static override casts = {
        decided_at: 'datetime',
    } as const;

    static readonly PENDING = 'pending';
    static readonly APPROVED = 'approved';
    static readonly DENIED = 'denied';

    static override scopes = {
        pending: (q: Builder<WorkspaceJoinRequest>) => q.where('state', WorkspaceJoinRequest.PENDING),
    };

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    async decide(state: string, by: User | null): Promise<void> {
        await this.forceFill({ state, decided_by: by?.id ?? null, decided_at: now() }).save();
    }

    /** Denies the person's pending requests and keeps a denied one so they can't ask again. */
    static async blockReturn(workspace: Workspace, user: User, by: User | null): Promise<void> {
        for (const request of await workspace.joinRequests().where('user_id', user.id).scope('pending').get()) {
            await request.decide(WorkspaceJoinRequest.DENIED, by);
        }

        if (!(await workspace.joinRequests().where('user_id', user.id).where('state', WorkspaceJoinRequest.DENIED).exists())) {
            const at = user.email.lastIndexOf('@');
            const domain = at === -1 ? '' : user.email.slice(at + 1).toLowerCase();
            await workspace.joinRequests().create({
                user_id: user.id,
                domain: domain === '' ? null : domain,
                state: WorkspaceJoinRequest.DENIED,
                decided_by: by?.id ?? null,
                decided_at: now(),
            });
        }
    }
}
