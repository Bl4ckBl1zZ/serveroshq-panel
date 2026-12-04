/** vendor/laravel/framework/config/cors.php (the app has no file). */
import type { Cfg } from './helpers';

const corsConfig = (): Cfg => ({
    paths: ['api/*', 'sanctum/csrf-cookie'],
    allowed_methods: ['*'],
    allowed_origins: ['*'],
    allowed_origins_patterns: [],
    allowed_headers: ['*'],
    exposed_headers: [],
    max_age: 0,
    supports_credentials: false,
});

export default corsConfig;
