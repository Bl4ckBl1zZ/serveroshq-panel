/** vendor/laravel/framework/config/view.php (the app has no file). */
import fs from 'node:fs';
import { resourcePath, storagePath } from '@/server/laravel/paths';
import { env, type Cfg } from './helpers';

/** PHP realpath(): the resolved path, or false when it doesn't exist. */
function realpath(p: string): string | false {
    try {
        return fs.realpathSync(p);
    } catch {
        return false;
    }
}

const viewConfig = (): Cfg => ({
    paths: [resourcePath('views')],
    compiled: env('VIEW_COMPILED_PATH', realpath(storagePath('framework/views'))),
});

export default viewConfig;
