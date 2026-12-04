/**
 * App\Http\Controllers\DaemonInstallScriptController: GET /install.sh, the daemon installer
 * with this panel's addresses and release key filled in (port/FACTS.md §3). An address or
 * key that could break out of the script is left out (the installer then asks for it).
 */
import { readFileSync } from 'node:fs';
import { config } from '@/server/laravel/config';
import { resourcePath } from '@/server/laravel/paths';
import { response } from '../responses';
import type { Handler } from '../types';

function key(value: unknown): string {
    return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value.trim()) ? value.trim().toLowerCase() : '';
}

function safe(url: unknown): string {
    // PCRE's `$` also matches before a final newline; rtrim($url, '/') keeps it.
    return typeof url === 'string' && /^https?:\/\/[A-Za-z0-9.\-:[\]/_~%]+\n?$/.test(url) ? url.replace(/\/+$/, '') : '';
}

/** strtr() with an array: longest keys first, each place replaced once. */
function strtr(text: string, pairs: Record<string, string>): string {
    const keys = Object.keys(pairs).filter((k) => k !== '').sort((a, b) => b.length - a.length);
    if (keys.length === 0) return text;
    const pattern = new RegExp(keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
    return text.replace(pattern, (match) => pairs[match]);
}

export const __invoke: Handler = async () => {
    const own = config<unknown>('daemon.install_script');
    const path = typeof own === 'string' && own !== '' ? own : resourcePath('daemon/install.sh');
    let script = '';
    try {
        script = readFileSync(path, 'latin1');
    } catch {
        script = '';
    }

    const body = strtr(script, {
        __SERVEROS_INSTALL_URL__: safe(config('daemon.install_url')),
        __SERVEROS_PANEL_URL__: safe(config('daemon.panel_url')),
        __SERVEROS_RELEASES_URL__: safe(config('daemon.releases_url')),
        __SERVEROS_RELEASE_PUBKEY__: key(config('daemon.release_pubkey')),
    });

    return response(Buffer.from(body, 'latin1'), 200, {
        'Content-Type': 'text/plain; charset=UTF-8',
        'Cache-Control': 'public, max-age=300',
        'X-Content-Type-Options': 'nosniff',
    });
};
