/**
 * App\Support\Mail\MailHealth: where the panel's email goes, when it last worked, and
 * what failed (the admin's mail settings).
 *
 *   await MailHealth.sent();                         // on MessageSent
 *   await MailHealth.record(error, 'smtp');          // keep the last 50 failures
 *   const error = await MailHealth.sendTest(user);   // null when it went
 *   const props = await MailHealth.props();
 */
import { Cache } from '@/server/laravel/cache';
import { config } from '@/server/laravel/config';
import { now, time } from '@/server/laravel/clock';
import { Carbon } from '@/server/laravel/carbon';
import { Str } from '@/server/laravel/str';
import { isNumeric } from '@/server/laravel/validation/support';
import { MailFailure } from '@/server/models/MailFailure';
import { Mail } from './MailManager';
import { TestEmail } from './TestEmail';

const LAST_SENT = 'mail-health:last-sent';

export interface MailRoute {
    mailer: string;
    transport: string;
    host: string | null;
}

function transport(mailer: string): string {
    return String(config(`mail.mailers.${mailer}.transport`, '') ?? '');
}

function route(mailer: string): MailRoute {
    const host = config(`mail.mailers.${mailer}.host`);
    const port = config(`mail.mailers.${mailer}.port`);
    return { mailer, transport: transport(mailer), host: typeof host === 'string' && host !== '' ? host + (port ? `:${String(port)}` : '') : null };
}

function errorMessage(e: unknown): string {
    if (e instanceof Error) return e.message || e.name;
    return String(e);
}

export const MailHealth = {
    KEEP: 50,
    SHOWN: 10,

    async sent(): Promise<void> {
        await Cache.forever(LAST_SENT, time());
    },

    async record(e: unknown, mailer: string | null = null): Promise<void> {
        try {
            await MailFailure.query().create({
                mailer: Str.limit(mailer ?? String(config('mail.default')), 40, ''),
                error: Str.limit(MailHealth.redact(errorMessage(e)), 2000),
            });
            const cutoff = await MailFailure.query().orderByDesc('id').skip(MailHealth.KEEP).value<number>('id');
            if (cutoff !== null) await MailFailure.query().where('id', '<=', cutoff).delete();
        } catch {
            // Recording a failure must never become a second failure, for example when the database is down too.
        }
    },

    /** Sends the test email to the person asking. Returns null when it went, or the error when it didn't. */
    async sendTest(user: { email: string }): Promise<string | null> {
        try {
            await Mail.to(user.email).send(new TestEmail());
        } catch (e) {
            await MailHealth.record(e);
            return MailHealth.redact(errorMessage(e));
        }
        return null;
    },

    async props(): Promise<{
        mailer: string;
        transport: string;
        routes: MailRoute[];
        delivers: boolean;
        from: string | null;
        lastSentAt: string | null;
        failures: { id: number; mailer: string; error: string; at: string }[];
    }> {
        const def = String(config('mail.default'));
        const t = transport(def);
        const routes = ['failover', 'roundrobin'].includes(t) ? ((config(`mail.mailers.${def}.mailers`, []) as unknown[]) ?? []).map((n) => route(String(n))) : [route(def)];
        const lastSent = await Cache.get(LAST_SENT);
        const failures = await MailFailure.query().latest('id').limit(MailHealth.SHOWN).get();
        return {
            mailer: def,
            transport: t,
            routes,
            delivers: routes.some((r) => !['log', 'array', ''].includes(r.transport)),
            from: String(config('mail.from.address') ?? '') || null,
            // Redis (and some other stores) return the timestamp as a numeric string rather than an int.
            lastSentAt: isNumeric(lastSent) ? now().setTimestamp(Math.trunc(Number(lastSent))).toIso8601String() : null,
            failures: failures.map((f) => {
                const row = f as unknown as { id: number; mailer: string; error: string; created_at: Carbon };
                return { id: row.id, mailer: row.mailer, error: row.error, at: Carbon.parse(row.created_at).toIso8601String() };
            }),
        };
    },

    /** Take any configured secret out of a transport error, in case a provider echoes it. */
    redact(message: string): string {
        const candidates: unknown[] = [config('services.resend.key'), config('services.postmark.token'), config('services.ses.secret')];
        for (const mailer of Object.values((config('mail.mailers', {}) as Record<string, unknown>) ?? {})) {
            if (mailer && typeof mailer === 'object') {
                candidates.push((mailer as Record<string, unknown>).password ?? null, (mailer as Record<string, unknown>).url ?? null);
            }
        }
        const secrets = [...new Set(candidates.filter((s): s is string => typeof s === 'string' && s.length >= 4))];
        let out = message;
        for (const secret of secrets) out = out.split(secret).join('[hidden]');
        return out;
    },
};
