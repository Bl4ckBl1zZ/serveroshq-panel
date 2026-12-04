/**
 * config/mail.php (mailers merged over the framework's). A blank `support.address` falls
 * back to `from.address` in laravel/config.ts, after a package could fill it, as
 * AppServiceProvider::register() does after the packages' providers.
 */
import { resourcePath } from '@/server/laravel/paths';
import { boolval, parseUrlHost, strval } from '@/server/laravel/php';
import { env, type Cfg } from './helpers';

const mailConfig = (): Cfg => {
    const ehlo = () => env('MAIL_EHLO_DOMAIN', parseUrlHost(strval(env('APP_URL', 'http://localhost'))));
    const from = {
        address: env('MAIL_FROM_ADDRESS', 'hello@example.com'),
        name: env('MAIL_FROM_NAME', env('APP_NAME', 'Laravel')),
    };
    const supportAddress = env('MAIL_SUPPORT_ADDRESS');
    return {
        default: env('MAIL_MAILER', 'log'),
        mailers: {
            smtp: {
                transport: 'smtp',
                scheme: env('MAIL_SCHEME'),
                url: env('MAIL_URL'),
                host: env('MAIL_HOST', '127.0.0.1'),
                port: env('MAIL_PORT', 2525),
                username: env('MAIL_USERNAME'),
                password: env('MAIL_PASSWORD'),
                timeout: null,
                local_domain: ehlo(),
            },
            ses: { transport: 'ses' },
            postmark: { transport: 'postmark' },
            resend: { transport: 'resend' },
            sendmail: {
                transport: 'sendmail',
                path: env('MAIL_SENDMAIL_PATH', '/usr/sbin/sendmail -bs -i'),
            },
            log: {
                transport: 'log',
                channel: env('MAIL_LOG_CHANNEL'),
            },
            array: { transport: 'array' },
            failover: {
                transport: 'failover',
                mailers: strval(env('MAIL_FAILOVER_MAILERS', 'resend,brevo'))
                    .split(',')
                    .map((m) => m.trim())
                    .filter((m) => boolval(m)),
                retry_after: 60,
            },
            roundrobin: {
                transport: 'roundrobin',
                mailers: ['ses', 'postmark'],
                retry_after: 60,
            },
            brevo: {
                transport: 'smtp',
                scheme: 'smtp',
                host: env('BREVO_SMTP_HOST', 'smtp-relay.brevo.com'),
                port: env('BREVO_SMTP_PORT', 2525),
                username: env('BREVO_SMTP_LOGIN'),
                password: env('BREVO_SMTP_KEY'),
                timeout: 15,
                local_domain: ehlo(),
            },
        },
        from,
        support: {
            address: supportAddress,
            name: env('MAIL_SUPPORT_NAME', 'ServerOS Support'),
        },
        markdown: {
            theme: env('MAIL_MARKDOWN_THEME', 'serveros'),
            paths: [resourcePath('views/vendor/mail')],
        },
    };
};

export default mailConfig;
