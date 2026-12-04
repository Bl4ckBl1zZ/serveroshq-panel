/**
 * App\Support\Auth\TxtRecords (app/Support/Auth/TxtRecords.php): the TXT records
 * of a host, or null when DNS didn't answer. Resolved from the container under
 * TXT_RECORDS, so tests bind a fake (tests/TestCase.php; `txtRecords()` in the harness):
 *
 *   await txtRecords().for('_serveros-verify.acme.com')   // ['serveros-domain-verification=...'] | [] | null
 */
import { resolveTxt } from 'node:dns/promises';
import { app } from '@/server/laravel/container';

export const TXT_RECORDS = 'App\\Support\\Auth\\TxtRecords';

export interface TxtRecordSource {
    for(host: string): string[] | null | Promise<string[] | null>;
}

export class TxtRecords implements TxtRecordSource {
    static phpClass = TXT_RECORDS;

    /**
     * dns_get_record($host, DNS_TXT): each record's strings joined. A name with no
     * records (NXDOMAIN or no TXT data) is [], like PHP; any other failure is null.
     */
    async for(host: string): Promise<string[] | null> {
        try {
            const records = await resolveTxt(`${host.replace(/\.+$/, '')}.`);
            return records.map((chunks) => chunks.join(''));
        } catch (e) {
            const code = (e as { code?: string } | null)?.code;
            return code === 'ENOTFOUND' || code === 'ENODATA' ? [] : null;
        }
    }
}

/** app(TxtRecords::class). */
export function txtRecords(): TxtRecordSource {
    return app.make<TxtRecordSource>(TXT_RECORDS, () => new TxtRecords());
}
