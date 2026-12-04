/**
 * App\Support\Auth\GoogleTeamAccess (app/Support/Auth/GoogleTeamAccess.php):
 * people whose Google Workspace domain a workspace verified join it (or ask to)
 * when they sign in with Google, and the session remembers how they signed in
 * (`auth.via`) and their verified domain (`auth.google_hd`).
 *
 *   GoogleTeamAccess.verifiedDomain(account)              // the `hd` when it matches a verified email
 *   await googleTeamAccess().signedIn(req, user, 'google') // RecordAccountEvents::login calls this
 */
import { app } from '@/server/laravel/container';
import { config } from '@/server/laravel/config';
import { transaction } from '@/server/db';
import { route } from '@/server/http/router';
import type { Request } from '@/server/http/Request';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { WorkspaceJoinRequest } from '@/server/models/WorkspaceJoinRequest';
import { Notification } from '@/server/notifications/NotificationManager';
import { WorkspaceJoinRequested } from '@/server/notifications/WorkspaceJoinRequested';
import { extensions } from '@/server/support/Extensions/Extensions';

/** What GoogleTeamAccess reads of a Socialite user (Laravel\Socialite\Contracts\User + getRaw()). */
export interface ProviderAccount {
    getEmail(): string | null;
    getRaw?(): Record<string, unknown>;
}

export type JoinOutcome = ['joined' | 'asked' | 'waiting' | 'member', Workspace];

/** A unique index refused the insert (Illuminate\Database\UniqueConstraintViolationException). */
export function isUniqueViolation(e: unknown): boolean {
    const err = e as { code?: string; errno?: number; message?: string } | null;
    if (!err) return false;
    return (
        err.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
        err.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
        err.code === '23505' ||
        err.code === 'ER_DUP_ENTRY' ||
        err.errno === 1062 ||
        /UNIQUE constraint failed|duplicate key value/i.test(err.message ?? '')
    );
}

export class GoogleTeamAccess {
    static phpClass = 'App\\Support\\Auth\\GoogleTeamAccess';
    static readonly VIA = 'auth.via';
    static readonly HD = 'auth.google_hd';
    static readonly PENDING_HD = 'login.google_hd';

    static verifiedDomain(account: ProviderAccount): string | null {
        const raw = typeof account.getRaw === 'function' ? account.getRaw() : {};
        if ((raw.email_verified ?? raw.verified_email ?? false) !== true) return null;
        const hd = raw.hd;
        const email = String(account.getEmail() ?? '').trim().toLowerCase();
        const at = email.lastIndexOf('@');
        const domain = at >= 0 ? email.slice(at + 1) : '';
        if (typeof hd !== 'string' || domain === '') return null;
        return hd.trim().toLowerCase() === domain ? domain : null;
    }

    async signedIn(req: Request, user: User, method: string): Promise<void> {
        if (!req.hasSession()) return;
        const session = req.session();
        const pending = session.pull(GoogleTeamAccess.PENDING_HD);
        session.put(GoogleTeamAccess.VIA, method);

        for (const hooks of extensions().signInHooks()) await hooks.signedIn(req, user, method);

        const hd = method === 'google' && typeof pending === 'string' && pending !== '' ? pending : null;
        if (hd === null) {
            session.forget(GoogleTeamAccess.HD);
            return;
        }
        session.put(GoogleTeamAccess.HD, hd);

        const outcome = await this.join(user, hd);
        if (outcome === null || outcome[0] === 'member' || session.has('url.intended')) return;

        session.put(
            'url.intended',
            outcome[0] === 'joined' ? outcome[1].url() : String(config('app.url') ?? '').replace(/\/+$/, '') + route('join-requests.show', {}, false),
        );
    }

    async join(user: User, domain: string): Promise<JoinOutcome | null> {
        const row = await WorkspaceEmailDomain.query().where('domain', domain.toLowerCase()).whereNotNull('verified_at').first();
        const workspace = row ? await row.related<Workspace | null>('workspace') : null;

        if (!workspace || workspace.domain_join === 'off' || !workspace.hasGoogleTeamAccess()) return null;
        if (await workspace.hasMember(user)) return ['member', workspace];
        if (await workspace.joinRequests().where('user_id', user.id).where('state', WorkspaceJoinRequest.DENIED).exists()) return null;

        if (workspace.domain_join === 'auto') {
            const custom = workspace.domain_join_custom_role_id == null ? null : await WorkspaceCustomRole.query().find(workspace.domain_join_custom_role_id);
            const role = custom !== null ? 'viewer' : workspace.domain_join_role;

            await transaction(async () => {
                await workspace.members().attach(user.id, { role, custom_role_id: custom?.id ?? null });
                for (const request of await workspace.joinRequests().where('user_id', user.id).scope('pending').get()) {
                    await request.decide(WorkspaceJoinRequest.APPROVED, null);
                }
            });
            const known = WorkspaceRole.tryFrom(role);
            await Activity.record(workspace, 'member.join', null, null, user, {
                role: custom?.name ?? (known === null ? role : WorkspaceRole.label(known)),
                via: 'google_domain',
                domain,
            });
            return ['joined', workspace];
        }

        if (await workspace.joinRequests().where('user_id', user.id).scope('pending').exists()) return ['waiting', workspace];

        try {
            await workspace.joinRequests().create({ user_id: user.id, domain });
        } catch (e) {
            if (isUniqueViolation(e)) return ['waiting', workspace];
            throw e;
        }
        await Activity.record(workspace, 'member.request', null, null, user, { domain });

        const admins: User[] = [];
        for (const member of await workspace.members().get()) {
            if (await workspace.allows(member, WorkspacePermission.ManageMembers)) admins.push(member);
        }
        await Notification.send(admins, new WorkspaceJoinRequested(workspace, user, domain));
        return ['asked', workspace];
    }
}

/** app(GoogleTeamAccess::class). */
export function googleTeamAccess(): GoogleTeamAccess {
    return app.make<GoogleTeamAccess>(GoogleTeamAccess.phpClass, () => new GoogleTeamAccess());
}
