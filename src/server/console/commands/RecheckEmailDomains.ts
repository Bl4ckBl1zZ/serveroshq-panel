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

    await WorkspaceEmailDomain.query()
        .whereNotNull('verified_at')
        .with('workspace')
        .each(async (domain) => {
            if ((await verifier.check(domain, true)) === 'missing') {
                cmd.line(`${domain.domain}: TXT record gone, no longer verified`);
                lost++;
            }
        });

    cmd.info(`Unverified ${lost} domain(s).`);

    return Command.SUCCESS;
}
