/** vendor/laravel/framework/config/concurrency.php (the app has no file). */
import { env, type Cfg } from './helpers';

const concurrencyConfig = (): Cfg => ({
    default: env('CONCURRENCY_DRIVER', 'process'),
});

export default concurrencyConfig;
