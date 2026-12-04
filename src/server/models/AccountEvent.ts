/**
 * App\Models\AccountEvent (app/Models/AccountEvent.php), table `account_events`.
 *
 * A person's own account history (sign-ins, password and 2FA changes). Rows are
 * append-only: updating or deleting one throws; old rows go by prune() (mass delete).
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import { now } from '@/server/laravel/clock';
import { LogicException } from './exceptions';
import type { BelongsTo } from '@/server/orm/relations';
import { ImpersonationSession } from './ImpersonationSession';
import { User } from './User';
import { Cache } from '@/server/laravel/cache';
import { Log } from '@/server/log';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { AccountEventLine } from '@/server/support/Audit/AccountEventLine';
import { Device } from '@/server/support/Audit/Device';
import { NotPortedError } from './hooks/notPorted';

export interface AccountEventAttributes {
    id: number;
    user_id: number | null;
    email: string | null;
    event: string;
    method: string | null;
    meta: Record<string, unknown> | null;
    staff_id: number | null;
    staff_name: string | null;
    impersonation_session_id: number | null;
    ip: string | null;
    user_agent: string | null;
    request_id: string | null;
    created_at: Carbon | null;
    country: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface AccountEvent extends AccountEventAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class AccountEvent extends Model {
    static override table = 'account_events';
    static override phpClass = 'App\\Models\\AccountEvent';
    static override UPDATED_AT = null;
    static override guarded = ['id'];
    static override casts = {
        meta: 'array',
        created_at: 'datetime',
    } as const;

    protected static override booted(): void {
        this.updating(() => {
            throw new LogicException('Account events are never edited.');
        });
        this.deleting(() => {
            throw new LogicException('Account events are only pruned.');
        });
    }

    static readonly KEEP_DAYS = 365;
    static readonly FAILED_KEEP_DAYS = 90;
    static readonly FAILED = ['signin.failed', 'signin.locked_out'] as const;
    static readonly FROM_STAFF = { 'user.created': 'account.created', 'user.verified': 'email.verified', 'user.two_factor_reset': 'two_factor.off', 'user.password_reset_sent': 'password.reset_requested', 'user.signed_out': 'sessions.signed_out', 'user.suspended': 'account.suspended', 'user.unsuspended': 'account.unsuspended' } as const;

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    impersonation(): BelongsTo<ImpersonationSession> {
        return this.belongsTo(ImpersonationSession, 'impersonation_session_id', 'id');
    }

    byStaff(): boolean {
        return this.staff_id != null || this.staff_name != null || this.impersonation_session_id != null;
    }

    /** AccountEvent::record(): an event on the person's own history (as Support while viewing as them). */
    static async record(user: User, event: string, meta: Record<string, unknown> = {}, method: string | null = null): Promise<AccountEvent | null> {
        const session = AuditContext.viewAsSession(user);
        const impersonation = session === null ? null : await ImpersonationSession.query().find(session);
        const entry = await AccountEvent.write(
            user,
            event,
            meta,
            method,
            (impersonation?.getAttribute('admin_id') as number | null | undefined) ?? null,
            (impersonation?.getAttribute('admin_name') as string | null | undefined) ?? null,
            session,
        );
        if (entry !== null && impersonation !== null) {
            try {
                const { AdminAction } = await import('./AdminAction');
                const what = await AuditContext.inEnglish(() => AccountEventLine.text(entry, true));
                await AdminAction.recordForSession(impersonation, 'viewas.write', user, {
                    action: `account.${event}`,
                    as: impersonation.user_name,
                    what: what.replace(/^[A-Z]/, (c) => c.toLowerCase()), // lcfirst (ASCII only, like PHP)
                });
            } catch (e) {
                if (e instanceof NotPortedError) throw e;
                Log.warning('Could not copy a View as account change to the admin log', { event, error: e instanceof Error ? e.message : String(e) });
            }
        }
        return entry;
    }

    /** AccountEvent::fromStaff(): an admin's change to someone, on their history. */
    static async fromStaff(admin: User, action: string, user: User, meta: Record<string, unknown> = {}): Promise<void> {
        const write = (event: string, m: Record<string, unknown> = {}) => AccountEvent.write(user, event, m, null, admin.id, admin.name);
        if (action === 'user.updated') {
            if (Array.isArray(meta.changed) && meta.changed.includes('name')) await write('name.changed', { name: user.name });
            if (meta.email !== undefined && meta.email !== null) await write('email.changed', { email: meta.email });
            return;
        }
        if (action === 'user.session_signed_out') {
            await write('sessions.signed_out', { scope: 'one', device: meta.device ?? null });
            return;
        }
        const event = (AccountEvent.FROM_STAFF as Record<string, string>)[action];
        if (event !== undefined) await write(event, action === 'user.signed_out' ? { scope: 'everywhere' } : {});
    }

    /** AccountEvent::lockout(): the login limiter tripped, once a minute per account and IP. */
    static async lockout(user: User | null): Promise<void> {
        const key = `account-lockout:${user?.id ?? 'none'}:${AuditContext.ip() ?? ''}`;
        if (await Cache.add(key, true, 60)) await AccountEvent.write(user, 'signin.locked_out', {}, null);
    }

    private static async write(
        user: User | null,
        event: string,
        meta: Record<string, unknown>,
        method: string | null,
        staffId: number | null = null,
        staffName: string | null = null,
        session: number | null = null,
    ): Promise<AccountEvent | null> {
        AuditContext.markRecorded();
        try {
            return await AccountEvent.query().create({
                user_id: user?.id ?? null,
                email: user?.email ?? null,
                event,
                method,
                meta: Object.keys(meta).length === 0 ? null : meta,
                staff_id: staffId,
                staff_name: staffName,
                impersonation_session_id: session,
                ip: AuditContext.ip(),
                country: AuditContext.country(),
                user_agent: AuditContext.userAgent(),
                request_id: AuditContext.requestId(),
            });
        } catch (e) {
            Log.warning('Could not record an account event', { event, error: e instanceof Error ? e.message : String(e) });
            return null;
        }
    }

    /** AccountEvent::forPerson(): the Security page's list. */
    static async forPerson(user: User, limit = 30): Promise<{ id: number; text: string; by: string | null; device: string | null; ip: string | null; tone: string; createdAt: string }[]> {
        const events = await AccountEvent.query().where('user_id', user.id).latest('id').limit(limit).get();
        return events.map((e) => ({
            id: e.id,
            text: AccountEventLine.text(e),
            by: e.byStaff() ? AuditContext.supportName() : null,
            device: e.byStaff() ? null : Device.label(e.user_agent),
            ip: e.byStaff() ? null : e.ip,
            tone: AccountEventLine.tone(e),
            createdAt: e.created_at!.toIso8601String(),
        }));
    }

    /** AccountEvent::forStaff(). */
    static async forStaff(user: User, limit = 100): Promise<Record<string, unknown>[]> {
        const events = await AccountEvent.query().where('user_id', user.id).latest('id').limit(limit).get();
        return events.map((e) => AccountEvent.staffRow(e));
    }

    /** AccountEvent::staffRow(). */
    static staffRow(e: AccountEvent): Record<string, unknown> {
        return {
            id: e.id,
            event: e.event,
            text: AccountEventLine.text(e, true),
            tone: AccountEventLine.tone(e),
            user: e.user_id === null ? null : { id: e.user_id },
            email: e.email,
            staff: e.staff_name,
            session: e.impersonation_session_id,
            device: Device.label(e.user_agent),
            userAgent: e.user_agent,
            ip: e.ip,
            country: e.country,
            createdAt: e.created_at!.toIso8601String(),
        };
    }

    static async prune(): Promise<number> {
        return (
            (await AccountEvent.query().where('created_at', '<', now().subDays(AccountEvent.KEEP_DAYS)).delete()) +
            (await AccountEvent.query().whereIn('event', AccountEvent.FAILED).where('created_at', '<', now().subDays(AccountEvent.FAILED_KEEP_DAYS)).delete())
        );
    }
}
