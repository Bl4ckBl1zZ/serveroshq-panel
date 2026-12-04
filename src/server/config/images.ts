/** vendor/laravel/framework/config/images.php (the app has no file). */
import { env, type Cfg } from './helpers';

const imagesConfig = (): Cfg => ({
    default: env('IMAGE_DRIVER', 'gd'),
});

export default imagesConfig;
