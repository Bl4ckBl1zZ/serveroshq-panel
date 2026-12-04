/** resources/js/components/workspace/PanelHealthTile.vue */
import Tile from '@/ui/components/workspace/Tile';
import { trans } from '@/ui/lib/i18n';
import { SolarShieldCheck as ShieldCheck } from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';

export type PanelHealthState = {
    certificate: {
        status: 'ok' | 'expiring' | 'expired' | 'local' | 'cloudflare' | 'plain' | 'unreachable';
        host: string;
        expiresAt: string | null;
        daysLeft: number | null;
        issuer: string | null;
        checkedAt: string;
    };
    tunnel: {
        status: 'connected' | 'down' | 'unknown';
        connections: number | null;
        checkedAt: string;
    } | null;
};

type Tone = 'good' | 'warn' | 'bad' | 'muted';
type Row = { label: string; value: string; detail: string; tone: Tone };

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function certificateRow(cert: PanelHealthState['certificate']): Row {
    const label = trans('Certificate');
    const checked = trans('Checked :time.', { time: timeAgo(cert.checkedAt) });
    const expires = cert.expiresAt ? dateFormat.format(new Date(cert.expiresAt)) : '';
    const issuer = cert.issuer ? trans('From :issuer.', { issuer: cert.issuer }) : '';

    switch (cert.status) {
        case 'ok':
            return {
                label,
                value: trans('Valid until :date', { date: expires }),
                detail: [issuer, checked].filter(Boolean).join(' '),
                tone: 'good',
            };
        case 'expiring':
            return {
                label,
                value: trans('Expires in :days days', { days: String(cert.daysLeft ?? 0) }),
                detail: [trans('On :date. It should renew by itself, so check the web container’s logs if it doesn’t.', { date: expires }), checked].join(' '),
                tone: 'warn',
            };
        case 'expired':
            return {
                label,
                value: trans('Expired on :date', { date: expires }),
                detail: [trans('Browsers and machines won’t trust the panel until it renews. Check the web container’s logs.'), checked].join(' '),
                tone: 'bad',
            };
        case 'local':
            return {
                label,
                value: trans('Local certificate'),
                detail: trans('Caddy issues it on this server and renews it by itself.'),
                tone: 'good',
            };
        case 'cloudflare':
            return {
                label,
                value: trans('Served by Cloudflare'),
                detail: trans('Cloudflare does HTTPS for the panel and renews its certificate.'),
                tone: 'good',
            };
        case 'plain':
            return {
                label,
                value: trans('No HTTPS'),
                detail: trans('The panel’s address starts with http://.'),
                tone: 'muted',
            };
        default:
            return {
                label,
                value: trans('Unknown'),
                detail: [trans('Couldn’t read the certificate for :host.', { host: cert.host }), checked].join(' '),
                tone: 'muted',
            };
    }
}

function tunnelRow(tunnel: PanelHealthState['tunnel']): Row | null {
    if (!tunnel) {
        return null;
    }
    const label = trans('Cloudflare Tunnel');
    const checked = trans('Checked :time.', { time: timeAgo(tunnel.checkedAt) });

    switch (tunnel.status) {
        case 'connected':
            return {
                label,
                value: trans('Connected'),
                detail: [trans('cloudflared has :count connections to Cloudflare.', { count: String(tunnel.connections ?? 0) }), checked].join(' '),
                tone: 'good',
            };
        case 'down':
            return {
                label,
                value: trans('Not connected'),
                detail: [
                    trans('cloudflared is running but can’t reach Cloudflare, so visitors can’t open the panel. Check its token and the cloudflared container’s logs.'),
                    checked,
                ].join(' '),
                tone: 'bad',
            };
        default:
            return {
                label,
                value: trans('Unknown'),
                detail: [trans('The panel couldn’t reach cloudflared’s ready check. Check the cloudflared container is running.'), checked].join(' '),
                tone: 'muted',
            };
    }
}

const dotClass: Record<Tone, string> = {
    good: 'bg-status-live',
    warn: 'bg-status-pending',
    bad: 'bg-status-down',
    muted: 'bg-status-stopped',
};

export default function PanelHealthTile({ state }: { state: PanelHealthState }) {
    const tunnel = tunnelRow(state.tunnel);
    const rows: Row[] = tunnel ? [certificateRow(state.certificate), tunnel] : [certificateRow(state.certificate)];

    return (
        <Tile id="health" title={trans('HTTPS')} description={trans('The panel’s certificate and how visitors reach it.')} icon={ShieldCheck}>
            <dl className="flex flex-col gap-3">
                {rows.map((row) => (
                    <div key={row.label} className="flex flex-col gap-1 sm:flex-row sm:gap-4">
                        <dt className="w-40 shrink-0 text-[13px]/5 text-(--ds-text-muted)">{row.label}</dt>
                        <dd className="flex max-w-xl flex-col gap-1">
                            <span className="flex items-center gap-2 text-[13px]/5 font-medium" suppressHydrationWarning>
                                <span className={cn('size-2 shrink-0 rounded-full', dotClass[row.tone])} aria-hidden="true" />
                                {row.value}
                            </span>
                            <span className="text-[13px]/5 text-(--ds-text-muted)" suppressHydrationWarning>
                                {row.detail}
                            </span>
                        </dd>
                    </div>
                ))}
            </dl>
        </Tile>
    );
}
