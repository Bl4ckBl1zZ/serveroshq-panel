/**
 * App\Http\Middleware\TrackViewAs (app/Http/Middleware/TrackViewAs.php): while
 * staff view as someone, keep the session's last use, note the pages they open
 * (once a minute each, secrets in the address left out), and put a change that
 * recorded nothing else in the admin log.
 */
import crypto from 'node:crypto';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { AdminAction } from '@/server/models/AdminAction';
import { ImpersonationSession } from '@/server/models/ImpersonationSession';
import { ImpersonationView } from '@/server/models/ImpersonationView';
import { Machine } from '@/server/models/Machine';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { wroteSilently } from '@/server/support/Audit/AuditCoverage';
import { PageName } from '@/server/support/Audit/PageName';
import { Impersonation } from '../../impersonation';
import type { Request } from '../../Request';
import type { Middleware, RouteDef } from '../../types';

const SECRET_PARAMETERS = ['token', 'signature', 'secret', 'code'];

const isScalar = (value: unknown): value is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof value);

/** PHP's array_filter() without a callback: drops null, '', '0', 0 and false. */
const filled = (value: unknown): boolean => value !== null && value !== undefined && value !== '' && value !== '0' && value !== 0 && value !== false;

export const trackViewAs: Middleware = async (req, next) => {
    const response = await next(req);

    const id = Impersonation.sessionId(req);
    if (id === null) return response;

    if (await Cache.add(`view-as:${id}:seen`, true, 60)) {
        await ImpersonationSession.query().whereKey(id).whereNull('ended_at').update({ last_seen_at: now() });
    }

    const route = req.route;
    const name = route?.def.name ?? null;
    if (req.isMethod('GET') && route && name !== null && response.status >= 200 && response.status < 300) {
        const parameters: Record<string, string | null> = {};
        for (const [key, value] of Object.entries(route.parameters as Record<string, unknown>)) {
            parameters[key] = !isScalar(value) ? null : SECRET_PARAMETERS.includes(key) ? '…' : String(value);
        }
        const hash = crypto.createHash('md5').update(name + JSON.stringify(parameters)).digest('hex');
        if (await Cache.add(`view-as:${id}:page:${hash}`, true, 60)) {
            await ImpersonationView.query().create({
                impersonation_session_id: id,
                route: Array.from(name).slice(0, 120).join(''),
                parameters: Object.keys(parameters).length === 0 ? null : parameters,
            });
        }
    }

    if (route && wroteSilently(req, response)) {
        const admin = await Impersonation.impersonator(req);
        if (admin instanceof User) await noteChange(req, route.def, admin);
    }

    return response;
};

async function noteChange(req: Request, def: RouteDef, admin: User): Promise<void> {
    const name = def.name ?? def.uri;
    const parts = name.split('.');
    const last = parts[parts.length - 1];
    const verb = last === 'store' ? 'added' : last === 'destroy' ? 'removed' : 'changed';
    if (['store', 'update', 'destroy'].includes(last)) parts.pop();

    const workspace = req.routeParameter<unknown>('workspace', null);
    const machine = req.routeParameter<unknown>('machine', null);
    const viewed = req.user<unknown>();

    const meta = Object.fromEntries(
        Object.entries({
            action: Str.limit(name, 120, ''),
            as: viewed instanceof User ? viewed.name : null,
            what: `${verb} ${PageName.of(parts.join('.'))}`,
            machine: machine instanceof Machine ? machine.name : null,
            staff_only: true,
        }).filter(([, value]) => filled(value)),
    );

    await AdminAction.record(admin, 'viewas.write', workspace instanceof Workspace ? workspace : viewed instanceof User ? viewed : null, meta);
}
