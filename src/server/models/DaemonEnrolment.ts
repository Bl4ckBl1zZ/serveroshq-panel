/**
 * App\Models\DaemonEnrolment (app/Models/DaemonEnrolment.php), table `daemon_enrolments`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { User } from './User';
import { Workspace } from './Workspace';

export interface DaemonEnrolmentAttributes {
    id: number;
    workspace_id: number;
    machine_id: number | null;
    token_hash: string;
    expires_at: Carbon;
    used_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    user_id: number | null;
    impersonation_session_id: number | null;
    machine_policy_id: number | null;
    /** what the machine gets as it joins */
    metadata: { provider?: string; region?: string; tier?: string; tags?: number[] } | null;
    /** a package's machine: it joins without using the allowance (and as machine_id, when that's set before it's used) */
    hosted_by: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface DaemonEnrolment extends DaemonEnrolmentAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class DaemonEnrolment extends Model {
    static override table = 'daemon_enrolments';
    static override phpClass = 'App\\Models\\DaemonEnrolment';
    static override guarded = [];
    static override casts = {
        expires_at: 'datetime',
        used_at: 'datetime',
        metadata: 'array',
    } as const;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }
}
