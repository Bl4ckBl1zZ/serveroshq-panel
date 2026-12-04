/**
 * app/Console/Commands/CheckDomains.php: `domains:check`, every minute (routes/console.php).
 * Asks again about workspace domains waiting on DNS and certificates (every minute for the
 * first hour, then every ten), gives up on one after two weeks, and checks every ten minutes
 * that live ones still point here.
 */
import { Command, type CommandContext } from '@/server/console/Command';
import { now } from '@/server/laravel/clock';
import { WorkspaceDomain } from '@/server/models/WorkspaceDomain';
import { Cloudflare } from '@/server/support/Domains/Cloudflare';
import { CustomDomains } from '@/server/support/Domains/CustomDomains';

export const signature = 'domains:check';

export const description = 'Check workspace domains waiting on DNS and certificates, and that active ones still point here';

export async function handle(_cmd: CommandContext): Promise<number> {
    const direct = CustomDomains.direct();
    if (!Cloudflare.enabled() && !direct) {
        return Command.SUCCESS;
    }

    const pendingQuery = WorkspaceDomain.query().where('state', 'pending');
    if (direct) pendingQuery.whereNull('cloudflare_id').whereNotNull('hostname');
    else pendingQuery.whereNotNull('cloudflare_id');
    for (const domain of (await pendingQuery.get()) as WorkspaceDomain[]) {
        const age = domain.created_at?.diffInMinutes(now()) ?? 0;
        const every = age < 60 ? 1 : 10;
        if (domain.checked_at !== null && domain.checked_at.gt(now().subMinutes(every).addSeconds(5))) {
            continue;
        }
        if (age > 14 * 24 * 60) {
            await domain
                .forceFill({
                    state: 'failed',
                    error: direct
                        ? 'Nothing pointed at this panel for two weeks. Check the DNS records and try again.'
                        : 'Nothing pointed at ServerOS for two weeks. Check the DNS records and try again.',
                })
                .save();
            await CustomDomains.forget();

            continue;
        }
        await CustomDomains.refresh(domain);
    }

    const activeQuery = WorkspaceDomain.query().where('state', 'active').whereNotNull('hostname');
    if (direct) activeQuery.whereNull('cloudflare_id');
    else activeQuery.whereNotNull('cloudflare_id');
    activeQuery.where((q) => q.whereNull('checked_at').orWhere('checked_at', '<=', now().subMinutes(10)));
    for (const domain of (await activeQuery.get()) as WorkspaceDomain[]) {
        await CustomDomains.refresh(domain);
    }

    return Command.SUCCESS;
}
