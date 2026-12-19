/** app/Console/Commands/CheckPanelHealth.php: `panel:check-health`, hourly on self-hosted installs. */
import { Command, type CommandContext } from '@/server/console/Command';
import { Log } from '@/server/log';
import { Edition } from '@/server/support/Edition';
import { PanelHealth } from '@/server/support/Health/PanelHealth';

export const signature = 'panel:check-health';

export const description = 'Check the panel’s HTTPS, gateway, tunnel, disk and background processes';

export async function handle(cmd: CommandContext): Promise<number> {
    if (!Edition.selfHosted()) return Command.SUCCESS;
    let failed = false;
    const cert = await PanelHealth.certificate(true);
    const gateway = await PanelHealth.gateway(true);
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
        await PanelHealth.warnAdmins('panel.certificate_expiring', cert.host, { expires_at: cert.expiresAt, days: cert.daysLeft, expired: cert.status === 'expired' });
        cmd.warn(`Fewer than ${PanelHealth.WARN_DAYS} days left.`);
        failed = true;
    }

    if (gateway && gateway.status !== 'pending') {
        cmd.line(`Gateway ${gateway.host}: ${gateway.status}${gateway.expiresAt ? ' (expires ' + gateway.expiresAt + ')' : ''}.`);
        if (['expiring', 'expired', 'unreachable', 'mismatch'].includes(gateway.status)) {
            const [action, message] = gateway.status === 'unreachable'
                ? ['panel.gateway_unreachable', 'The machine gateway is unreachable.']
                : gateway.status === 'mismatch'
                  ? ['panel.gateway_certificate_mismatch', 'The machine gateway answers with a certificate for another name.']
                  : ['panel.gateway_certificate_expiring', 'The machine gateway’s TLS certificate expires soon or has expired.'];
            cmd.warn(message);
            Log.warning(message, { host: gateway.host, expires_at: gateway.expiresAt });
            await PanelHealth.warnAdmins(action, gateway.host, gateway.status === 'unreachable' ? {} : {
                expires_at: gateway.expiresAt, days: gateway.daysLeft, expired: gateway.status === 'expired',
            });
            failed = true;
        }
    }

    const { disk, scheduler, worker } = await PanelHealth.host();
    if (disk.low) {
        cmd.warn(`The panel’s disk is ${disk.percent}% full.`);
        await PanelHealth.warnAdmins('panel.disk_full', null, { percent: disk.percent });
        failed = true;
    }
    if (scheduler?.ok === false) {
        cmd.warn('No recent scheduler heartbeat.');
        await PanelHealth.warnAdmins('panel.scheduler_stopped');
        failed = true;
    }
    if (worker?.ok === false) {
        cmd.warn('No recent queue worker heartbeat.');
        await PanelHealth.warnAdmins('panel.worker_stopped');
        failed = true;
    }
    return failed ? Command.FAILURE : Command.SUCCESS;
}
