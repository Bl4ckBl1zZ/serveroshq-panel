/** config/filesystems.php (disks merged over the framework's). */
import { publicPath, storagePath } from '@/server/laravel/paths';
import { rtrim, strval } from '@/server/laravel/php';
import { env, type Cfg } from './helpers';

const filesystemsConfig = (): Cfg => ({
    default: env('FILESYSTEM_DISK', 'local'),
    disks: {
        local: {
            driver: 'local',
            root: storagePath('app/private'),
            serve: true,
            throw: false,
            report: false,
        },
        public: {
            driver: 'local',
            root: storagePath('app/public'),
            url: rtrim(strval(env('APP_URL', 'http://localhost')), '/') + '/storage',
            visibility: 'public',
            throw: false,
            report: false,
        },
        s3: {
            driver: 's3',
            key: env('AWS_ACCESS_KEY_ID'),
            secret: env('AWS_SECRET_ACCESS_KEY'),
            region: env('AWS_DEFAULT_REGION'),
            bucket: env('AWS_BUCKET'),
            url: env('AWS_URL'),
            endpoint: env('AWS_ENDPOINT'),
            use_path_style_endpoint: env('AWS_USE_PATH_STYLE_ENDPOINT', false),
            throw: false,
            report: false,
        },
    },
    links: {
        [publicPath('storage')]: storagePath('app/public'),
    },
});

export default filesystemsConfig;
