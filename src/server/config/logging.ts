/**
 * config/logging.php (channels merged over the framework's), plus the `sentry` and
 * `sentry_logs` channels sentry-laravel's ServiceProvider adds when missing.
 * Must load after `sentry` (see index.ts).
 */
import { config } from '@/server/laravel/config';
import { storagePath } from '@/server/laravel/paths';
import { strval } from '@/server/laravel/php';
import { env, type Cfg } from './helpers';

/** PHP's LOG_USER. */
const LOG_USER = 8;

const loggingConfig = (): Cfg => ({
    default: env('LOG_CHANNEL', 'stack'),
    deprecations: {
        channel: env('LOG_DEPRECATIONS_CHANNEL', 'null'),
        trace: env('LOG_DEPRECATIONS_TRACE', false),
    },
    channels: {
        stack: {
            driver: 'stack',
            channels: strval(env('LOG_STACK', 'single')).split(','),
            ignore_exceptions: false,
        },
        single: {
            driver: 'single',
            path: storagePath('logs/laravel.log'),
            level: env('LOG_LEVEL', 'debug'),
            replace_placeholders: true,
        },
        daily: {
            driver: 'daily',
            path: storagePath('logs/laravel.log'),
            level: env('LOG_LEVEL', 'debug'),
            max_files: env('LOG_DAILY_DAYS', 14),
            replace_placeholders: true,
        },
        monthly: {
            driver: 'monthly',
            path: storagePath('logs/laravel.log'),
            level: env('LOG_LEVEL', 'debug'),
            max_files: 3,
            replace_placeholders: true,
        },
        slack: {
            driver: 'slack',
            url: env('LOG_SLACK_WEBHOOK_URL'),
            username: env('LOG_SLACK_USERNAME', env('APP_NAME', 'Laravel')),
            emoji: env('LOG_SLACK_EMOJI', ':boom:'),
            level: env('LOG_LEVEL', 'critical'),
            replace_placeholders: true,
        },
        papertrail: {
            driver: 'monolog',
            level: env('LOG_LEVEL', 'debug'),
            handler: env('LOG_PAPERTRAIL_HANDLER', 'Monolog\\Handler\\SyslogUdpHandler'),
            handler_with: {
                host: env('PAPERTRAIL_URL'),
                port: env('PAPERTRAIL_PORT'),
                connectionString: 'tls://' + strval(env('PAPERTRAIL_URL')) + ':' + strval(env('PAPERTRAIL_PORT')),
            },
            processors: ['Monolog\\Processor\\PsrLogMessageProcessor'],
        },
        stderr: {
            driver: 'monolog',
            level: env('LOG_LEVEL', 'debug'),
            handler: 'Monolog\\Handler\\StreamHandler',
            handler_with: {
                stream: 'php://stderr',
            },
            formatter: env('LOG_STDERR_FORMATTER'),
            processors: ['Monolog\\Processor\\PsrLogMessageProcessor'],
        },
        syslog: {
            driver: 'syslog',
            level: env('LOG_LEVEL', 'debug'),
            facility: env('LOG_SYSLOG_FACILITY', LOG_USER),
            replace_placeholders: true,
        },
        errorlog: {
            driver: 'errorlog',
            level: env('LOG_LEVEL', 'debug'),
            replace_placeholders: true,
        },
        null: {
            driver: 'monolog',
            handler: 'Monolog\\Handler\\NullHandler',
        },
        emergency: {
            path: storagePath('logs/laravel.log'),
        },
        sentry: {
            driver: 'sentry',
        },
        sentry_logs: {
            driver: 'sentry_logs',
            level: config('sentry.logs_channel_level', 'debug'),
        },
    },
});

export default loggingConfig;
