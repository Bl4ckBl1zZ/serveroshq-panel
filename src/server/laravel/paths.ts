/**
 * Laravel's path helpers: base_path(), storage_path(), database_path(),
 * resource_path(), lang_path(), public_path(), config_path().
 *
 * The base path is the app root: the directory the panel runs from (the repo root,
 * which holds storage/, database/, lang/ and resources/ as Laravel's did).
 * APP_BASE_PATH overrides it (Laravel's own APP_BASE_PATH works the same way), and
 * LARAVEL_STORAGE_PATH moves storage/ alone, as it does for Laravel.
 *
 *   storagePath('app/private')   // <base>/storage/app/private
 *   basePath('VERSION')
 */
import path from 'node:path';

function join(root: string, sub: string): string {
    return sub === '' ? root : root + path.sep + sub.replace(/^[\\/]+/, '');
}

/** The app root: APP_BASE_PATH, else the working directory. */
export function basePath(sub = ''): string {
    const fromEnv = process.env.APP_BASE_PATH;
    if (fromEnv) return join(fromEnv.replace(/[\\/]+$/, '') || '/', sub);
    return join(process.cwd(), sub);
}

/** <base>/storage, or LARAVEL_STORAGE_PATH when set (Laravel's Application::storagePath reads it too). */
export function storagePath(sub = ''): string {
    const fromEnv = process.env.LARAVEL_STORAGE_PATH;
    return join(fromEnv ? fromEnv.replace(/[\\/]+$/, '') || '/' : basePath('storage'), sub);
}

export function databasePath(sub = ''): string {
    return join(basePath('database'), sub);
}

export function resourcePath(sub = ''): string {
    return join(basePath('resources'), sub);
}

export function langPath(sub = ''): string {
    return join(basePath('lang'), sub);
}

export function publicPath(sub = ''): string {
    return join(basePath('public'), sub);
}

export function configPath(sub = ''): string {
    return join(basePath('config'), sub);
}

export function appPath(sub = ''): string {
    return join(basePath('app'), sub);
}
