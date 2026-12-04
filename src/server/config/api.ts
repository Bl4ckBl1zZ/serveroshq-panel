/** config/api.php: the public API's requests per minute by plan. */
import { intval } from '@/server/laravel/php';
import { env, type Cfg } from './helpers';

const apiConfig = (): Cfg => ({
    rate_limits: {
        starter: intval(env('API_RATE_STARTER', 60)),
        pro: intval(env('API_RATE_PRO', 300)),
        business: intval(env('API_RATE_BUSINESS', 1000)),
    },
});

export default apiConfig;
