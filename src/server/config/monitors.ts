/** config/monitors.php. */
import { boolval } from '@/server/laravel/php';
import { env, type Cfg } from './helpers';

const monitorsConfig = (): Cfg => ({
    allow_private: boolval(env('MONITORS_ALLOW_PRIVATE', false)),
    check_certificates: boolval(env('MONITORS_CHECK_CERTIFICATES', true)),
});

export default monitorsConfig;
