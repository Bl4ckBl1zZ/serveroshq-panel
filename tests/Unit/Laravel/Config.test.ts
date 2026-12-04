/**
 * The ported config files (src/server/config/*.ts) against config()->all() from
 * the PHP oracle (port/scripts/fixtures/config_dump.php), run with a pinned env:
 * the framework defaults, a non-default env that exercises the PHP casts, and the
 * framework/package merges Laravel does at boot.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { configFiles } from '@/server/config';
import { config, hasConfig, resetConfig, setConfig } from '@/server/laravel/config';

interface Fixture {
    env: Record<string, string>;
    config: Record<string, unknown>;
}

const fixtureDir = path.resolve(__dirname, '../../fixtures/laravel');
const load = (name: string): Fixture => JSON.parse(fs.readFileSync(path.join(fixtureDir, name), 'utf8'));
const fixtures: Record<string, Fixture> = {
    default: load('config.default.json'),
    custom: load('config.custom.json'),
};

/** Every env var a config file can read: the manifest's list plus the names in the ported sources. */
function envNames(): string[] {
    const names = new Set<string>();
    const manifest = path.resolve(__dirname, '../../../port/manifest/config_env.json');
    for (const entry of JSON.parse(fs.readFileSync(manifest, 'utf8')) as { env: string }[]) names.add(entry.env);
    const dir = path.resolve(__dirname, '../../../src/server/config');
    for (const file of fs.readdirSync(dir)) {
        for (const m of fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/env\('([A-Z0-9_]+)'/g)) names.add(m[1]);
    }
    for (const fx of Object.values(fixtures)) Object.keys(fx.env).forEach((k) => names.add(k));
    names.add('APP_BASE_PATH');
    return [...names];
}

/** The real app root (the oracle's /app was the Laravel root), so realpath() and glob() see the same tree. */
const root = fs.realpathSync(path.resolve(__dirname, '../../..'));

/** Map the container's /app paths (values and keys) onto the local root. */
function rebase(value: unknown): unknown {
    const fix = (s: string) => (s === '/app' ? root : s.startsWith('/app/') ? root + s.slice(4) : s);
    if (typeof value === 'string') return fix(value);
    if (Array.isArray(value)) return value.map(rebase);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [fix(k), rebase(v)]));
    }
    return value;
}

let saved: Record<string, string | undefined> = {};

function useEnv(env: Record<string, string>): void {
    for (const name of envNames()) {
        if (!(name in saved)) saved[name] = process.env[name];
        delete process.env[name];
    }
    Object.assign(process.env, env, { APP_BASE_PATH: root });
    resetConfig();
}

beforeEach(() => {
    saved = {};
});

afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
    resetConfig();
});

describe('config files match the oracle', () => {
    for (const [name, fixture] of Object.entries(fixtures)) {
        describe(`${name} env`, () => {
            it('ports every file the dump has, and nothing else', () => {
                expect(Object.keys(configFiles).sort()).toEqual(Object.keys(fixture.config).sort());
            });

            for (const file of Object.keys(fixture.config)) {
                it(`config('${file}')`, () => {
                    useEnv(fixture.env);
                    expect(config(file)).toEqual(rebase(fixture.config[file]));
                });
            }
        });
    }
});

describe('config()', () => {
    it('reads dot paths with a fallback', () => {
        useEnv(fixtures.default.env);
        expect(config('app.key')).toBe(fixtures.default.env.APP_KEY);
        expect(config('services.groq.key')).toBeNull();
        expect(config('services.nope.key', 'fallback')).toBe('fallback');
        expect(config('app.locales.zh-CN')).toBe('简体中文');
    });

    it('sets values until reset', () => {
        useEnv(fixtures.default.env);
        setConfig({ 'serveros.edition': 'cloud', 'brand.new.key': 1 });
        expect(config('serveros.edition')).toBe('cloud');
        expect(hasConfig('brand.new.key')).toBe(true);
        expect(hasConfig('brand.missing')).toBe(false);
        resetConfig();
        expect(config('serveros.edition')).toBe('self-hosted');
        expect(hasConfig('brand.new.key')).toBe(false);
    });

    it('lets a file read an earlier one while loading', () => {
        useEnv({ ...fixtures.default.env, APP_URL: 'https://other.test' });
        expect(config('fortify.passkeys.allowed_origins')).toEqual(['https://other.test']);
        expect(config('passkeys.relying_party_id')).toBe('other.test');
        expect(config('passkeys.user_handle_secret')).toBe(fixtures.default.env.APP_KEY);
    });

    it('rebuilds from env after resetConfig()', () => {
        useEnv(fixtures.default.env);
        expect(config('cache.prefix')).toBe('serveros-cache-');
        process.env.APP_NAME = 'Acme Panel';
        resetConfig();
        expect(config('cache.prefix')).toBe('acme-panel-cache-');
        expect(config('session.cookie')).toBe('acme-panel-session');
    });
});
