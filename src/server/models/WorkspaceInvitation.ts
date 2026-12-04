/**
 * App\Models\WorkspaceInvitation (app/Models/WorkspaceInvitation.php), table `workspace_invitations`.
 *
 * `token` is sha256(plain token) of a Str::random(40) secret (port/FACTS.md §2).
 */
import crypto from 'node:crypto';
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { __ } from '@/server/laravel/translator';
import { Model } from '@/server/orm/Model';
import { enumCast } from '@/server/orm/casts';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import type { BelongsTo } from '@/server/orm/relations';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { User } from './User';
import { Workspace } from './Workspace';

export interface WorkspaceInvitationAttributes {
    id: number;
    workspace_id: number;
    email: string;
    role: WorkspaceRole;
    token: string;
    invited_by: number | null;
    expires_at: Carbon;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    custom_role_id: number | null;
    impersonation_session_id: number | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceInvitation extends WorkspaceInvitationAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceInvitation extends Model {
    static override table = 'workspace_invitations';
    static override phpClass = 'App\\Models\\WorkspaceInvitation';
    static override fillable = ['email', 'role', 'expires_at'];
    static override hidden = ['token'];
    static override casts = {
        role: enumCast(WorkspaceRole),
        expires_at: 'datetime',
    } as const;

    static readonly EXPIRES_AFTER_DAYS = 7;

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    inviter(): BelongsTo<User> {
        return this.belongsTo(User, 'invited_by', 'id');
    }

    /** WorkspaceInvitation::sentBy(): who sent it, and the View as session it was sent in. */
    sentBy(user: User): void {
        this.inviter().associate(user);
        this.impersonation_session_id = AuditContext.viewAsSession(user);
    }

    /** AuditContext::SUPPORT. */
    static readonly SUPPORT = 'ServerOS Support';

    /** The inviter's name, or "ServerOS Support" (through `t`, PHP's __()) when sent while viewing as someone. */
    async inviterName(t: (text: string) => string = __): Promise<string | null> {
        if (this.impersonation_session_id != null) return t(WorkspaceInvitation.SUPPORT);
        return (await this.related<User | null>('inviter'))?.name ?? null;
    }

    /** A new plain token (returned) and its hash and expiry (filled, not saved). */
    refreshToken(): string {
        const plainToken = Str.random(40);
        this.forceFill({
            token: sha256(plainToken),
            expires_at: now().addDays(WorkspaceInvitation.EXPIRES_AFTER_DAYS),
        });
        return plainToken;
    }

    static async findByToken(plainToken: string): Promise<WorkspaceInvitation | null> {
        return WorkspaceInvitation.where('token', sha256(plainToken)).first();
    }

    isExpired(): boolean {
        return this.expires_at.isPast();
    }

    isFor(user: User): boolean {
        return this.email.toLowerCase() === user.email.toLowerCase();
    }
}

function sha256(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}
