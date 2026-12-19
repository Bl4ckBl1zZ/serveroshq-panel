import type { CommandContext } from '@/server/console/Command';
import { report } from '@/server/log';
import { Integration } from '@/server/models/Integration';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { SecretRotation } from '@/server/support/Integrations/OpenBao/SecretRotation';

export const signature = 'secrets:check';
export const description = 'Check whether apps run with the newest version of their OpenBao secrets';

export async function handle(cmd: CommandContext): Promise<number> {
    const accounts = await Integration.query().where('provider', 'openbao').where('status', Integration.CONNECTED).get();
    let waiting = 0;
    for (const account of accounts) {
        try {
            waiting += await SecretRotation.check(account);
        } catch (e) {
            // Only the reason. OpenBao's response could echo what it was sent.
            if (!(e instanceof IntegrationFailed)) report(e);
            cmd.warn(account.label + ': couldn’t check its secrets' + (e instanceof IntegrationFailed ? ' (' + e.reason + ')' : ''));
        }
    }
    cmd.line(`checked ${accounts.length} OpenBao accounts, ${waiting} apps with a newer secret`);

    return 0;
}
