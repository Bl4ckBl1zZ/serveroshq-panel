/**
 * App\Support\Auth\EmailDomainVerifier (app/Support/Auth/EmailDomainVerifier.php):
 * a workspace proves it owns a mail domain with a TXT record.
 *
 *   EmailDomainVerifier.normalize(' https://Acme.COM/ ')   // 'acme.com'
 *   await EmailDomainVerifier.problemWith(workspace, 'gmail.com') // a message, or null
 *   await emailDomainVerifier().check(domain)              // 'verified' | 'missing' | 'taken' | 'no-answer'
 */
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { Activity } from '@/server/models/Activity';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { isUniqueViolation } from './GoogleTeamAccess';
import { PublicMailDomains } from './PublicMailDomains';
import { txtRecords, type TxtRecordSource } from './TxtRecords';

export type CheckResult = 'verified' | 'missing' | 'taken' | 'no-answer';

/** PHP trim($record, " \"\t"). */
function trimQuotes(value: string): string {
    return value.replace(/^[ "\t]+|[ "\t]+$/g, '');
}

export class EmailDomainVerifier {
    static phpClass = 'App\\Support\\Auth\\EmailDomainVerifier';

    constructor(private readonly txt: TxtRecordSource) {}

    static normalize(input: string): string | null {
        let domain = input.trim().toLowerCase();
        domain = domain.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
        // preg_replace('#[/?\#].*$#'): `.` stops at a newline and `$` also matches before a final "\n".
        domain = domain.replace(/[/?#].*(?=\n?$)/, '');
        if (domain.includes('@')) domain = domain.slice(domain.lastIndexOf('@') + 1);
        domain = domain.replace(/\.+$/, '');

        const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';

        // PCRE's `$` (no D modifier) also matches before one trailing "\n".
        return Buffer.byteLength(domain) <= 253 && new RegExp(`^(?:${label}\\.)+[a-z][a-z0-9-]{0,62}\\n?$`).test(domain) ? domain : null;
    }

    static async problemWith(workspace: Workspace, domain: string): Promise<string | null> {
        const ours = String(config('app.domain') ?? '').toLowerCase();

        if (PublicMailDomains.is(domain)) return `Anyone can get an address on ${domain}, so it can’t be verified. Use your company’s own domain.`;
        if (ours !== '' && (domain === ours || domain.endsWith(`.${ours}`))) return 'That domain is ours. Use your company’s own domain.';
        if (await workspace.emailDomains().where('domain', domain).exists()) return `You’ve already added ${domain}.`;
        if (await WorkspaceEmailDomain.query().where('domain', domain).whereNotNull('verified_at').exists()) return `Another workspace has already verified ${domain}.`;
        return null;
    }

    async hasRecord(domain: WorkspaceEmailDomain): Promise<boolean | null> {
        let answered = false;
        for (const host of [domain.recordName(), domain.domain]) {
            const records = await this.txt.for(host);
            if (records === null) continue;
            answered = true;
            for (const record of records) {
                if (trimQuotes(record) === domain.recordValue()) return true;
            }
        }
        return answered ? false : null;
    }

    async check(domain: WorkspaceEmailDomain, bySystem = false): Promise<CheckResult> {
        const found = await this.hasRecord(domain);
        domain.forceFill({ checked_at: now() });

        if (found === null) {
            await domain.save();
            return 'no-answer';
        }

        if (found && !domain.isVerified()) {
            if (await domain.verifiedElsewhere()) {
                await domain.save();
                return 'taken';
            }
            try {
                await domain.forceFill({ verified_at: now() }).save();
            } catch (e) {
                if (isUniqueViolation(e)) return 'taken';
                throw e;
            }
            await Activity.record((await domain.related<Workspace>('workspace'))!, 'email_domain.verified', domain.domain);
        } else if (!found && domain.isVerified()) {
            await domain.forceFill({ verified_at: null }).save();
            const workspace = (await domain.related<Workspace>('workspace'))!;
            if (bySystem) await Activity.system(workspace, 'email_domain.unverified', domain.domain);
            else await Activity.record(workspace, 'email_domain.unverified', domain.domain);
        } else {
            await domain.save();
        }

        return found ? 'verified' : 'missing';
    }
}

/** app(EmailDomainVerifier::class): not a singleton, built with the TxtRecords bound now. */
export function emailDomainVerifier(): EmailDomainVerifier {
    return new EmailDomainVerifier(txtRecords());
}
