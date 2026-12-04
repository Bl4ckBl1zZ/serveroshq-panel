/** App\Support\Workspaces\Dashboard: where workspaces open. */
import { config } from '@/server/laravel/config';
import { Edition } from '@/server/support/Edition';

export const WORKSPACE_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export const Dashboard = {
    host(): string {
        const configured = config<unknown>('serveros.dashboard_domain');
        if (typeof configured === 'string' && configured.trim() !== '') return configured.trim().toLowerCase();
        const domain = String(config('app.domain') ?? '').toLowerCase();
        return Edition.selfHosted() ? domain : `cloud.${domain}`;
    },

    root(): string {
        const app = new URL(String(config('app.url') ?? 'http://localhost'));
        const scheme = app.protocol.replace(':', '') || 'https';
        const samePort = app.port !== '' && app.hostname.toLowerCase() === Dashboard.host();
        return `${scheme}://${Dashboard.host()}${samePort ? ':' + app.port : ''}`;
    },

    url(slug: string, path = ''): string {
        const p = '/' + path.replace(/^\/+/, '');
        return `${Dashboard.root()}/${slug}${p === '/' ? '' : p}`;
    },

    on(host: string): boolean {
        return host.toLowerCase() === Dashboard.host();
    },

    legacyHost(slug: string): string {
        return `${slug}.${String(config('app.domain')).toLowerCase()}`;
    },

    slugFromLegacyHost(host: string): string | null {
        const suffix = '.' + String(config('app.domain')).toLowerCase();
        const h = host.toLowerCase();
        if (h === Dashboard.host() || !h.endsWith(suffix)) return null;
        const slug = h.slice(0, -suffix.length);
        return WORKSPACE_SLUG_PATTERN.test(slug) ? slug : null;
    },
};
