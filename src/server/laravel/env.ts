/**
 * Laravel's env(): reads process.env with the same value parsing as
 * Illuminate\Support\Env (true/false/null/empty, surrounding quotes).
 *
 * `.env` files are loaded once by `loadEnvFiles()` (Next.js loads `next/.env`
 * itself; the worker and tests call it). During the port the Laravel `.env`
 * at the repo root is read as a fallback so both apps share one config.
 */
import fs from 'node:fs';
import path from 'node:path';

export function env(key: string): string | boolean | null | undefined;
export function env<T>(key: string, fallback: T): string | boolean | null | T;
export function env(key: string, fallback?: unknown): unknown {
    const raw = process.env[key];
    if (raw === undefined) {
        return typeof fallback === 'function' ? (fallback as () => unknown)() : fallback;
    }
    switch (raw.toLowerCase()) {
        case 'true':
        case '(true)':
            return true;
        case 'false':
        case '(false)':
            return false;
        case 'empty':
        case '(empty)':
            return '';
        case 'null':
        case '(null)':
            return null;
    }
    const quoted = /^(['"])(.*)\1$/s.exec(raw);
    return quoted ? quoted[2] : raw;
}

/** env() narrowed to a string (or the fallback). */
export function envString(key: string, fallback = ''): string {
    const v = env(key, fallback);
    if (v === null || v === undefined) return fallback;
    return String(v);
}

/** env() narrowed to a nullable string. */
export function envNullableString(key: string, fallback: string | null = null): string | null {
    const v = env(key, fallback);
    if (v === null || v === undefined || v === false) return fallback;
    return String(v);
}

export function envInt(key: string, fallback: number): number {
    const v = env(key, fallback);
    const n = typeof v === 'number' ? v : Number.parseInt(String(v), 10);
    return Number.isNaN(n) ? fallback : n;
}

export function envBool(key: string, fallback: boolean): boolean {
    const v = env(key, fallback);
    if (typeof v === 'boolean') return v;
    if (v === null || v === undefined) return fallback;
    return ['1', 'yes', 'on'].includes(String(v).toLowerCase());
}

/** Parses a dotenv file the way phpdotenv does for the subset Laravel uses (quotes, comments, ${VAR}). */
export function parseDotenv(source: string, lookup: (k: string) => string | undefined = (k) => process.env[k]): Record<string, string> {
    const out: Record<string, string> = {};
    const resolve = (v: string) => v.replace(/\$\{([A-Z0-9_]+)\}/gi, (_, name: string) => out[name] ?? lookup(name) ?? '');
    for (const line of source.split(/\r?\n/)) {
        const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)?$/.exec(line);
        if (!m) continue;
        let value = (m[2] ?? '').trim();
        if (value.startsWith('"')) {
            const end = value.indexOf('"', 1);
            value = resolve(value.slice(1, end === -1 ? undefined : end)).replace(/\\n/g, '\n');
        } else if (value.startsWith("'")) {
            const end = value.indexOf("'", 1);
            value = value.slice(1, end === -1 ? undefined : end);
        } else {
            value = resolve(value.replace(/\s+#.*$/, ''));
        }
        out[m[1]] = value;
    }
    return out;
}

let loaded = false;

/** Loads the app root's `.env` without overriding variables already set. */
export function loadEnvFiles(cwd = process.env.APP_BASE_PATH || process.cwd()): void {
    if (loaded) return;
    loaded = true;
    const candidates = [path.join(cwd, '.env')];
    for (const file of candidates) {
        if (!fs.existsSync(file)) continue;
        const parsed = parseDotenv(fs.readFileSync(file, 'utf8'));
        for (const [k, v] of Object.entries(parsed)) {
            if (process.env[k] === undefined) process.env[k] = v;
        }
        return;
    }
}
