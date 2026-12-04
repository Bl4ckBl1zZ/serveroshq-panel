/**
 * App\Http\Controllers\Settings\SessionController: the devices signed in to the
 * account (sessions table, JSON payloads: port/FACTS.md §1 Sessions), signing one
 * out (sessions.destroy) or all others (sessions.destroy-others).
 */
import crypto from 'node:crypto';
import { Auth, SessionGuard } from '@/server/auth';
import { Carbon } from '@/server/laravel/carbon';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import { __ } from '@/server/laravel/translator';
import { AccountEvent } from '@/server/models/AccountEvent';
import type { User } from '@/server/models/User';
import { rawDb } from '@/server/orm/db';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited } from '@/server/support/Audit/AuditCoverage';
import { Device } from '@/server/support/Audit/Device';
import { Impersonation } from '../../impersonation';
import { Inertia } from '../../inertia';
import { back } from '../../redirect';
import type { Request } from '../../Request';
import type { Handler } from '../../types';

export interface SessionRow {
    id: string;
    ip_address: string | null;
    user_agent: string | null;
    payload: string;
    last_activity: number | string;
}

export interface DeviceRow {
    key: string;
    device: string | null;
    ip: string | null;
    lastActiveAt: string;
    current: boolean;
}

const table = () => config<string>('session.table', 'sessions') ?? 'sessions';

export const audit = { destroy: Audited, destroyOthers: Audited };

/** SessionController::devices(): the Security page's list, the current device first. */
export async function devices(req: Request): Promise<DeviceRow[]> {
    const current = req.hasSession() ? req.session().getId() : null;

    const rows = (await sessions(req.user<User>()!))
        .filter((s) => !viewingAs(s))
        .map((s) => ({
            key: key(s.id),
            device: Device.label(s.user_agent),
            ip: s.ip_address,
            lastActiveAt: Carbon.createFromTimestamp(Number(s.last_activity)).toIso8601String(),
            current: s.id === current,
        }));

    // sortByDesc(fn => [current, lastActiveAt]): PHP compares the arrays element by element; the sort is stable.
    const compare = (a: DeviceRow, b: DeviceRow) => (a.current === b.current ? (a.lastActiveAt < b.lastActiveAt ? -1 : a.lastActiveAt > b.lastActiveAt ? 1 : 0) : a.current ? 1 : -1);
    return rows.map((row, i) => ({ row, i })).sort((x, y) => compare(y.row, x.row) || x.i - y.i).map(({ row }) => row);
}

export const destroy: Handler = async (req, params) => {
    const user = req.user<User>()!;
    const wanted = String(params.key ?? req.routeParameter('key'));
    const session = (await sessions(user)).find((s) => key(s.id) === wanted && s.id !== req.session().getId());
    if (session === undefined) {
        AuditContext.nothingChanged();

        return back();
    }

    await rawDb().deleteFrom(table()).where('id', '=', session.id).execute();
    await forgetRememberedBrowsers(req, user);
    await AccountEvent.record(user, 'sessions.signed_out', { scope: 'one', device: Device.label(session.user_agent) ?? session.ip_address });
    Inertia.flash('toast', { type: 'success', message: __('Signed out.') });

    return back();
};

export const destroyOthers: Handler = async (req) => {
    const user = req.user<User>()!;
    const count = await signOutOthers(req, user);
    await AccountEvent.record(user, 'sessions.signed_out', { scope: 'others', count });
    Inertia.flash('toast', { type: 'success', message: __('Signed out everywhere else.') });

    return back();
};

/** SessionController::signOutOthers(): every other session of the user, and remembered browsers. Returns how many. */
export async function signOutOthers(req: Request, user: User): Promise<number> {
    const result = await rawDb().deleteFrom(table()).where('user_id', '=', user.id).where('id', '!=', req.session().getId()).executeTakeFirst();
    await forgetRememberedBrowsers(req, user);

    return Number(result.numDeletedRows ?? 0);
}

async function forgetRememberedBrowsers(req: Request, user: User): Promise<void> {
    await user.forceFill({ remember_token: Str.random(60) }).saveQuietly();

    const guard = Auth.guard('web');
    if (guard instanceof SessionGuard && req.cookie(guard.getRecallerName()) !== null) {
        await guard.login(user, true);
    }
}

/** SessionController::sessions(): the user's rows, most recently active first. */
export async function sessions(user: User): Promise<SessionRow[]> {
    return (await rawDb()
        .selectFrom(table())
        .select(['id', 'ip_address', 'user_agent', 'payload', 'last_activity'])
        .where('user_id', '=', user.id)
        .orderBy('last_activity', 'desc')
        .execute()) as SessionRow[];
}

/** SessionController::viewingAs(): a View as session (or a payload that isn't JSON) is not listed. */
export function viewingAs(session: SessionRow): boolean {
    const payload = String(session.payload ?? '');
    // base64_decode($payload, true): strict, so anything outside the alphabet fails.
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload.replace(/[\s]/g, ''))) return true;
    let data: unknown;
    try {
        data = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
    } catch {
        return true;
    }

    return data === null || typeof data !== 'object' || Object.prototype.hasOwnProperty.call(data, Impersonation.KEY);
}

/** SessionController::key(): substr(hash_hmac('sha256', id, config('app.key')), 0, 32). */
export function key(id: string): string {
    return crypto.createHmac('sha256', String(config('app.key') ?? '')).update(id).digest('hex').slice(0, 32);
}
