/** vendor/laravel/framework/config/broadcasting.php (the app has no file; nothing broadcasts). */
import { boolval, intval, strval } from '@/server/laravel/php';
import { env, orElse, type Cfg } from './helpers';

const broadcastingConfig = (): Cfg => ({
    default: env('BROADCAST_CONNECTION', 'null'),
    connections: {
        reverb: {
            driver: 'reverb',
            key: env('REVERB_APP_KEY'),
            secret: env('REVERB_APP_SECRET'),
            app_id: env('REVERB_APP_ID'),
            options: {
                host: env('REVERB_HOST'),
                port: env('REVERB_PORT', 443),
                scheme: env('REVERB_SCHEME', 'https'),
                useTLS: env('REVERB_SCHEME', 'https') === 'https',
            },
            client_options: [],
        },
        pusher: {
            driver: 'pusher',
            key: env('PUSHER_APP_KEY'),
            secret: env('PUSHER_APP_SECRET'),
            app_id: env('PUSHER_APP_ID'),
            options: {
                cluster: env('PUSHER_APP_CLUSTER'),
                host: orElse(env('PUSHER_HOST'), 'api-' + strval(env('PUSHER_APP_CLUSTER', 'mt1')) + '.pusher.com'),
                port: env('PUSHER_PORT', 443),
                scheme: env('PUSHER_SCHEME', 'https'),
                encrypted: true,
                useTLS: env('PUSHER_SCHEME', 'https') === 'https',
            },
            client_options: [],
        },
        ably: { driver: 'ably', key: env('ABLY_KEY') },
        mercure: {
            driver: 'mercure',
            url: env('MERCURE_URL'),
            public_url: env('MERCURE_PUBLIC_URL'),
            secret: env('MERCURE_JWT_SECRET'),
            encryption_key: env('MERCURE_ENCRYPTION_KEY'),
            claims: {
                iss: env('MERCURE_JWT_ISSUER'),
                client_id: env('APP_NAME'),
            },
            cookie_name: env('MERCURE_COOKIE_NAME'),
            subscribe_expiration: intval(env('MERCURE_SUBSCRIBE_EXPIRATION', 5)),
            async: boolval(env('MERCURE_ASYNC', false)),
        },
        log: { driver: 'log' },
        null: { driver: 'null' },
    },
});

export default broadcastingConfig;
