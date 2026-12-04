/**
 * Laravel's config(): dot-path reads over the ported `config/*.php` files
 * (`src/server/config/<file>.ts`, each a function of env evaluated once).
 *
 *   config('app.key')                    // read
 *   config('services.groq.key', null)    // with default
 *   setConfig({ 'serveros.edition': 'cloud' })   // config([...]) in tests
 */
import { configFiles } from '@/server/config';
import { scoped, setScoped } from '@/server/context';
import { currentExtensions } from '@/server/support/Extensions/bridge';

type Repo = Record<string, unknown>;

const globalKey = Symbol.for('serveros.config');
const g = globalThis as unknown as Record<symbol, { repo: Repo | null }>;
const state = (g[globalKey] ??= { repo: null });

/**
 * AppServiceProvider::register(): neutral config the panel fills from another key when the
 * environment left it empty. Laravel registers the packages' providers first, so a package's
 * fillConfig still counts these as empty (`defaulted`).
 */
const PANEL_FALLBACKS: Record<string, string> = { 'mail.support.address': 'mail.from.address' };
const defaulted = new Set<string>();

/**
 * Builds every file once. The repo is installed before the files run so a file can
 * read an earlier one, like config/fortify.php's config('app.url'); `app` goes first,
 * as Laravel loads it first.
 */
function load(): Repo {
    if (state.repo) return state.repo;
    const repo: Repo = {};
    state.repo = repo;
    try {
        const names = Object.keys(configFiles).sort((a, b) => (a === 'app' ? -1 : b === 'app' ? 1 : 0));
        for (const name of names) repo[name] = configFiles[name]();
        // A package's mergeConfig / fillConfig (Extensions), as its service provider's register() did.
        defaulted.clear();
        currentExtensions()?.applyConfig();
        for (const [key, from] of Object.entries(PANEL_FALLBACKS)) {
            if (!isEmpty(getPath(repo, key))) continue;
            setPath(repo, key, getPath(repo, from));
            defaulted.add(key);
        }
    } catch (e) {
        state.repo = null;
        throw e;
    }
    return repo;
}

function getPath(root: unknown, key: string): unknown {
    let cur: unknown = root;
    for (const part of key.split('.')) {
        if (cur === null || typeof cur !== 'object' || !(part in (cur as Record<string, unknown>))) return undefined;
        cur = (cur as Record<string, unknown>)[part];
    }
    return cur;
}

function setPath(root: Repo, key: string, value: unknown): void {
    const parts = key.split('.');
    let cur: Record<string, unknown> = root;
    for (const part of parts.slice(0, -1)) {
        if (cur[part] === null || typeof cur[part] !== 'object') cur[part] = {};
        cur = cur[part] as Record<string, unknown>;
    }
    cur[parts[parts.length - 1]] = value;
}

/** Read a config value by dot path. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function config<T = any>(key: string, fallback?: T): T {
    const overrides = scoped<Map<string, unknown>>(REQUEST_CONFIG);
    const value = overrides ? readOverridden(overrides, key) : getPath(load(), key);
    return (value === undefined ? fallback : value) as T;
}

const REQUEST_CONFIG = 'config.request';

/** A read through the current scope's overrides (exact key, a key under one, or a parent of one). */
function readOverridden(overrides: Map<string, unknown>, key: string): unknown {
    for (const [k, v] of overrides) {
        if (k === key) return v;
        if (key.startsWith(k + '.')) return getPath(v, key.slice(k.length + 1));
    }
    const base = getPath(load(), key);
    const under = [...overrides].filter(([k]) => k.startsWith(key + '.'));
    if (under.length === 0 || base === null || typeof base !== 'object') return base;
    const copy = structuredClone(base) as Repo;
    for (const [k, v] of under) setPath(copy, k.slice(key.length + 1), v);
    return copy;
}

/**
 * config([...]) made while handling a request: in Laravel the config repository lives
 * one request, here it is shared by the process, so these values last only for the
 * current scope (the request), e.g. ResolveCustomDomain's `session.domain` => null.
 */
export function setRequestConfig(values: Record<string, unknown>): void {
    const current = scoped<Map<string, unknown>>(REQUEST_CONFIG);
    const next = new Map(current ?? []);
    for (const [k, v] of Object.entries(values)) next.set(k, v);
    setScoped(REQUEST_CONFIG, next);
}

/** Set values at runtime (Laravel `config([...])`). Lasts until resetConfig(). */
export function setConfig(values: Record<string, unknown>): void {
    const repo = load();
    for (const [k, v] of Object.entries(values)) {
        setPath(repo, k, v);
        defaulted.delete(k);
    }
}

export function hasConfig(key: string): boolean {
    return getPath(load(), key) !== undefined;
}

/** Whether the config was built (and not reset since). */
export function isConfigLoaded(): boolean {
    return state.repo !== null;
}

/** mergeConfigFrom: `values` under the config at `key`, one level deep; what is there already wins. */
export function mergeConfigDefaults(key: string, values: Record<string, unknown>): void {
    const repo = load();
    const current = getPath(repo, key);
    const own = current !== null && typeof current === 'object' && !Array.isArray(current) ? (current as Repo) : {};
    setPath(repo, key, { ...values, ...own });
}

function isEmpty(value: unknown): boolean {
    return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

/** Set each dot key whose value is empty (unset, null or blank, or only the panel's fallback), leave the rest. */
export function fillEmptyConfig(values: Record<string, unknown>): void {
    const repo = load();
    for (const [k, v] of Object.entries(values)) {
        if (!isEmpty(getPath(repo, k)) && !defaulted.has(k)) continue;
        setPath(repo, k, v);
        defaulted.delete(k);
    }
}

/** Rebuild from env on next read (tests call this between cases). */
export function resetConfig(): void {
    state.repo = null;
}
