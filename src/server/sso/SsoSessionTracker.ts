/**
 * App\Sso\SsoSessionTracker (app/Sso/SsoSessionTracker.php): the sessions signed in through a
 * connection, with what the identity provider names them by, so a logout from the provider
 * (SAML single logout, OIDC back-channel logout) can end them. An ended session leaves a marker
 * in the cache, so a copy of it on a workspace's own domain ends too (EndSsoSessionsEndedElsewhere).
 */
import type { Request } from '@/server/http/Request';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { Builder } from '@/server/orm/Builder';
import { TrackedSsoSession } from './models/TrackedSsoSession';
import type { WorkspaceSsoConnection } from './models/WorkspaceSsoConnection';
import { SessionKiller } from './SessionKiller';
import { SsoSession } from './SsoSession';

export type SsoSessionIds = Partial<Record<'saml_name_id' | 'saml_name_id_format' | 'saml_session_index' | 'oidc_sid' | 'oidc_sub' | 'id_token', string | null>>;

export class SsoSessionTracker {
    static phpClass = 'App\\Sso\\SsoSessionTracker';

    constructor(private readonly killer: SessionKiller = SessionKiller.instance()) {}

    static instance(): SsoSessionTracker {
        return app.make<SsoSessionTracker>(SsoSessionTracker.phpClass, () => new SsoSessionTracker());
    }

    async start(req: Request, connection: WorkspaceSsoConnection, user: User, ids: SsoSessionIds): Promise<TrackedSsoSession> {
        const tracked = await TrackedSsoSession.query().create({
            connection_id: connection.id,
            user_id: user.id,
            session_id: req.session().getId(),
            ...Object.fromEntries(Object.entries(ids).map(([key, value]) => [key, typeof value === 'string' && value !== '' ? value : null])),
        });
        req.session().put(SsoSession.TRACKED, tracked.id);
        return tracked;
    }

    async carry(req: Request, trackedId: number, userId: number): Promise<void> {
        const from = await TrackedSsoSession.query().whereKey(trackedId).where('user_id', userId).first();
        if (from === null || (await SsoSessionTracker.ended(trackedId))) return;
        const copy = from.replicate();
        copy.session_id = req.session().getId();
        await copy.save();
        req.session().put(SsoSession.TRACKED, copy.id);
    }

    async current(req: Request): Promise<TrackedSsoSession | null> {
        const id: unknown = req.hasSession() ? req.session().get(SsoSession.TRACKED) : null;
        return typeof id === 'number' && Number.isInteger(id) ? await TrackedSsoSession.query().with('connection.workspace').find(id) : null;
    }

    async forget(tracked: TrackedSsoSession): Promise<void> {
        await TrackedSsoSession.query().where('session_id', tracked.session_id).delete();
        await tracked.delete();
    }

    async endAtIdp(connection: WorkspaceSsoConnection, match: (query: Builder<TrackedSsoSession>) => unknown, via: string): Promise<number> {
        const query: Builder<TrackedSsoSession> = connection.sessions();
        match(query);
        const sessions = await query.with('user').get();

        let ended = 0;
        for (const tracked of sessions) {
            await this.end(tracked);
            ended++;
        }
        const byUser = new Map<number, TrackedSsoSession[]>();
        for (const tracked of sessions) byUser.set(tracked.user_id, [...(byUser.get(tracked.user_id) ?? []), tracked]);
        for (const own of byUser.values()) {
            const user = await own[0].related<User | null>('user');
            if (user) {
                const workspace = await connection.related<Workspace>('workspace');
                await Activity.record(workspace, 'sso.logout_by_idp', connection.name, null, user, { via, sessions: own.length });
            }
        }
        return ended;
    }

    async end(tracked: TrackedSsoSession): Promise<void> {
        await this.killer.destroy(tracked.session_id);
        await Cache.put(SsoSessionTracker.markerKey(tracked.id), true, now().addMinutes(Math.max(60, Math.trunc(Number(config('session.lifetime', 120))) * 2)));
        await tracked.delete();
    }

    static async ended(trackedId: number): Promise<boolean> {
        return Cache.has(SsoSessionTracker.markerKey(trackedId));
    }

    private static markerKey(trackedId: number): string {
        return `sso:session-ended:${trackedId}`;
    }
}
