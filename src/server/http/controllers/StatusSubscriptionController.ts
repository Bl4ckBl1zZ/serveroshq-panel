/** App\Http\Controllers\StatusSubscriptionController: email subscriptions to a public status page, and its Atom feed. */
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { StatusSubscriber } from '@/server/models/StatusSubscriber';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { StatusSubscriptions } from '@/server/support/StatusPages/StatusSubscriptions';
import type { Request } from '../Request';
import { HttpResponse, abortIf, json } from '../responses';
import { route } from '../router';
import type { Handler } from '../types';
import { type AnyStatusPage, abortUnlessServedHere, findStatusPage, statusReport } from './PublicStatusController';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

async function page(req: Request, slug: string): Promise<AnyStatusPage> {
    const found = await findStatusPage(slug, false);
    abortIf(found === null || !(await found.live()) || !found.public, 404);
    await abortUnlessServedHere(req, found!);

    return found!;
}

async function subscriber(found: AnyStatusPage, token: string): Promise<StatusSubscriber> {
    const sub = (await found.subscribers().where('token', token).first()) as StatusSubscriber | null;
    abortIf(sub === null, 404);

    return sub!;
}

async function pageSubscriber(found: AnyStatusPage, token: string): Promise<StatusSubscriber | null> {
    const sub = (await found.subscribers().where('token', token).first()) as StatusSubscriber | null;
    // A token from another page must not unsubscribe that person through this page.
    abortIf(sub === null && (await StatusSubscriber.query().where('token', token).exists()), 404);

    return sub;
}

function favicons(): string {
    return config('app.env') === 'local'
        ? '<link rel="icon" href="/favicon-local.png" sizes="64x64" type="image/png">\n    <link rel="icon" href="/favicon-local.svg" type="image/svg+xml">\n    <link rel="apple-touch-icon" href="/apple-touch-icon-local.png">'
        : '<link rel="icon" href="/favicon.ico?v=6" sizes="32x32">\n    <link rel="icon" href="/favicon.png?v=6" sizes="64x64" type="image/png">\n    <link rel="apple-touch-icon" href="/apple-touch-icon.png?v=6">';
}

/** resources/views/status-subscription.blade.php */
async function view(found: AnyStatusPage, title: string, body: string, action: string | null = null): Promise<HttpResponse> {
    const pageUrl = route('status.show', { slug: found.slug });
    const pageTitle = await StatusSubscriptions.title(found);
    const next = action
        ? `            <form method="post" action="${esc(action)}">
                <button type="submit">Unsubscribe</button>
            </form>`
        : `            <p class="next"><a href="${esc(pageUrl)}">Back to ${esc(pageTitle)}</a></p>`;
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <meta name="color-scheme" content="light dark">
    <title>${esc(title)} · ${esc(pageTitle)}</title>
    ${favicons()}
    <style>
        :root { --bg: #fff; --ink: #151515; --muted: #6b6b6b; }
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
        button:focus-visible { outline: 2px solid #3B7BFF; outline-offset: 2px; }
    </style>
</head>
<body>
    <main>
        <h1>${esc(title)}</h1>
        <p>${esc(body)}</p>
${next}
    </main>
</body>
</html>
`;

    return new HttpResponse(html, 200, { 'content-type': 'text/html; charset=UTF-8' });
}

export const store: Handler = async (req, params) => {
    const found = await page(req, String(params.slug));
    const data = await req.validate({ email: ['required', 'string', 'email:rfc', 'max:254'] });

    try {
        await StatusSubscriptions.subscribe(found, String(data.email));
    } catch (e) {
        if (e instanceof RuntimeException) return json({ message: e.message }, 409);
        throw e;
    }

    return json({ message: 'Check your inbox for a link to confirm.' }, 202);
};

export const confirm: Handler = async (req, params) => {
    const found = await page(req, String(params.slug));
    const sub = await subscriber(found, String(params.token));
    sub.confirmed_at ??= now() as never;
    await sub.save();

    return view(found, 'You’re subscribed', 'We’ll email you when something goes wrong on ' + (await StatusSubscriptions.title(found)) + ' and when it’s fixed. Every email has a link to stop them.');
};

export const unsubscribeShow: Handler = async (req, params) => {
    const slug = String(params.slug);
    const token = String(params.token);
    const found = await page(req, slug);
    if ((await pageSubscriber(found, token)) === null) {
        return view(found, 'You’re unsubscribed', 'You won’t get any more emails from ' + (await StatusSubscriptions.title(found)) + '.');
    }

    return view(
        found,
        'Stop emails from ' + (await StatusSubscriptions.title(found)) + '?',
        'You won’t hear about incidents on this status page any more.',
        route('status.unsubscribe.store', { slug, token }),
    );
};

export const unsubscribe: Handler = async (req, params) => {
    const found = await page(req, String(params.slug));
    await (await pageSubscriber(found, String(params.token)))?.delete();

    return view(found, 'You’re unsubscribed', 'You won’t get any more emails from ' + (await StatusSubscriptions.title(found)) + '.');
};

/** ucfirst() */
const ucfirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const feed: Handler = async (req, params) => {
    const slug = String(params.slug);
    const found = await page(req, slug);
    const report = await statusReport(found);
    const pageUrl = route('status.show', { slug });
    const feedUrl = route('status.feed', { slug });
    const notices = report.notices as unknown as { id: number; title: string; updates: { state: string; message: string; at: string }[] }[];
    const ats = notices.flatMap((n) => n.updates.map((u) => u.at)).filter((at) => at !== null && at !== undefined);
    const updated = ats.length > 0 ? ats.reduce((a, b) => (b > a ? b : a)) : now().toIso8601String();

    const entries = notices
        .map((notice) =>
            notice.updates
                .map(
                    (update, index) => `    <entry>
        <title>${esc(ucfirst(update.state))}: ${esc(notice.title)}</title>
        <link href="${esc(pageUrl)}"/>
        <id>${esc(feedUrl)}#incident-${notice.id}-${notice.updates.length - index}</id>
        <updated>${esc(update.at)}</updated>
        <content type="text">${esc(update.message)}</content>
    </entry>
`,
                )
                .join(''),
        )
        .join('');
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
    <title>${esc(report.title)}</title>
    <link href="${esc(pageUrl)}"/>
    <link rel="self" href="${esc(feedUrl)}"/>
    <id>${esc(feedUrl)}</id>
    <updated>${esc(updated)}</updated>
${entries}</feed>
`;

    return new HttpResponse(xml, 200, { 'Content-Type': 'application/atom+xml; charset=utf-8', 'Cache-Control': 'public, max-age=60' });
};
