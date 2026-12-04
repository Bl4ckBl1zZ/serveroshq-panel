/**
 * App\Http\Middleware\SetLocale: user.locale, then the `locale` cookie, then
 * Accept-Language, then config('app.fallback_locale'). Sets scoped('locale')
 * (App::setLocale) for the translator and shared props.
 */
import { setScoped } from '@/server/context';
import { config } from '@/server/laravel/config';
import type { Request } from '../../Request';
import type { Middleware } from '../../types';

export const LOCALE_COOKIE = 'locale';

const ALIASES: Record<string, string> = {
    zh: 'zh-CN',
    'zh-cn': 'zh-CN',
    'zh-hans': 'zh-CN',
    'zh-hans-cn': 'zh-CN',
    'zh-sg': 'zh-CN',
    'zh-hans-sg': 'zh-CN',
};

/** Symfony Request::getLanguages(): Accept-Language tags by quality, `_` style regions normalised. */
export function acceptLanguages(header: string | null): string[] {
    if (!header) return [];
    const items = header
        .split(',')
        .map((part, index) => {
            const [tag, ...params] = part.trim().split(';');
            const q = params.map((p) => /^\s*q=([\d.]+)/.exec(p)).find(Boolean);
            return { tag: tag.trim(), q: q ? Number(q[1]) : 1, index };
        })
        .filter((i) => i.tag !== '' && i.q > 0)
        .sort((a, b) => b.q - a.q || a.index - b.index);
    return items.map(({ tag }) => {
        const parts = tag.split('-');
        if (parts.length === 1) return parts[0];
        // Symfony: lowercase language, uppercase 2-letter region, keeps i-/x- prefixes.
        if (parts[0] === 'i' || parts[0] === 'x') return parts.slice(1).join('_');
        return [parts[0].toLowerCase(), ...parts.slice(1).map((p, i) => (i === parts.length - 2 && p.length === 2 ? p.toUpperCase() : p))].join('_');
    });
}

function fromBrowser(req: Request, supported: string[]): string | null {
    const lookup: Record<string, string> = {};
    for (const code of supported) lookup[code.replace(/_/g, '-').toLowerCase()] = code;
    for (const lang of acceptLanguages(req.header('accept-language'))) {
        const tag = lang.replace(/_/g, '-').toLowerCase();
        if (tag === '') continue;
        if (lookup[tag]) return lookup[tag];
        if (ALIASES[tag] && supported.includes(ALIASES[tag])) return ALIASES[tag];
        const primary = tag.includes('-') ? tag.split('-')[0] : null;
        if (primary && lookup[primary]) return lookup[primary];
    }
    return null;
}

/** SetLocale::for($request). */
export function localeFor(req: Request): string {
    const supported = Object.keys(config<Record<string, string>>('app.locales', {}) ?? {}).map(String);
    let user: Record<string, unknown> | null = null;
    try {
        user = req.user<Record<string, unknown>>();
    } catch {
        user = null;
    }
    const userLocale = user ? ((user as { getAttribute?: (k: string) => unknown }).getAttribute?.('locale') ?? user.locale) : null;
    const chosen = userLocale ?? req.cookie(LOCALE_COOKIE);
    if (typeof chosen === 'string' && supported.includes(chosen)) return chosen;
    return fromBrowser(req, supported) ?? String(config('app.fallback_locale', 'en') ?? 'en');
}

export const setLocale: Middleware = (req, next) => {
    const locale = localeFor(req);
    setScoped('locale', locale);
    setScoped('carbon.locale', locale.replace('-', '_'));
    return next(req);
};
