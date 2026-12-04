/**
 * config/inertia.php merged (top level) over inertia-laravel's config: the
 * package adds expose_shared_prop_keys, store_previous_url, history, devtools,
 * preserve_big_integers. `pages.paths` globs vendor/serveroshq/* like PHP's glob().
 */
import fs from 'node:fs';
import path from 'node:path';
import { basePath, resourcePath, storagePath } from '@/server/laravel/paths';
import { boolval, floatval, intval } from '@/server/laravel/php';
import { env, type Cfg } from './helpers';

/** glob(base_path('vendor/serveroshq/<star>/<sub>'), GLOB_ONLYDIR), sorted like glob(). */
function vendorDirs(sub: string): string[] {
    const root = basePath('vendor/serveroshq');
    let names: string[];
    try {
        names = fs.readdirSync(root).sort();
    } catch {
        return [];
    }
    return names
        .map((name) => path.join(root, name, sub))
        .filter((dir) => {
            try {
                return fs.statSync(dir).isDirectory();
            } catch {
                return false;
            }
        });
}

const inertiaConfig = (): Cfg => ({
    ssr: {
        enabled: boolval(env('INERTIA_SSR_ENABLED', true)),
        url: env('INERTIA_SSR_URL', 'http://127.0.0.1:13714'),
        bundle: basePath('bootstrap/ssr/ssr.js'),
        ensure_bundle_exists: true,
        timeout: floatval(env('INERTIA_SSR_TIMEOUT', 1.5)),
    },
    pages: {
        paths: [resourcePath('js/pages'), ...vendorDirs('resources/js/pages'), ...vendorDirs('resources/js/marketing/pages')],
        extensions: ['js', 'jsx', 'svelte', 'ts', 'tsx', 'vue'],
    },
    testing: {
        ensure_pages_exist: true,
    },
    expose_shared_prop_keys: true,
    store_previous_url: false,
    history: {
        encrypt: boolval(env('INERTIA_ENCRYPT_HISTORY', false)),
    },
    devtools: {
        enabled: env('INERTIA_DEVTOOLS_ENABLED'),
        except: ['telescope*', 'horizon*', '_inertia/devtools*'],
        storage: {
            path: storagePath('inertia-devtools'),
            ttl: intval(env('INERTIA_DEVTOOLS_TTL_HOURS', 24)),
            prune_interval: intval(env('INERTIA_DEVTOOLS_PRUNE_INTERVAL_SECONDS', 300)),
            limit: intval(env('INERTIA_DEVTOOLS_LIMIT', 100)),
        },
        middleware: ['web'],
        gate: env('INERTIA_DEVTOOLS_GATE'),
        redact: {
            keys: ['password', 'password_confirmation', 'current_password', 'token', '_token', 'access_token', 'refresh_token', 'secret', 'client_secret', 'api_key'],
            headers: ['cookie', 'set-cookie', 'authorization', 'proxy-authorization', 'x-xsrf-token', 'x-csrf-token'],
        },
    },
    preserve_big_integers: boolval(env('INERTIA_PRESERVE_BIG_INTEGERS', false)),
});

export default inertiaConfig;
