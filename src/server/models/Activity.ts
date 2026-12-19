/**
 * App\Models\Activity (app/Models/Activity.php), table `activities`.
 *
 * The workspace audit log. Append-only: updating or deleting an entry throws.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { Builder } from '@/server/orm/Builder';
import { LogicException } from './exceptions';
import type { BelongsTo } from '@/server/orm/relations';
import { ImpersonationSession } from './ImpersonationSession';
import { Machine } from './Machine';
import { User } from './User';
import type { Workspace } from './Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { Log } from '@/server/log';
import { NotPortedError } from './hooks/notPorted';

export interface ActivityAttributes {
    id: number;
    workspace_id: number;
    user_id: number | null;
    machine_id: number | null;
    action: string;
    subject: string | null;
    meta: Record<string, unknown> | null;
    created_at: Carbon | null;
    impersonation_session_id: number | null;
    actor_name: string | null;
    actor_email: string | null;
    source: string | null;
    ip: string | null;
    user_agent: string | null;
    request_id: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface Activity extends ActivityAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Activity extends Model {
    static override table = 'activities';
    static override phpClass = 'App\\Models\\Activity';
    static override UPDATED_AT = null;
    static override guarded = ['id'];
    static override casts = {
        meta: 'array',
        created_at: 'datetime',
    } as const;

    static override scopes = {
        byPeople: (q: Builder<Activity>) => q.where((w: Builder<Activity>) => w.whereNotNull('user_id').orWhereNotNull('actor_name').orWhereNotNull('impersonation_session_id')),
        bySystem: (q: Builder<Activity>) => q.whereNull('user_id').whereNull('actor_name').whereNull('impersonation_session_id'),
    };

    protected static override booted(): void {
        this.updating(() => {
            throw new LogicException('Activity entries are never edited.');
        });
        this.deleting(() => {
            throw new LogicException('Activity entries are only pruned.');
        });
    }

    static readonly KEEP_DAYS = 90;
    private static readonly WORKFLOW_EVENTS = { 'monitor.down': 'monitor.down', 'monitor.up': 'monitor.up', 'service.down': 'service.down', 'service.crash_loop': 'service.crash_loop', 'machine.offline': 'machine.offline', 'machine.disk_full': 'machine.disk_full', 'backup.failed': 'backup.failed' } as const;
    private static readonly WORKFLOW_EVENT_WORDS = { 'monitor.down': 'went down', 'monitor.up': 'is back up', 'service.down': 'stopped', 'service.crash_loop': 'keeps restarting', 'machine.offline': 'stopped reporting', 'machine.disk_full': 'is running out of disk', 'backup.failed': 'couldn’t be backed up' } as const;

    /** Activity::record(): an entry by the signed-in person (or `user`); View as entries are theirs as Support. */
    static async record(
        workspace: Workspace | number,
        action: string,
        subject: string | null = null,
        machine: Machine | null = null,
        user: User | null = null,
        meta: Record<string, unknown> = {},
        viewAs: number | null = null,
    ): Promise<void> {
        user ??= await Activity.authUser();
        const session = viewAs ?? AuditContext.viewAsSession(user);
        const entry = await Activity.write(workspace, action, subject, machine, session === null ? user : null, meta, session);
        if (entry !== null && session !== null) {
            await Activity.copyForStaff(entry);
        }
    }

    /** Activity::copyForStaff(): a change made while viewing as someone, in the admin log as the admin. */
    private static async copyForStaff(entry: Activity): Promise<void> {
        try {
            const impersonation = await entry.related<ImpersonationSession | null>('impersonation');
            const { Workspace } = await import('./Workspace');
            const workspace = await Workspace.query().find(entry.workspace_id);
            if (impersonation === null || workspace === null) return;

            const line = await AuditContext.inEnglish(() => Activity.describeLine(entry, true));
            const machine = await entry.related<Machine | null>('machine');
            const { AdminAction } = await import('./AdminAction');
            const meta = Object.fromEntries(
                Object.entries({
                    activity: entry.id,
                    action: entry.action,
                    as: impersonation.user_name,
                    what: [line.verb, line.subject, line.after].filter((part) => part !== null && part !== '' && part !== '0').join(' ').trim(), // array_filter: no falsy parts
                    machine: machine?.name ?? null,
                    detail: line.detail,
                }).filter(([, v]) => v !== null && v !== ''),
            );
            await AdminAction.recordForSession(impersonation, 'viewas.write', workspace, meta);
        } catch (e) {
            if (e instanceof NotPortedError) throw e;
            Log.warning('Could not copy View as activity to the admin log', { activity: entry.id, error: e instanceof Error ? e.message : String(e) });
        }
    }

    /** ActivityLine::describe() ($a, $details): verb, subject, after and detail of an entry. */
    private static describeLine(entry: Activity, details: boolean): { verb: string; subject: string | null; after: string | null; detail: string | null } {
        return ActivityLine.describe(entry, details);
    }

    /**
     * Activity::system(): writes the entry, then hands the workflow triggers to
     * WorkflowEvents (app('App\Support\Workflows\WorkflowEvents'); its stub starts nothing
     * when no enabled workflow listens, and throws NotPortedError when one does).
     */
    static async system(workspace: Workspace | number, action: string, subject: string | null = null, machine: Machine | null = null, meta: Record<string, unknown> = {}): Promise<Activity | null> {
        const entry = await Activity.write(workspace, action, subject, machine, null, meta);

        if (action in Activity.WORKFLOW_EVENTS) {
            const event = action as keyof typeof Activity.WORKFLOW_EVENTS;
            const data = Object.fromEntries(
                Object.entries({
                    machine_id: machine?.id ?? null,
                    machine: machine?.name ?? null,
                    service_key: meta.key ?? null,
                    service: action.startsWith('service.') || action === 'backup.failed' ? subject : null,
                    monitor_id: meta.monitor_id ?? null,
                    monitor: action.startsWith('monitor.') ? subject : null,
                    cause: meta.cause ?? meta.error ?? null,
                }).filter(([, v]) => v !== null && v !== undefined),
            );
            const { app } = await import('@/server/laravel/container');
            const { WorkflowEvents } = await import('@/server/support/Workflows/WorkflowEvents');
            await app
                .make<InstanceType<typeof WorkflowEvents>>('App\\Support\\Workflows\\WorkflowEvents', () => new WorkflowEvents())
                .dispatch(
                    typeof workspace === 'number' ? workspace : workspace.id,
                    Activity.WORKFLOW_EVENTS[event],
                    ((subject ?? '') + ' ' + Activity.WORKFLOW_EVENT_WORDS[event] + (data.cause !== undefined ? `: ${String(data.cause)}` : '')).trim(),
                    data,
                );
        }

        return entry;
    }

    private static async authUser(): Promise<User | null> {
        const { Auth } = await import('@/server/auth');
        const user = Auth.user();
        return user instanceof User ? user : null;
    }

    private static async write(
        workspace: Workspace | number,
        action: string,
        subject: string | null,
        machine: Machine | null,
        user: User | null,
        meta: Record<string, unknown>,
        session: number | null = null,
    ): Promise<Activity | null> {
        meta = { ...AuditContext.via(), ...meta };
        const own = session !== null ? AuditContext.sessionId() === session : user !== null && AuditContext.isRequestUser(user);
        const origin = own && meta.via !== 'workflow';

        let entry: Activity;
        try {
            entry = await Activity.query().create({
                workspace_id: typeof workspace === 'number' ? workspace : workspace.id,
                user_id: user?.id ?? null,
                impersonation_session_id: session,
                actor_name: user?.name ?? null,
                actor_email: user?.email ?? null,
                machine_id: machine?.id ?? null,
                action,
                subject: subject === null ? null : Array.from(subject).slice(0, 200).join(''),
                meta: Object.keys(meta).length === 0 ? null : meta,
                source: AuditContext.source(meta),
                ip: origin ? AuditContext.ip() : null,
                user_agent: origin ? AuditContext.userAgent() : null,
                request_id: origin ? AuditContext.requestId() : null,
            });
        } catch (e) {
            Log.warning('Could not record activity', { action, error: e instanceof Error ? e.message : String(e) });
            return null;
        }
        AuditContext.markRecorded();
        return entry;
    }

    impersonation(): BelongsTo<ImpersonationSession> {
        return this.belongsTo(ImpersonationSession, 'impersonation_session_id', 'id');
    }

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    byPerson(): boolean {
        return this.user_id != null || this.actor_name != null || this.impersonation_session_id != null;
    }
}
