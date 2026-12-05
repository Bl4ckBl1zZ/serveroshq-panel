/**
 * app/Console/Commands/RecheckEmailDomains.php: `email-domains:recheck`, daily
 * (routes/console.php). Each verified domain must still have its TXT record; a
 * domain whose record is gone is unverified (a DNS hiccup changes nothing).
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { emailDomainVerifier } from '@/server/support/Auth/EmailDomainVerifier';

export const signature = 'email-domains:recheck';

export const description = 'Check each verified domain still has its TXT record; unverify those that lost it';

export async function handle(cmd: CommandContext): Promise<number> {
    const verifier = emailDomainVerifier();
    let lost = 0;

    // By id, not offset pages: a domain that loses its record drops out of the query.
    for (let after = 0; ; ) {
        const domains = await WorkspaceEmailDomain.query().whereNotNull('verified_at').where('id', '>', after).orderBy('id').limit(1000).with('workspace').get();
        for (const domain of domains) {
            if ((await verifier.check(domain, true)) === 'missing') {
                cmd.line(`${domain.domain}: TXT record gone, no longer verified`);
                lost++;
            }
        }
        if (domains.length < 1000) break;
        after = domains[domains.length - 1].id;
    }

    cmd.info(`Unverified ${lost} domain(s).`);

    return Command.SUCCESS;
}
