/** app/Console/Commands/CheckPanelHealth.php: `panel:check-health`, hourly on self-hosted installs. */
import { Command, type CommandContext } from '@/server/console/Command';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { Log } from '@/server/log';
import { Activity } from '@/server/models/Activity';
import { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { PanelHealth } from '@/server/support/Health/PanelHealth';

export const signature = 'panel:check-health';

export const description = 'Check the panel’s HTTPS certificate and Cloudflare Tunnel';

export const WARNED = 'panel-health:certificate-warned';

export async function handle(cmd: CommandContext): Promise<number> {
    const cert = await PanelHealth.certificate(true);
    const tunnel = await PanelHealth.tunnel(true);

    const lines: Record<string, string> = {
        ok: `The certificate for ${cert.host} expires ${cert.expiresAt} (${cert.daysLeft} days).`,
        expiring: `The certificate for ${cert.host} expires ${cert.expiresAt} (${cert.daysLeft} days).`,
        expired: `The certificate for ${cert.host} expires ${cert.expiresAt} (${cert.daysLeft} days).`,
        local: `${cert.host} uses Caddy’s local certificate, which renews itself.`,
        cloudflare: 'Cloudflare serves HTTPS for the panel.',
        plain: 'The panel isn’t on HTTPS.',
        unreachable: `Couldn’t read the certificate for ${cert.host}.`,
    };
    cmd.line(lines[cert.status]);
    if (tunnel !== null) cmd.line(`Cloudflare Tunnel: ${tunnel.status}.`);

    if (cert.status === 'expiring' || cert.status === 'expired') {
        Log.warning('The panel’s HTTPS certificate expires soon.', { host: cert.host, expires_at: cert.expiresAt });
        // Once a day in the admins' activity, not every hour.
        if (await Cache.add(WARNED, true, now().addDay())) {
            for (const workspace of await adminWorkspaces()) {
                await Activity.system(workspace, 'panel.certificate_expiring', cert.host, null, { expires_at: cert.expiresAt, days: cert.daysLeft, expired: cert.status === 'expired' });
            }
        }
        cmd.warn(`Fewer than ${PanelHealth.WARN_DAYS} days left.`);

        return Command.FAILURE;
    }

    return Command.SUCCESS;
}

async function adminWorkspaces(): Promise<Workspace[]> {
    const admins = (await User.query().where('is_admin', true).pluck<number>('id')).map(Number);
    const first = await User.query().min('id');
    if (first !== null && first !== undefined) admins.push(Number(first));
    const ids = [...new Set(admins.filter((id) => id))];

    return Workspace.query().whereIn('owner_id', ids).get();
}
