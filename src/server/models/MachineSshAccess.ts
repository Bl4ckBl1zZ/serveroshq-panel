/**
 * App\Models\MachineSshAccess (app/Models/MachineSshAccess.php), table `machine_ssh_access`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import type { Builder } from '@/server/orm/Builder';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Machine } from './Machine';
import { User } from './User';
import { Workspace } from './Workspace';

export interface MachineSshAccessAttributes {
    id: number;
    workspace_id: number;
    machine_id: number;
    user_id: number | null;
    email: string | null;
    name: string | null;
    external: boolean;
    login: string;
    public_key: string | null;
    key_type: string | null;
    fingerprint: string | null;
    key_comment: string | null;
    state: string;
    note: string | null;
    decided_by_id: number | null;
    requested_at: Carbon | null;
    decided_at: Carbon | null;
    added_at: Carbon | null;
    expires_at: Carbon | null;
    removed_by_id: number | null;
    removed_at: Carbon | null;
    job_id: string | null;
    error: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface MachineSshAccess extends MachineSshAccessAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class MachineSshAccess extends Model {
    static override table = 'machine_ssh_access';
    static override phpClass = 'App\\Models\\MachineSshAccess';
    static override guarded = ['id'];
    static override casts = {
        requested_at: 'datetime',
        decided_at: 'datetime',
        added_at: 'datetime',
        expires_at: 'datetime',
        removed_at: 'datetime',
        external: 'boolean',
    } as const;

    static readonly REQUESTED = 'requested';
    static readonly WAITING_KEY = 'waiting_key';
    static readonly ADDING = 'adding';
    static readonly ACTIVE = 'active';
    static readonly FAILED = 'failed';
    static readonly REMOVING = 'removing';
    static readonly DECLINED = 'declined';
    static readonly REMOVED = 'removed';
    /** The rows the Access tab lists: everything that has, or is on its way to having, a key on the machine. */
    static readonly LISTED = [MachineSshAccess.REQUESTED, MachineSshAccess.WAITING_KEY, MachineSshAccess.ADDING, MachineSshAccess.ACTIVE, MachineSshAccess.FAILED, MachineSshAccess.REMOVING] as const;
    /** The logins ServerOS may manage keys for. The daemon only lets the panel change authorized_keys for users ServerOS manages, and "serveros" is the one meant for people. */
    static readonly LOGINS = ['serveros'] as const;

    static override scopes = {
        listed: (q: Builder<MachineSshAccess>) => q.whereIn('state', MachineSshAccess.LISTED),
    };

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    decidedBy(): BelongsTo<User> {
        return this.belongsTo(User, 'decided_by_id', 'id');
    }

    removedBy(): BelongsTo<User> {
        return this.belongsTo(User, 'removed_by_id', 'id');
    }

    isExternal(): boolean {
        return this.external;
    }

    async personName(): Promise<string> {
        const user = await this.related<User | null>('user');
        return user?.name ?? this.name ?? this.email ?? 'Someone';
    }

    async personEmail(): Promise<string | null> {
        const user = await this.related<User | null>('user');
        return user?.email ?? this.email;
    }

    belongsToPerson(user: User): boolean {
        return this.user_id !== null && this.user_id === user.id;
    }
}
