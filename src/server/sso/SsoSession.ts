/**
 * App\Sso\SsoSession (app/Sso/SsoSession.php): what a session keeps about single sign-on: how
 * it signed in (GoogleTeamAccess.VIA is 'sso' and the connection's id), the tracked session, and
 * the sign-ins in flight (state, nonce, PKCE verifier, the SAML request id), at most five of
 * them and for ten minutes.
 */
import crypto from 'node:crypto';
import type { Request } from '@/server/http/Request';
import { now } from '@/server/laravel/clock';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';

export type SsoFlow = Record<string, unknown>;

export class SsoSession {
    static phpClass = 'App\\Sso\\SsoSession';

    static readonly VIA = 'sso';
    static readonly CONNECTION = 'auth.sso_connection';
    static readonly TRACKED = 'auth.sso_session';
    static readonly PENDING = 'login.sso_connection';
    static readonly FLOWS = 'sso.flows';
    static readonly FLOW_SECONDS = 600;

    static connectionId(req: Request): number | null {
        if (!req.hasSession() || req.session().get(GoogleTeamAccess.VIA) !== SsoSession.VIA) return null;
        const id: unknown = req.session().get(SsoSession.CONNECTION);
        if (typeof id === 'number' && Number.isInteger(id)) return id;
        return typeof id === 'string' && id.trim() !== '' && Number.isFinite(Number(id)) ? Math.trunc(Number(id)) : null;
    }

    static putFlow(req: Request, state: string, flow: SsoFlow): void {
        const flows = SsoSession.flows(req);
        flows[state] = { at: now().getTimestamp(), ...flow };
        const entries = Object.entries(flows).slice(-5);
        req.session().put(SsoSession.FLOWS, Object.fromEntries(entries));
    }

    static pullFlow(req: Request, state: string): SsoFlow | null {
        if (state === '') return null;
        const flows = SsoSession.flows(req);
        const flow = Object.prototype.hasOwnProperty.call(flows, state) ? flows[state] : null;
        delete flows[state];
        req.session().put(SsoSession.FLOWS, flows);
        return flow !== null && typeof flow === 'object' ? flow : null;
    }

    static pullSamlFlow(req: Request, connectionId: number, requestId: string): SsoFlow | null {
        for (const [state, flow] of Object.entries(SsoSession.flows(req))) {
            const id = flow.request_id;
            if (flow.connection === connectionId && id !== undefined && id !== null && hashEquals(String(id), requestId)) {
                return SsoSession.pullFlow(req, state);
            }
        }
        return null;
    }

    private static flows(req: Request): Record<string, SsoFlow> {
        const flows: unknown = req.session().get(SsoSession.FLOWS, {});
        if (flows === null || typeof flows !== 'object' || Array.isArray(flows)) return {};
        const oldest = now().getTimestamp() - SsoSession.FLOW_SECONDS;
        return Object.fromEntries(
            Object.entries(flows as Record<string, unknown>).filter(
                (entry): entry is [string, SsoFlow] => entry[1] !== null && typeof entry[1] === 'object' && !Array.isArray(entry[1]) && Math.trunc(Number((entry[1] as SsoFlow).at ?? 0)) > oldest,
            ),
        );
    }
}

/** hash_equals. */
export function hashEquals(known: string, given: string): boolean {
    const a = Buffer.from(known);
    const b = Buffer.from(given);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
