/**
 * tests/TestCase.php's container fakes: DNS lookups never leave the test.
 * Domain code resolves these services from the container under the same keys
 * (`app.make(MAIL_EXCHANGERS, () => new MailExchangers())`), so tests can set
 * `mailExchangers().hosts['example.com'] = ['mx.example.com']`.
 */
import { app } from '@/server/laravel/container';

export const MAIL_EXCHANGERS = 'App\\Support\\Auth\\MailExchangers';
export const TXT_RECORDS = 'App\\Support\\Auth\\TxtRecords';

export class FakeMailExchangers {
    hosts: Record<string, string[]> = {};
    for(domain: string): string[] {
        return this.hosts[domain] ?? [];
    }
}

export class FakeTxtRecords {
    records: Record<string, string[]> = {};
    failing: string[] = [];
    for(host: string): string[] | null {
        return this.failing.includes(host) ? null : (this.records[host] ?? []);
    }
}

export function installTestCaseFakes(): void {
    app.instance(MAIL_EXCHANGERS, new FakeMailExchangers());
    app.instance(TXT_RECORDS, new FakeTxtRecords());
}

export function mailExchangers(): FakeMailExchangers {
    return app.make<FakeMailExchangers>(MAIL_EXCHANGERS);
}

export function txtRecords(): FakeTxtRecords {
    return app.make<FakeTxtRecords>(TXT_RECORDS);
}
