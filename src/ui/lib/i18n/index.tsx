'use client';

/**
 * laravel-vue-i18n for React (resources/js/lib/i18n.ts): the same `lang/*.json`
 * files, the same lookup, `:placeholder` replacement and pluralisation.
 *
 *   import { trans, transChoice } from '@/ui/lib/i18n';
 *   trans('Hello :name', { name })        // Vue: trans(...) / $t(...)
 *   transChoice(':count machine|:count machines', n)
 *
 * English is the key itself, so `en` loads nothing. Other locales load their
 * JSON once (a separate chunk per locale), before the first render, through
 * <I18nProvider> (PageRenderer mounts it with the page's `locale` prop).
 * `trans()` reads the active locale, so it works in components, handlers and
 * plain modules alike.
 */
import { createContext, use, type ReactNode } from 'react';
import { getPluralIndex } from './pluralIndex';
import { packageLines, packageTranslationsVersion } from '@/ui/packageRegistry';

export type Replacements = Record<string, string | number | null | undefined>;
type Lines = Record<string, string>;

const loaders: Record<string, () => Promise<{ default: Lines }>> = {
    de: () => import('../../../../lang/de.json'),
    es: () => import('../../../../lang/es.json'),
    hi: () => import('../../../../lang/hi.json'),
    ko: () => import('../../../../lang/ko.json'),
    'zh-CN': () => import('../../../../lang/zh-CN.json'),
};

const loaded = new Map<string, Promise<Lines>>();

type Active = { locale: string; lines: Lines };

let active: Active = { locale: 'en', lines: {} };

/**
 * On the server, renders in different languages run at once: a render that suspends resumes
 * after another one set its language. There the active language lives in an AsyncLocalStorage
 * (one per process, from `node:async_hooks` without a static import, as this module also runs
 * in the browser), entered by I18nProvider / LanguageScope; the async work a render starts
 * after that (its resumptions) keeps it. The browser has one render and the module variable.
 */
interface Store {
    getStore(): Active | undefined;
    enterWith(value: Active): void;
}

const STORE_KEY = Symbol.for('serveros.i18n.active');

function serverStore(): Store | null {
    if (typeof window !== 'undefined') return null;
    const g = globalThis as unknown as Record<symbol, Store | null | undefined>;
    if (g[STORE_KEY] === undefined) {
        type AsyncHooks = { AsyncLocalStorage: new () => Store };
        const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
        const hooks = proc?.getBuiltinModule?.('node:async_hooks') as AsyncHooks | undefined;
        const Ctor = hooks?.AsyncLocalStorage ?? (globalThis as { AsyncLocalStorage?: AsyncHooks['AsyncLocalStorage'] }).AsyncLocalStorage;
        g[STORE_KEY] = Ctor ? new Ctor() : null;
    }
    return g[STORE_KEY] ?? null;
}

function current(): Active {
    return serverStore()?.getStore() ?? active;
}

/** The file a locale reads (resources/js/lib/i18n.ts pageLocale()). */
export function resolveLocale(raw: string | null | undefined): string {
    const value = (raw || 'en').replace('_', '-');
    if (loaders[value]) return value;
    const base = value.split('-')[0] || 'en';
    if (base === 'en' || loaders[base]) return base;
    return value;
}

/**
 * Load a locale's lines (cached; English has none): the panel's file with the packages' lines
 * under it (registerPackage's `translations`), so the panel's line wins.
 */
export function loadLanguage(locale: string): Promise<Lines> {
    const key = resolveLocale(locale);
    const cacheKey = `${key}#${packageTranslationsVersion()}`;
    let p = loaded.get(cacheKey);
    if (!p) {
        const loader = loaders[key];
        p = loader
            ? Promise.all([loader().then((m) => m.default ?? {}, () => ({})), packageLines(key)]).then(([own, packaged]) => (Object.keys(packaged).length ? { ...packaged, ...own } : own))
            : Promise.resolve({});
        loaded.set(cacheKey, p);
    }
    return p;
}

/** Make `locale` the active language (I18nProvider does this before rendering). */
export function setActiveLanguage(locale: string, lines: Lines): void {
    active = { locale: resolveLocale(locale), lines };
    serverStore()?.enterWith(active);
}

export function getActiveLanguage(): string {
    return current().locale;
}

/** laravel-vue-i18n's loadLanguageAsync. */
export async function loadLanguageAsync(locale: string): Promise<void> {
    setActiveLanguage(locale, await loadLanguage(locale));
}

function capitalize(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1);
}

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** I18n::makeReplacements (longest key first; :key, :KEY, :Key). */
export function makeReplacements(message: string, replacements: Replacements = {}): string {
    let out = message ?? '';
    Object.entries(replacements)
        .sort((a, b) => (a[0].length >= b[0].length ? -1 : 1))
        .forEach(([key, raw]) => {
            const value = String(raw ?? '');
            out = out
                .replace(new RegExp(`:${escapeRegExp(key)}`, 'g'), value)
                .replace(new RegExp(`:${escapeRegExp(key.toUpperCase())}`, 'g'), value.toUpperCase())
                .replace(new RegExp(`:${escapeRegExp(capitalize(key))}`, 'g'), capitalize(value));
        });
    return out;
}

function find(lines: Lines, key: string): string {
    const value = lines[key] ?? lines[key.replace(/\//g, '.')];
    return value === undefined || value === null ? key : value;
}

/** laravel-vue-i18n's pluralization `choose()`. */
export function choose(message: string, number: number, lang: string): string {
    let segments = message.split('|');
    for (const part of segments) {
        const matches = part.match(/^[{[]([^[\]{}]*)[}\]]([\s\S]*)/) || [];
        if (matches.length !== 3) continue;
        const condition = matches[1];
        const value = matches[2];
        if (condition.includes(',')) {
            const [from, to] = condition.split(',');
            if (to === '*' && number >= parseFloat(from)) return value.trim();
            else if (from === '*' && number <= parseFloat(to)) return value.trim();
            else if (number >= parseFloat(from) && number <= parseFloat(to)) return value.trim();
        }
        if (parseFloat(condition) === number) return value.trim();
    }
    segments = segments.map((part) => part.replace(/^[{[]([^[\]{}]*)[}\]]/, ''));
    const index = getPluralIndex(lang, number);
    if (segments.length === 1 || !segments[index]) return segments[0];
    return segments[index];
}

function transWith(lines: Lines, key: string, replacements: Replacements = {}): string {
    return makeReplacements(find(lines, key), replacements);
}

function transChoiceWith(lines: Lines, locale: string, key: string, number: number, replacements: Replacements = {}): string {
    const message = transWith(lines, key, replacements);
    return makeReplacements(choose(message, number, locale), { ...replacements, count: String(number) });
}

/** trans() / $t() */
export function trans(key: string, replacements: Replacements = {}): string {
    return transWith(current().lines, key, replacements);
}

/** wTrans(): reactive in Vue; a plain string here (components re-render on their own). */
export const wTrans = trans;

/** transChoice() / $tChoice() / trans_choice() */
export function transChoice(key: string, number: number, replacements: Replacements = {}): string {
    const { lines, locale } = current();
    return transChoiceWith(lines, locale, key, number, replacements);
}

export const trans_choice = transChoice;
export const wTransChoice = transChoice;

interface I18nValue {
    locale: string;
    trans: (key: string, replacements?: Replacements) => string;
    transChoice: (key: string, number: number, replacements?: Replacements) => string;
}

const I18nContext = createContext<I18nValue>({ locale: 'en', trans, transChoice });

/** The page's language, bound to this render (safe when several locales render at once on the server). */
export function useTrans(): I18nValue {
    return use(I18nContext);
}

/**
 * Loads `locale` (suspends the first time) and makes it the active language
 * for `trans()` before its children render.
 */
export function I18nProvider({ locale, children }: { locale: string; children: ReactNode }) {
    const resolved = resolveLocale(locale);
    const lines = resolved === 'en' ? {} : use(loadLanguage(resolved));
    setActiveLanguage(resolved, lines);
    const value: I18nValue = {
        locale: resolved,
        trans: (key, replacements) => transWith(lines, key, replacements),
        transChoice: (key, number, replacements) => transChoiceWith(lines, resolved, key, number, replacements),
    };
    return <I18nContext value={value}>{children}</I18nContext>;
}

/** Re-asserts the active language inside a Suspense boundary (lazy pages resume after other renders). */
export function LanguageScope({ children }: { children: ReactNode }) {
    const { locale } = useTrans();
    const lines = locale === 'en' ? {} : use(loadLanguage(locale));
    setActiveLanguage(locale, lines);
    return children;
}
