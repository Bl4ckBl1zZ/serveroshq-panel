/**
 * App\Sso\SessionKiller (app/Sso/SessionKiller.php): ends a session by its id, in the session
 * store. With cookie sessions (not ported: nothing here selects that driver) there's nothing
 * on the server to end.
 */
import { app } from '@/server/laravel/container';
import { sessionConfig, sessionHandler } from '@/server/http/sessionHandlers';

export class SessionKiller {
    static phpClass = 'App\\Sso\\SessionKiller';

    static instance(): SessionKiller {
        return app.make<SessionKiller>(SessionKiller.phpClass, () => new SessionKiller());
    }

    async destroy(sessionId: string): Promise<boolean> {
        if (sessionId === '' || !this.canDestroy()) return false;
        await sessionHandler().destroy(sessionId);
        return true;
    }

    canDestroy(): boolean {
        return sessionConfig().driver !== 'cookie';
    }
}
