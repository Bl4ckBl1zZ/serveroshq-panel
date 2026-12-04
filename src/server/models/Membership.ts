/**
 * App\Models\Membership (app/Models/Membership.php), table `user_workspace`.
 *
 * The user <-> workspace pivot (Laravel `Pivot` with `$incrementing = true`): the
 * `pivot` of User::workspaces() and Workspace::members() is a Membership
 * (`.using(Membership)`). Like Laravel's Pivot it is unguarded. A pivot read through
 * a relation holds only the pivot columns asked for (no `id`), so update rows through
 * `relation.updateExistingPivot()` rather than `pivot.save()`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';

export interface MembershipAttributes {
    id: number;
    workspace_id: number;
    user_id: number;
    role: string;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    onboarding_dismissed_at: string | null;
    pinned_at: string | null;
    alert_emails: string;
    weekly_summary: number | boolean;
    custom_role_id: number | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface Membership extends MembershipAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Membership extends Model {
    static override table = 'user_workspace';
    static override phpClass = 'App\\Models\\Membership';
    static override guarded = [];
}
