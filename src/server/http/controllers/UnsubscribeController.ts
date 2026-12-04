/**
 * App\Http\Controllers\UnsubscribeController (app/Http/Controllers/UnsubscribeController.php):
 * the signed one-click unsubscribe page, for every email or one list (alerts, the weekly
 * summary, trial emails, feedback ideas). Renders resources/views/unsubscribe.blade.php.
 *
 *   show   GET   unsubscribe  unsubscribe
 *   store  POST  unsubscribe  unsubscribe.store
 */
import { sql } from 'kysely';
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { validateEmailValue } from '@/server/laravel/validation/email';
import { escapeHtml } from '@/server/mail/views';
import { Unsubscribes } from '@/server/mail/Unsubscribes';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import type { Request } from '../Request';
import { HttpResponse, abortIf, abortUnless } from '../responses';
import type { Handler } from '../types';

interface Copy {
    ask: string;
    askBody: string;
    doneTitle: string;
    doneBody: string;
    settings: string | null;
}

function copy(list: string | null, workspace: Workspace | null, email: string | null = null): Copy {
    const name = workspace?.name ?? '';
    switch (list) {
        case 'alerts':
            return {
                ask: `Stop alert emails from ${name}?`,
                askBody: 'You won’t be emailed when something breaks in this workspace. Its other owners and admins still will be, and the problems still show in ServerOS.',
                doneTitle: 'Alert emails are off',
                doneBody: `You won’t get alert emails from ${name}. You can turn them back on, or pick only some kinds, in its settings.`,
                settings: workspace ? workspace.url('/settings') : null,
            };
        case 'summary':
            return {
                ask: `Stop the weekly summary for ${name}?`,
                askBody: 'You won’t get the Monday email about this workspace any more.',
                doneTitle: 'Weekly summary is off',
                doneBody: `You won’t get the Monday email about ${name}. You can turn it back on in your settings.`,
                settings: workspace ? workspace.url('/settings/profile') : null,
            };
        case 'trial':
            return {
                ask: `Stop trial emails for ${name}?`,
                askBody: 'You won’t get the reminders before this workspace’s trial ends, or the note when it has. The panel still shows how long is left.',
                doneTitle: 'Trial emails are off',
                doneBody: `You won’t get any more emails about ${name}’s trial. You can pick a plan any time from Billing.`,
                settings: null,
            };
        case 'feedback':
            return {
                ask: 'Stop emails about feedback ideas?',
                askBody: 'You won’t be emailed when an idea you posted or voted for on the feedback board is planned, in progress or shipped.',
                doneTitle: 'Feedback emails are off',
                doneBody: 'You won’t get emails about ideas on the feedback board any more. The roadmap still shows where each one is.',
                settings: null,
            };
        default:
            return {
                ask: 'Unsubscribe from ServerOS emails?',
                askBody: `We’ll stop emailing ${email ?? 'you'}, apart from emails about your account, like resetting a password.`,
                doneTitle: 'You’re unsubscribed',
                doneBody: `We won’t email ${email ?? 'you'} again, apart from emails about your account.`,
                settings: null,
            };
    }
}

/** partials/favicons.blade.php. */
function favicons(): string {
    return config('app.env') === 'local'
        ? '<link rel="icon" href="/favicon-local.png" sizes="64x64" type="image/png">\n    <link rel="icon" href="/favicon-local.svg" type="image/svg+xml">\n    <link rel="apple-touch-icon" href="/apple-touch-icon-local.png">'
        : '<link rel="icon" href="/favicon.ico?v=6" sizes="32x32">\n    <link rel="icon" href="/favicon.png?v=6" sizes="64x64" type="image/png">\n    <link rel="apple-touch-icon" href="/apple-touch-icon.png?v=6">';
}

const STYLE = `        :root { --bg: #fff; --ink: #151515; --muted: #6b6b6b; }
        @media (prefers-color-scheme: dark) {
            :root { --bg: #0b0b0d; --ink: #eeeeec; --muted: #9a9a9a; }
        }
        body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px 16px; box-sizing: border-box; background: var(--bg); color: var(--ink); font: 14px/1.6 -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; }
        main { width: 100%; max-width: 360px; }
        h1 { margin: 0 0 4px; font-size: 14px; font-weight: 600; }
        p { margin: 0; color: var(--muted); overflow-wrap: anywhere; }
        .next { margin-top: 12px; }
        a { color: inherit; font-weight: 500; }
        button { margin-top: 16px; height: 32px; padding: 0 12px; border: 1px solid rgb(59 123 255 / 0.6); border-radius: 6px; background: #1C4BB0; color: #fff; font: inherit; font-size: 13px; line-height: 16px; font-weight: 500; cursor: pointer; transition: background-color 150ms, border-color 150ms, scale 150ms; }
        button:hover { border-color: #3B7BFF; background: #2257C7; }
        button:active { scale: 0.97; }
        button:focus-visible { outline: 2px solid #3B7BFF; outline-offset: 2px; }`;

/** resources/views/unsubscribe.blade.php. */
function view(done: boolean, action: string | null, text: Copy): HttpResponse {
    const e = escapeHtml;
    const body = done
        ? `            <h1>${e(text.doneTitle)}</h1>
            <p>${e(text.doneBody)}</p>${text.settings ? `\n                <p class="next"><a href="${e(text.settings)}">Open settings</a></p>` : ''}`
        : `            <h1>${e(text.ask)}</h1>
            <p>${e(text.askBody)}</p>
            <form method="post" action="${e(action)}">
                <button type="submit">Unsubscribe</button>
            </form>`;
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <meta name="color-scheme" content="light dark">
    <title>${e(done ? text.doneTitle : 'Unsubscribe')} · ServerOS</title>
    ${favicons()}
    <style>
${STYLE}
    </style>
</head>
<body>
    <main>
${body}
    </main>
</body>
</html>
`;
    return new HttpResponse(html, 200, { 'content-type': 'text/html; charset=UTF-8' });
}

/** UnsubscribeController::finished(): the page once it's done, for the status page's own unsubscribe. */
export function finished(): HttpResponse {
    return view(true, null, copy(null, null));
}

async function target(req: Request): Promise<[string, string | null, Workspace | null]> {
    const email = req.query.email;
    abortUnless(typeof email === 'string' && validateEmailValue(email, ['filter']), 404);

    const list = req.query.list ?? null;
    abortUnless(list === null || (typeof list === 'string' && (Unsubscribes.LISTS as readonly string[]).includes(list)), 404);
    const theList = list as string | null;

    const workspace = theList === null || theList === 'feedback' ? null : await Workspace.query().find(Math.trunc(Number(req.query.workspace ?? 0)) || 0);
    abortIf(theList !== null && theList !== 'feedback' && workspace === null, 404);

    return [Unsubscribes.normalise(email as string), theList, workspace];
}

async function member(email: string, workspace: Workspace): Promise<User | null> {
    return workspace.members().withPivot('alert_emails', 'weekly_summary').whereRaw(sql`lower(users.email) = ${email}`).first();
}

async function done(email: string, list: string | null, workspace: Workspace | null): Promise<boolean> {
    if (list === 'feedback') {
        return !(await User.query().whereRaw(sql`lower(email) = ${email}`).where('feedback_emails', true).exists());
    }
    if (list === null || workspace === null) return Unsubscribes.has(email);

    const found = await member(email, workspace);
    if (found === null) return true;
    if (list === 'trial') return workspace.trial_emails_off_at !== null && workspace.trial_emails_off_at !== undefined;

    const pivot = found.getRelation<{ alert_emails?: string | null; weekly_summary?: boolean | number | null; getAttribute?: (k: string) => unknown }>('pivot');
    const read = (key: 'alert_emails' | 'weekly_summary') => (typeof pivot.getAttribute === 'function' ? pivot.getAttribute(key) : pivot[key]);

    return list === 'alerts' ? read('alert_emails') === 'none' : !read('weekly_summary');
}

export const show: Handler = async (req) => {
    const [email, list, workspace] = await target(req);
    const isDone = await done(email, list, workspace);

    return view(isDone, isDone ? null : req.fullUrl(), copy(list, workspace, email));
};

export const store: Handler = async (req) => {
    const [email, list, workspace] = await target(req);

    if (list === null) {
        await Unsubscribes.add(email);
    } else if (list === 'feedback') {
        await User.query().whereRaw(sql`lower(email) = ${email}`).update({ feedback_emails: false });
    } else if (list === 'trial') {
        if (workspace !== null && (await member(email, workspace)) !== null) {
            await workspace.forceFill({ trial_emails_off_at: workspace.trial_emails_off_at ?? now() }).saveQuietly();
        }
    } else if (workspace !== null) {
        const user = await member(email, workspace);
        if (user !== null) {
            await workspace.members().updateExistingPivot(user.id, list === 'alerts' ? { alert_emails: 'none' } : { weekly_summary: false });
        }
    }

    return view(true, null, copy(list, workspace, email));
};
