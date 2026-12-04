/**
 * App\Support\Install\MailSetup (app/Support/Install/MailSetup.php): tries an SMTP server by
 * sending a test, and the .env lines that keep it.
 */
import { config, setRequestConfig } from '@/server/laravel/config';
import { Mail } from '@/server/mail';

export interface MailSettings {
    host: string;
    port: number;
    username: string | null;
    password: string | null;
    from_address: string;
    from_name: string | null;
}

const MAILER = 'serveros_install';

export class MailSetup {
    static readonly KEYS = ['MAIL_MAILER', 'MAIL_SCHEME', 'MAIL_HOST', 'MAIL_PORT', 'MAIL_USERNAME', 'MAIL_PASSWORD', 'MAIL_FROM_ADDRESS', 'MAIL_FROM_NAME'];

    async test(settings: MailSettings, to: string): Promise<string | null> {
        let localDomain: string | null = null;
        try {
            localDomain = new URL(String(config('app.url') ?? '')).hostname || null;
        } catch {
            localDomain = null;
        }
        setRequestConfig({
            [`mail.mailers.${MAILER}`]: {
                transport: 'smtp',
                scheme: MailSetup.scheme(settings.port),
                host: settings.host,
                port: settings.port,
                username: settings.username,
                password: settings.password,
                timeout: 10,
                local_domain: localDomain,
            },
        });
        Mail.purge(MAILER);

        try {
            await Mail.mailer(MAILER).raw(
                'This is a test from your new ServerOS panel. Email works, so invitations, alerts and password resets will arrive.\n\n' + String(config('app.url') ?? ''),
                (message) =>
                    message
                        .to(to)
                        .from(settings.from_address, settings.from_name || 'ServerOS')
                        .subject('ServerOS can send email'),
            );

            return null;
        } catch (e) {
            return MailSetup.plainError(e, settings);
        } finally {
            Mail.purge(MAILER);
        }
    }

    static envValues(settings: MailSettings): Record<string, string> {
        return {
            MAIL_MAILER: 'smtp',
            MAIL_SCHEME: MailSetup.scheme(settings.port) ?? 'null',
            MAIL_HOST: settings.host,
            MAIL_PORT: String(settings.port),
            MAIL_USERNAME: settings.username ?? '',
            MAIL_PASSWORD: settings.password ?? '',
            MAIL_FROM_ADDRESS: settings.from_address,
            MAIL_FROM_NAME: settings.from_name || 'ServerOS',
        };
    }

    private static scheme(port: number): string | null {
        return port === 465 ? 'smtps' : null;
    }

    static plainError(e: unknown, settings: Pick<MailSettings, 'host' | 'port' | 'password' | 'from_address'>): string {
        const text = e instanceof Error ? e.message : String(e);
        const lower = text.toLowerCase();
        const where = `${settings.host}:${settings.port}`;
        const has = (...needles: string[]) => needles.some((needle) => lower.includes(needle));

        if (has('535', 'authentication', 'credentials')) return 'The mail server turned down that username and password.';
        if (has('connection could not be established', 'connection refused', 'timed out', 'getaddrinfo', 'name or service not known', 'econnrefused', 'enotfound', 'etimedout')) {
            return `Couldn’t reach a mail server at ${where}. Check the host and port, and that this server may connect out on that port (some hosts block 25 and 587).`;
        }
        if (has('tls', 'ssl', 'certificate')) return `Couldn’t start a secure connection with ${where}. Try port 587, or 465 if the server wants TLS from the start.`;
        if (has('sender') || (lower.includes('from') && lower.includes('55'))) return `The mail server won’t send from ${settings.from_address}. Use an address it lets you send from.`;

        const password = settings.password ?? '';
        const first = text.split('\n')[0] || text;

        return 'It didn’t send: ' + (password !== '' ? first.replaceAll(password, '••••') : first);
    }
}
