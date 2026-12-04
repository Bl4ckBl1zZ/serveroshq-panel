/**
 * App\Http\Controllers\PublicStatusController: a status page as the public sees it (the page,
 * its embed, link preview picture, JSON and badge), for a machine's page or the fleet page.
 */
import { config } from '@/server/laravel/config';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { md5 } from '@/server/laravel/hmac';
import { Str } from '@/server/laravel/str';
import type { Machine } from '@/server/models/Machine';
import { StatusPage } from '@/server/models/StatusPage';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { extensions } from '@/server/support/Extensions/Extensions';
import { FleetStatusReport } from '@/server/support/StatusPages/FleetStatusReport';
import { StatusDiscordEmbed } from '@/server/support/StatusPages/StatusDiscordEmbed';
import { StatusOgImage } from '@/server/support/StatusPages/StatusOgImage';
import { type Report, StatusReport } from '@/server/support/StatusPages/StatusReport';
import { phpRound } from '@/server/support/Integrations/cloud';
import { inertia } from '../inertia';
import { redirect } from '../redirect';
import type { Request } from '../Request';
import { HttpResponse, abortIf, abortUnless, json, response } from '../responses';
import { route, url } from '../router';
import type { Handler } from '../types';

export type AnyStatusPage = StatusPage | WorkspaceStatusPage;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');

/** The page for a slug: a machine's first, then the fleet page. */
export async function findStatusPage(slug: string, serviceGroups = true): Promise<AnyStatusPage | null> {
    const machinePage = (await StatusPage.query()
        .where('slug', slug)
        .with(...(serviceGroups ? ['machine.workspace', 'machine.serviceGroups'] : ['machine.workspace']))
        .first()) as StatusPage | null;
    if (machinePage !== null) return machinePage;

    return (await WorkspaceStatusPage.query().where('slug', slug).with('workspace').first()) as WorkspaceStatusPage | null;
}

export async function workspaceOfPage(page: AnyStatusPage): Promise<Workspace> {
    return page instanceof WorkspaceStatusPage ? page.related<Workspace>('workspace') : (await page.related<Machine>('machine')).related<Workspace>('workspace');
}

/** PublicStatusController::abortUnlessServedHere(): a custom domain shows only its workspace's pages. */
export async function abortUnlessServedHere(req: Request, page: AnyStatusPage): Promise<void> {
    const workspace = req.attributes.get('custom_workspace');
    if (typeof workspace === 'number' && Number.isInteger(workspace) && workspace !== 0) {
        abortIf((await workspaceOfPage(page)).id !== workspace, 404);
    }
}

export async function statusReport(page: AnyStatusPage): Promise<Report> {
    return page instanceof WorkspaceStatusPage ? new FleetStatusReport(page).toArray() : new StatusReport(page).toArray();
}

export function statusLink(req: Request, page: AnyStatusPage, file = ''): string {
    const base = req.attributes.get('status_base');
    if (typeof base === 'string' && req.attributes.get('status_page') === page.slug) {
        return url(base + file);
    }

    return route('status.show', { slug: page.slug }) + file;
}

async function livePublic(req: Request, slug: string, serviceGroups = true): Promise<AnyStatusPage> {
    const page = await findStatusPage(slug, serviceGroups);
    abortIf(page === null || !(await page.live()) || !page.public, 404);
    await abortUnlessServedHere(req, page!);

    return page!;
}

async function find(req: Request, slug: string): Promise<AnyStatusPage | HttpResponse> {
    const page = await findStatusPage(slug);
    abortIf(page === null || !(await page.live()), 404);
    await abortUnlessServedHere(req, page!);

    if (!page!.public) {
        const user = req.user<{ id: number }>();
        if (user === null || user === undefined) {
            if (req.attributes.get('status_base') === '') {
                return privateView((await workspaceOfPage(page!)).name, String(config('app.url') ?? '').replace(/\/+$/, '') + '/status/' + page!.slug);
            }

            return redirect().guest(route('login'));
        }
        abortUnless(await (await workspaceOfPage(page!)).members().whereKey(user.id).exists(), 404);
    }

    return page!;
}

/** resources/views/status-private.blade.php */
function privateView(workspace: string, signIn: string): HttpResponse {
    const favicons =
        config('app.env') === 'local'
            ? '<link rel="icon" href="/favicon-local.png" sizes="64x64" type="image/png">\n    <link rel="icon" href="/favicon-local.svg" type="image/svg+xml">\n    <link rel="apple-touch-icon" href="/apple-touch-icon-local.png">'
            : '<link rel="icon" href="/favicon.ico?v=6" sizes="32x32">\n    <link rel="icon" href="/favicon.png?v=6" sizes="64x64" type="image/png">\n    <link rel="apple-touch-icon" href="/apple-touch-icon.png?v=6">';
    const html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <meta name="color-scheme" content="light dark">
    <title>This status page is private</title>
    ${favicons}
    <style>
        :root { --bg: #fff; --ink: #151515; --muted: #6b6b6b; }
        @media (prefers-color-scheme: dark) {
            :root { --bg: #0b0b0d; --ink: #eeeeec; --muted: #9a9a9a; }
        }
        body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px 16px; box-sizing: border-box; background: var(--bg); color: var(--ink); font: 14px/1.6 -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif; }
        main { width: 100%; max-width: 380px; }
        h1 { margin: 0 0 4px; font-size: 15px; font-weight: 600; }
        p { margin: 0; color: var(--muted); overflow-wrap: anywhere; }
        a.button { display: inline-flex; align-items: center; margin-top: 16px; height: 32px; padding: 0 12px; border: 1px solid #4a7fe8; border-radius: 6px; background: #1f5fe0; color: #fff; font-size: 13px; font-weight: 500; text-decoration: none; }
        a.button:hover { background: #2f6ff0; }
        a.button:focus-visible { outline: 2px solid #4a7fe8; outline-offset: 2px; }
    </style>
</head>
<body>
    <main>
        <h1>This status page is private</h1>
        <p>Only members of ${esc(workspace)} can see it. If you run it, you can make it public in ServerOS, under Status page.</p>
        <a class="button" href="${esc(signIn)}">Sign in to view</a>
    </main>
</body>
</html>
`;

    return new HttpResponse(html, 403, { 'content-type': 'text/html; charset=UTF-8' });
}

function version(report: Report): string {
    const components = JSON.stringify(StatusOgImage.components(report as unknown as Record<string, unknown>));
    const uptime = report.uptimePercent === null ? '' : String(report.uptimePercent);

    return md5([report.title, report.overall.label, uptime, components].join('|')).slice(0, 10);
}

function percentText(value: number): string {
    return phpRound(value, 2).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function meta(req: Request, page: AnyStatusPage, report: Report): Record<string, string> {
    const uptime = report.uptimePercent === null ? null : percentText(Number(report.uptimePercent)) + '% uptime over the last 90 days.';
    const notice = report.notice?.text ?? null;
    const colour = StatusOgImage.COLOURS[report.overall.status] ?? StatusOgImage.COLOURS.unknown;

    return {
        title: (page.page_title || report.title) + ' · ' + report.overall.label,
        description: [report.overall.label + '.', uptime, notice !== null ? Str.limit(notice, 140) : null]
            .filter((v): v is string => v !== null && v !== '')
            .join(' ')
            .trim(),
        image: statusLink(req, page, '/og.png') + '?v=' + version(report),
        image_alt: report.title + ': ' + report.overall.label,
        color: colour,
        discord: StatusDiscordEmbed.encode(StatusDiscordEmbed.payload(report, statusLink(req, page), colour)),
    };
}

export const show: Handler = async (req, params) => {
    const page = await find(req, String(params.slug));
    if (page instanceof HttpResponse) return page;

    const workspace = await workspaceOfPage(page);
    const report = await statusReport(page);

    const res = await inertia('status/Show', {
        status: report as never,
        meta: page.public ? meta(req, page, report) : null,
        statusBrand: { name: workspace.name, logoUrl: page.iconUrl() ?? workspace.logoUrl() },
        pageTitle: page.page_title,
        favicon: page.faviconUrl(),
        private: !page.public,
        jsonUrl: statusLink(req, page, '/status.json'),
        subscribeUrl: page.public ? statusLink(req, page, '/subscribe') : null,
        feedUrl: page.public ? statusLink(req, page, '/feed.atom') : null,
        poweredByUrl: extensions().poweredByUrl(workspace),
    }).toResponse(req);
    res.header('Cache-Control', page.public ? 'public, max-age=30' : 'private, no-store');

    return res;
};

export const embed: Handler = async (req, params) => {
    const page = await livePublic(req, String(params.slug));

    const view = req.query.view === 'bar' ? 'bar' : 'card';
    const theme = ['dark', 'auto'].includes(String(req.query.theme)) ? String(req.query.theme) : 'light';

    const res = await inertia('status/Embed', {
        status: (await statusReport(page)) as never,
        view,
        theme,
        pageUrl: statusLink(req, page),
        poweredByUrl: extensions().poweredByUrl(await workspaceOfPage(page)),
    }).toResponse(req);
    res.header('Cache-Control', 'public, max-age=30');
    res.header('Content-Security-Policy', 'frame-ancestors *');

    return res;
};

export const og: Handler = async (req, params) => {
    const page = await livePublic(req, String(params.slug));

    const report = await statusReport(page);
    const address = statusLink(req, page).replace(/^https?:\/\//, '');
    const png = await Cache.remember('status-og:' + page.slug + ':' + version(report), now().addMinutes(10), async () =>
        (await StatusOgImage.png(report as unknown as Record<string, unknown>, address)).toString('base64'),
    );

    return response(new Uint8Array(Buffer.from(String(png), 'base64')), 200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=300',
    });
};

export const json_: Handler = async (req, params) => {
    const page = await find(req, String(params.slug));
    if (page instanceof HttpResponse) return page;

    const report = await statusReport(page);

    return json({
        title: report.title,
        status: report.overall,
        notice: report.notice,
        uptime_percent: report.uptimePercent,
        updated_at: report.updatedAt,
        components: report.sections.flatMap((section) =>
            section.components.map((c) => ({
                name: c.label,
                group: section.name,
                status: c.status,
                uptime_percent: c.uptime?.percent ?? null,
                response_ms: c.responseMs ?? null,
            })),
        ),
        incidents: (report.incidents ?? []).map((i) => ({
            name: i.label,
            started_at: i.startedAt,
            resolved_at: i.resolvedAt,
            seconds: i.seconds,
        })),
        notices: report.notices.map((n) => {
            const notice = n as unknown as Record<string, unknown>;
            return {
                title: notice.title,
                impact: notice.impact,
                state: notice.state,
                machine: notice.machine,
                started_at: notice.startedAt,
                resolved_at: notice.resolvedAt,
                updates: notice.updates,
            };
        }),
        scheduled_maintenance: report.upcoming.map((m) => ({
            starts_at: m.startsAt,
            ends_at: m.endsAt,
            reason: m.reason,
            machine: m.machine,
        })),
    })
        .header('Cache-Control', page.public ? 'public, max-age=30' : 'private, no-store')
        .header('Access-Control-Allow-Origin', page.public ? '*' : '');
};

export { json_ as json };

export const badge: Handler = async (req, params) => {
    const page = await livePublic(req, String(params.slug), false);

    const overall = (await statusReport(page)).overall;
    let label: string;
    let color: string;
    switch (overall.status) {
        case StatusReport.OPERATIONAL:
            [label, color] = ['operational', '#2f9e44'];
            break;
        case StatusReport.DEGRADED:
            [label, color] = ['degraded', '#e8a317'];
            break;
        case StatusReport.DOWN:
            [label, color] = [overall.label === 'Major outage' ? 'major outage' : 'partial outage', '#e03131'];
            break;
        default:
            [label, color] = ['unknown', '#868e96'];
    }

    return response(badgeSvg('status', label, color), 200, {
        'Content-Type': 'image/svg+xml',
        'Cache-Control': 'public, max-age=60',
    });
};

/** PublicStatusController::badgeSvg(): a shields-style two-part badge. */
export function badgeSvg(left: string, right: string, color: string): string {
    const width = (text: string) => phpRound(Buffer.byteLength(text) * 6.6 + 12);
    const lw = width(left);
    const rw = width(right);
    const total = lw + rw;
    const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
    const l = xml(left);
    const r = xml(right);
    const lx = lw / 2;
    const rx = lw + rw / 2;

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="20" role="img" aria-label="${l}: ${r}">
  <title>${l}: ${r}</title>
  <clipPath id="r"><rect width="${total}" height="20" rx="4"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${lw}" height="20" fill="#3b3b40"/>
    <rect x="${lw}" width="${rw}" height="20" fill="${color}"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">
    <text x="${lx}" y="14">${l}</text>
    <text x="${rx}" y="14">${r}</text>
  </g>
</svg>`;
}
