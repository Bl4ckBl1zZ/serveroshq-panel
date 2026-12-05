/**
 * App\Support\Mail\Unsubscribes: signed one-click unsubscribe links per list
 * (alerts, summary, feedback, trial) and the email_unsubscribes table.
 *
 *   const link = Unsubscribes.url('ada@example.com', 'alerts', workspace.id);
 *   mail = Unsubscribes.attach(mail, link, 'Stop alert emails from this workspace');
 *   if (await Unsubscribes.has(email)) return;
 */
import { db, driver } from '@/server/db';
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { signedRoute } from '@/server/laravel/url';
import type { MailMessage } from '@/server/notifications/MailMessage';

const filled = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && v.trim() === '');

export const Unsubscribes = {
    LISTS: ['alerts', 'summary', 'feedback', 'trial'] as const,

    url(email: string, list: string | null = null, workspace: number | null = null): string {
        const params: Record<string, unknown> = { email: Unsubscribes.normalise(email) };
        if (list !== null) params.list = list;
        if (workspace !== null) params.workspace = workspace;
        return signedRoute('unsubscribe', params);
    },

    attach(mail: MailMessage, url: string, label = 'Unsubscribe'): MailMessage {
        mail.withSymfonyMessage((message) => {
            message.getHeaders().addTextHeader('List-Unsubscribe', `<${url}>`);
            message.getHeaders().addTextHeader('List-Unsubscribe-Post', 'List-Unsubscribe=One-Click');
        });
        const salutation = filled(mail.salutationValue) ? (mail.salutationValue as string) : `Regards,\n${String(config('app.name'))}`;
        mail.viewData.unsubscribe = { url, label };
        return mail.salutation(`${salutation}\n\n[${label}](${url})`);
    },

    async has(email: string): Promise<boolean> {
        const row = await db().selectFrom('email_unsubscribes').select('email').where('email', '=', Unsubscribes.normalise(email)).executeTakeFirst();
        return row !== undefined;
    },

    async add(email: string): Promise<void> {
        const normalised = Unsubscribes.normalise(email);
        const q = db()
            .insertInto('email_unsubscribes')
            .values({ email: normalised, created_at: now(), updated_at: now() } as never);
        await (driver() === 'pgsql' ? q.onConflict((oc) => oc.doNothing()) : driver() === 'sqlite' ? q.orIgnore() : q.ignore()).execute();
        const { event, EmailUnsubscribed } = await import('@/server/events');
        await event(new EmailUnsubscribed(normalised));
    },

    normalise(email: string): string {
        return email.trim().toLowerCase();
    },
};
