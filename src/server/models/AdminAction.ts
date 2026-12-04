/**
 * App\Models\AdminAction (app/Models/AdminAction.php), table `admin_actions`.
 *
 * Staff actions. Append-only: updating or deleting one throws. TARGETS maps a
 * target type to its PHP class (Extensions::addAuditTarget adds more).
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { Builder } from '@/server/orm/Builder';
import { InvalidArgumentException, LogicException } from './exceptions';
import type { BelongsTo } from '@/server/orm/relations';
import { ImpersonationSession } from './ImpersonationSession';
import { User } from './User';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { extensions } from '@/server/support/Extensions/Extensions';

export interface AdminActionAttributes {
    id: number;
    admin_id: number | null;
    action: string;
    target_type: string | null;
    target_id: number | null;
    meta: Record<string, unknown> | null;
    created_at: Carbon | null;
    impersonation_session_id: number | null;
    ip: string | null;
    user_agent: string | null;
    target_label: string | null;
    admin_name: string | null;
    admin_email: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface AdminAction extends AdminActionAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class AdminAction extends Model {
    static override table = 'admin_actions';
    static override phpClass = 'App\\Models\\AdminAction';
    static override UPDATED_AT = null;
    static override guarded = ['id'];
    static override casts = {
        meta: 'array',
        created_at: 'datetime',
    } as const;

    protected static override booted(): void {
        this.updating(() => {
            throw new LogicException('Admin actions are never edited.');
        });
        this.deleting(() => {
            throw new LogicException('Admin actions are never deleted.');
        });
    }

    static readonly TARGETS = { user: 'App\\Models\\User', workspace: 'App\\Models\\Workspace' } as const;
    static readonly KEEP_DAYS = 730;

    admin(): BelongsTo<User> {
        return this.belongsTo(User, 'admin_id', 'id');
    }

    impersonation(): BelongsTo<ImpersonationSession> {
        return this.belongsTo(ImpersonationSession, 'impersonation_session_id', 'id');
    }

    /** Async: reads the `admin` relation. */
    async adminName(): Promise<string> {
        const admin = await this.related<User | null>('admin');
        return admin?.name ?? this.admin_name ?? 'A former admin';
    }

    static override scopes = {
        about: (q: Builder<AdminAction>, target: Model) => q.where('target_type', AdminAction.typeOf(target)).where('target_id', target.getKey()),
    };

    /** AdminAction::record(): a staff action; on someone's own history too when it was not made while viewing as them. */
    static async record(admin: User, action: string, target: Model | null = null, meta: Record<string, unknown> = {}, session: ImpersonationSession | null = null): Promise<void> {
        const current = session?.id ?? AuditContext.sessionId();
        await AdminAction.write(admin.id, admin.name, admin.email, current, action, target, meta, true);

        if (target instanceof User && current === null) {
            const { AccountEvent } = await import('./AccountEvent');
            await AccountEvent.fromStaff(admin, action, target, meta);
        }
    }

    /** AdminAction::recordForSession(): an entry for a View as session, named after its admin even once they're gone. */
    static async recordForSession(session: ImpersonationSession, action: string, target: Model | null = null, meta: Record<string, unknown> = {}): Promise<void> {
        const admin = await session.related<User | null>('admin');
        await AdminAction.write(
            admin?.id ?? null,
            admin?.name ?? session.admin_name,
            admin?.email ?? session.admin_email,
            session.id,
            action,
            target,
            meta,
            AuditContext.sessionId() === session.id,
        );
    }

    private static async write(
        adminId: number | null,
        adminName: string,
        adminEmail: string,
        session: number | null,
        action: string,
        target: Model | null,
        meta: Record<string, unknown>,
        here: boolean,
    ): Promise<void> {
        await AdminAction.query().create({
            admin_id: adminId,
            admin_name: adminName,
            admin_email: adminEmail,
            impersonation_session_id: session,
            action,
            target_type: target === null ? null : AdminAction.typeOf(target),
            target_id: target === null ? null : target.getKey(),
            target_label: target === null ? null : Array.from(AdminAction.labelOf(target)).slice(0, 160).join(''),
            meta: Object.keys(meta).length === 0 ? null : meta,
            ip: here ? AuditContext.ip() : null,
            user_agent: here ? AuditContext.userAgent() : null,
        });
        AuditContext.markRecorded();
    }

    /** AdminAction::recordSave(): an admin's save of a target, or nothingChanged() when nothing did. */
    static async recordSave(admin: User, target: Model, wasLive: boolean | null = null, isLive: boolean | null = null): Promise<void> {
        const changed = AdminAction.changed(target);
        if (changed.length === 0) {
            AuditContext.nothingChanged();
            return;
        }
        const verb = wasLive === null || wasLive === isLive ? 'updated' : isLive ? 'published' : 'unpublished';

        await AdminAction.record(admin, `${AdminAction.typeOf(target)}.${verb}`, target, {
            changed: changed.filter((key) => !['published', 'published_at'].includes(key)),
        });
    }

    private static changed(model: Model): string[] {
        return Object.keys(model.getChanges()).filter((key) => !['updated_at', 'created_at', 'updated_by_id'].includes(key));
    }

    /** AdminAction::targets(): target type -> PHP class, ours and the packages'. */
    static targets(): Record<string, string> {
        const packages = Object.fromEntries(Object.entries(extensions().auditTargets()).map(([type, target]) => [type, target.class]));
        return { ...AdminAction.TARGETS, ...packages };
    }

    static typeOf(target: Model): string {
        const cls = AdminAction.phpClassOf(target);
        const type = Object.entries(AdminAction.targets()).find(([, c]) => c === cls)?.[0];
        if (type === undefined) {
            throw new InvalidArgumentException(`Add ${cls} to AdminAction::TARGETS (or a package's, with Extensions::addAuditTarget) first.`);
        }
        return type;
    }

    private static labelOf(target: Model): string {
        const cls = AdminAction.phpClassOf(target);
        for (const pkg of Object.values(extensions().auditTargets())) {
            if (cls === pkg.class) return pkg.label === null ? `#${String(target.getKey())}` : String(pkg.label(target));
        }
        if (cls === AdminAction.TARGETS.user || cls === AdminAction.TARGETS.workspace) return String(target.getAttribute('name') ?? '');
        return `#${String(target.getKey())}`;
    }

    private static phpClassOf(target: Model): string {
        const cls = target.constructor as typeof Model;
        return cls.phpClass || `App\\Models\\${cls.name}`;
    }

    /** AdminAction::historyFor(): the last 50 staff actions about a person or workspace. */
    static async historyFor(target: Model): Promise<{ id: number; action: string; admin: string; meta: Record<string, unknown>; createdAt: string }[]> {
        const actions = await AdminAction.query().scope('about', target).with('admin').latest('id').limit(50).get();
        const out: { id: number; action: string; admin: string; meta: Record<string, unknown>; createdAt: string }[] = [];
        for (const a of actions) {
            out.push({ id: a.id, action: a.action, admin: await a.adminName(), meta: a.meta ?? {}, createdAt: a.created_at!.toIso8601String() });
        }
        return out;
    }
}
