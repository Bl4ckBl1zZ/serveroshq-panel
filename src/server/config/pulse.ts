/** config/pulse.php (Laravel Pulse at admin/pulse; recorders keyed by class name). */
import os from 'node:os';
import { parseUrlHost, strval } from '@/server/laravel/php';
import { env, type Cfg } from './helpers';

/** Laravel\Pulse\Pulse::defaultVendorCacheKeys(). */
const DEFAULT_VENDOR_CACHE_KEYS = [
    '/(^laravel_vapor_job_attemp(t?)s:)/',
    '/^.+@.+\\|(?:(?:\\d+\\.\\d+\\.\\d+\\.\\d+)|[0-9a-fA-F:]+)(?::timer)?$/',
    '/^[a-zA-Z0-9]{40}$/',
    '/^illuminate:/',
    '/^laravel:pulse:/',
    '/^laravel:reverb:/',
    '/^nova/',
    '/^telescope:/',
];

const R = 'Laravel\\Pulse\\Recorders\\';

const pulseConfig = (): Cfg => {
    const pulsePathIgnore = () => ['#^/' + strval(env('PULSE_PATH', 'pulse')) + '$#', '#^/telescope#'];
    return {
        domain: env('PULSE_DOMAIN', env('APP_DOMAIN', parseUrlHost(strval(env('APP_URL', 'http://localhost'))))),
        path: env('PULSE_PATH', 'admin/pulse'),
        enabled: env('PULSE_ENABLED', true),
        storage: {
            driver: env('PULSE_STORAGE_DRIVER', 'database'),
            trim: { keep: env('PULSE_STORAGE_KEEP', '7 days') },
            database: { connection: env('PULSE_DB_CONNECTION'), chunk: 1000 },
        },
        ingest: {
            driver: env('PULSE_INGEST_DRIVER', 'storage'),
            buffer: env('PULSE_INGEST_BUFFER', 5000),
            trim: { lottery: [1, 1000], keep: env('PULSE_INGEST_KEEP', '7 days') },
            redis: { connection: env('PULSE_REDIS_CONNECTION'), chunk: 1000 },
        },
        cache: env('PULSE_CACHE_DRIVER', 'array'),
        middleware: ['web', 'auth', 'verified', 'App\\Http\\Middleware\\StaffTwoFactor', 'Laravel\\Pulse\\Http\\Middleware\\Authorize'],
        recorders: {
            [R + 'CacheInteractions']: {
                enabled: env('PULSE_CACHE_INTERACTIONS_ENABLED', true),
                sample_rate: env('PULSE_CACHE_INTERACTIONS_SAMPLE_RATE', 1),
                ignore: [...DEFAULT_VENDOR_CACHE_KEYS],
                groups: { '/^job-exceptions:.*/': 'job-exceptions:*' },
            },
            [R + 'Exceptions']: {
                enabled: env('PULSE_EXCEPTIONS_ENABLED', true),
                sample_rate: env('PULSE_EXCEPTIONS_SAMPLE_RATE', 1),
                location: env('PULSE_EXCEPTIONS_LOCATION', true),
                ignore: [],
            },
            [R + 'Queues']: {
                enabled: env('PULSE_QUEUES_ENABLED', true),
                sample_rate: env('PULSE_QUEUES_SAMPLE_RATE', 1),
                ignore: [],
            },
            [R + 'Servers']: {
                server_name: env('PULSE_SERVER_NAME', os.hostname()),
                directories: strval(env('PULSE_SERVER_DIRECTORIES', '/')).split(':'),
            },
            [R + 'SlowJobs']: {
                enabled: env('PULSE_SLOW_JOBS_ENABLED', true),
                sample_rate: env('PULSE_SLOW_JOBS_SAMPLE_RATE', 1),
                threshold: env('PULSE_SLOW_JOBS_THRESHOLD', 1000),
                ignore: [],
            },
            [R + 'SlowOutgoingRequests']: {
                enabled: env('PULSE_SLOW_OUTGOING_REQUESTS_ENABLED', true),
                sample_rate: env('PULSE_SLOW_OUTGOING_REQUESTS_SAMPLE_RATE', 1),
                threshold: env('PULSE_SLOW_OUTGOING_REQUESTS_THRESHOLD', 1000),
                ignore: [],
                groups: [],
            },
            [R + 'SlowQueries']: {
                enabled: env('PULSE_SLOW_QUERIES_ENABLED', true),
                sample_rate: env('PULSE_SLOW_QUERIES_SAMPLE_RATE', 1),
                threshold: env('PULSE_SLOW_QUERIES_THRESHOLD', 1000),
                location: env('PULSE_SLOW_QUERIES_LOCATION', true),
                max_query_length: env('PULSE_SLOW_QUERIES_MAX_QUERY_LENGTH'),
                ignore: ['/(["`])pulse_[\\w]+?\\1/', '/(["`])telescope_[\\w]+?\\1/'],
            },
            [R + 'SlowRequests']: {
                enabled: env('PULSE_SLOW_REQUESTS_ENABLED', true),
                sample_rate: env('PULSE_SLOW_REQUESTS_SAMPLE_RATE', 1),
                threshold: env('PULSE_SLOW_REQUESTS_THRESHOLD', 1000),
                ignore: pulsePathIgnore(),
            },
            [R + 'UserJobs']: {
                enabled: env('PULSE_USER_JOBS_ENABLED', true),
                sample_rate: env('PULSE_USER_JOBS_SAMPLE_RATE', 1),
                ignore: [],
            },
            [R + 'UserRequests']: {
                enabled: env('PULSE_USER_REQUESTS_ENABLED', true),
                sample_rate: env('PULSE_USER_REQUESTS_SAMPLE_RATE', 1),
                ignore: pulsePathIgnore(),
            },
        },
    };
};

export default pulseConfig;
