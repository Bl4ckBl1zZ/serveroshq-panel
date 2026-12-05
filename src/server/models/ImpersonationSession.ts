/**
 * App\Models\ImpersonationSession (app/Models/ImpersonationSession.php), table `impersonation_sessions`.
 *
 * A staff "View as" session. Only its closing columns (CLOSING) may change after
 * it starts; anything else throws. Sessions still referenced by audit rows are
 * never pruned.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import { sql } from 'kysely';
import { now } from '@/server/laravel/clock';
import type { AnyEB } from '@/server/orm/Builder';
import { LogicException } from './exceptions';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { AdminAction } from './AdminAction';
import { ImpersonationView } from './ImpersonationView';
import { User } from './User';

export interface ImpersonationSessionAttributes {
    id: number;
    admin_id: number | null;
    user_id: number | null;
    admin_name: string;
    admin_email: string;
    user_name: string;
    user_email: string;
    reason: string;
    ip: string | null;
    user_agent: string | null;
    started_at: Carbon;
    last_seen_at: Carbon;
    ended_at: Carbon | null;
    ended_how: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface ImpersonationSession extends ImpersonationSessionAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class ImpersonationSession extends Model {
    static override table = 'impersonation_sessions';
    static override phpClass = 'App\\Models\\ImpersonationSession';
    static override timestamps = false;
    static override guarded = ['id'];
    static override casts = {
        started_at: 'datetime',
        last_seen_at: 'datetime',
        ended_at: 'datetime',
    } as const;

    private static readonly CLOSING = ['ended_at', 'ended_how', 'last_seen_at'] as const;

    protected static override booted(): void {
        this.updating((session: ImpersonationSession) => {
            const closing: readonly string[] = ImpersonationSession.CLOSING;
            if (Object.keys(session.getDirty()).some((key) => !closing.includes(key))) {
                throw new LogicException('View as sessions are never edited.');
            }
        });
        this.deleting(() => {
            throw new LogicException('View as sessions are only pruned.');
        });
    }

    admin(): BelongsTo<User> {
        return this.belongsTo(User, 'admin_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    actions(): HasMany<AdminAction> {
        return this.hasMany(AdminAction, 'impersonation_session_id', 'id');
    }

    views(): HasMany<ImpersonationView> {
        return this.hasMany(ImpersonationView, 'impersonation_session_id', 'id');
    }

    static async prune(): Promise<number> {
        const cutoff = now().subDays(AdminAction.KEEP_DAYS);
        const views = await ImpersonationView.query().where('created_at', '<', cutoff).delete();

        const sessions = ImpersonationSession.query().where('ended_at', '<', cutoff);
        for (const table of ['activities', 'admin_actions', 'account_events', 'daemon_enrolments', 'daemon_jobs', 'workflow_runs', 'workspace_invitations']) {
            sessions.whereNotExists((eb: AnyEB) =>
                eb
                    .selectFrom(table)
                    .select(sql`1`.as('one'))
                    .whereRef(`${table}.impersonation_session_id`, '=', 'impersonation_sessions.id'),
            );
        }

        return views + (await sessions.delete());
    }

    /** ImpersonationSession::finish(): close it once (an idle one as of when it was last used) and note the end in the admin log. */
    async finish(how: string): Promise<void> {
        if (this.ended_at != null) return;

        await this.forceFill({
            ended_at: how === 'expired' ? this.last_seen_at : now(),
            ended_how: how,
        }).save();

        await AdminAction.recordForSession(this, 'user.impersonation_ended', await this.related<User | null>('user'), {
            as: this.user_name,
            how,
            minutes: this.minutes(),
        });
    }

    minutes(): number {
        return Math.trunc(Math.ceil(this.started_at.diffInSeconds(this.ended_at ?? now()) / 60));
    }
}
