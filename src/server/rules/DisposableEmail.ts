/**
 * App\Support\Auth\DisposableEmail and MailExchangers, for NotDisposableEmail.
 *
 * A domain is disposable when it (or a parent domain) is on
 * resources/data/disposable-email-domains.txt, or when its MX hosts are one of
 * the known throwaway mail servers. MX lookups go through the container key
 * `App\Support\Auth\MailExchangers` so tests bind a fake (like tests/TestCase.php):
 *
 *   app.instance(MAIL_EXCHANGERS, { for: (domain) => [] });
 */
import fs from 'node:fs';
import { resolveMx } from 'node:dns/promises';
import { app } from '@/server/laravel/container';
import { resourcePath } from '@/server/laravel/paths';

export const MAIL_EXCHANGERS = 'App\\Support\\Auth\\MailExchangers';

export interface MailExchangers {
    /** Lower-cased MX hosts of a domain (no trailing dot); [] when there are none or the lookup fails. */
    for(domain: string): string[] | Promise<string[]>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** DNS MX lookup, remembered for a day per domain (Cache::remember('mx:'.$domain, now()->addDay())). */
export class DnsMailExchangers implements MailExchangers {
    private readonly cache = new Map<string, { hosts: string[]; until: number }>();

    async for(domain: string): Promise<string[]> {
        const hit = this.cache.get(domain);
        if (hit && hit.until > Date.now()) return hit.hosts;
        let hosts: string[] = [];
        try {
            const records = await resolveMx(`${domain}.`);
            hosts = records.map((r) => r.exchange.toLowerCase().replace(/\.+$/, '')).filter((h) => h !== '');
        } catch {
            hosts = [];
        }
        this.cache.set(domain, { hosts, until: Date.now() + DAY_MS });
        return hosts;
    }
}

export class DisposableEmail {
    static readonly MAIL_SERVERS = ['mail.tm', 'bumpemail.com', 'mailinator.com', 'guerrillamail.com', 'yopmail.com', 'maildrop.cc', '1secmail.com', 'mailnesia.com', 'dispostable.com'];

    private static domains: Set<string> | null = null;

    constructor(private readonly exchangers: MailExchangers) {}

    async is(email: string): Promise<boolean> {
        const at = email.lastIndexOf('@');
        const domain = (at === -1 ? '' : email.slice(at + 1)).trim().toLowerCase();
        if (domain === '') return false;
        if (DisposableEmail.listed(domain)) return true;
        for (const host of await this.exchangers.for(domain)) {
            for (const server of DisposableEmail.MAIL_SERVERS) {
                if (host === server || host.endsWith(`.${server}`)) return true;
            }
        }
        return false;
    }

    private static listed(domain: string): boolean {
        DisposableEmail.domains ??= new Set(
            readList()
                .split('\n')
                .map((l) => l.trim())
                .filter((l) => l !== '' && !l.startsWith('#')),
        );
        const parts = domain.split('.');
        while (parts.length >= 2) {
            if (DisposableEmail.domains.has(parts.join('.'))) return true;
            parts.shift();
        }
        return false;
    }
}

function readList(): string {
    const file = resourcePath('data/disposable-email-domains.txt');
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

/** app(DisposableEmail::class), with the bound MailExchangers. */
export function disposableEmail(): DisposableEmail {
    const exchangers = app.make<MailExchangers>(MAIL_EXCHANGERS, () => new DnsMailExchangers());
    return new DisposableEmail(exchangers);
}
