/**
 * App\Support\Health\PanelHealth (app/Support/Health/PanelHealth.php): the self-hosted panel's
 * own HTTPS certificate, and its Cloudflare Tunnel when it runs behind one. Settings › General
 * shows both to install admins.
 */
import { Http } from '@/server/httpClient';
import { ConnectionException } from '@/server/httpClient/exceptions';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { TlsCertificates } from './TlsCertificates';

export type CertificateStatus = 'ok' | 'expiring' | 'expired' | 'local' | 'cloudflare' | 'plain' | 'unreachable';

export interface PanelCertificate {
    status: CertificateStatus;
    host: string;
    expiresAt: string | null;
    daysLeft: number | null;
    issuer: string | null;
    checkedAt: string;
}

export interface PanelTunnel {
    status: 'connected' | 'down' | 'unknown';
    connections: number | null;
    checkedAt: string;
}

function parsedUrl(url: string): URL | null {
    try {
        return new URL(url);
    } catch {
        return null;
    }
}

export const PanelHealth = {
    phpClass: 'App\\Support\\Health\\PanelHealth',
    CERTIFICATE: 'panel-health:certificate',
    TUNNEL: 'panel-health:tunnel',
    WARN_DAYS: 14,

    async certificate(fresh = false): Promise<PanelCertificate> {
        if (fresh) await Cache.forget(PanelHealth.CERTIFICATE);
        return (await Cache.remember(PanelHealth.CERTIFICATE, now().addHour(), () => checkCertificate() as never)) as unknown as PanelCertificate;
    },

    async tunnel(fresh = false): Promise<PanelTunnel | null> {
        if (!PanelHealth.behindTunnel()) return null;
        if (fresh) await Cache.forget(PanelHealth.TUNNEL);
        return (await Cache.remember(PanelHealth.TUNNEL, now().addMinute(), () => checkTunnel() as never)) as unknown as PanelTunnel;
    },

    async props(): Promise<{ certificate: PanelCertificate; tunnel: PanelTunnel | null }> {
        return { certificate: await PanelHealth.certificate(), tunnel: await PanelHealth.tunnel() };
    },

    behindTunnel(): boolean {
        return config('serveros.tunnel') === 'cloudflare';
    },
};

async function checkCertificate(): Promise<PanelCertificate> {
    const url = String(config('app.url') ?? '');
    const parsed = parsedUrl(url);
    const host = parsed?.hostname.replace(/^\[|\]$/g, '') ?? '';
    const result = { host, expiresAt: null, daysLeft: null, issuer: null, checkedAt: now().toIso8601String() };

    // Behind a tunnel Cloudflare serves HTTPS and renews it.
    if (PanelHealth.behindTunnel()) return { status: 'cloudflare', ...result };
    if (parsed?.protocol !== 'https:' || host === '') return { status: 'plain', ...result };

    const cert = await TlsCertificates.make().fetch(host, parsed.port === '' ? 443 : Number.parseInt(parsed.port, 10));
    if (cert === null) return { status: 'unreachable', ...result };

    const seconds = cert.expiresAt - now().getTimestamp();
    // Caddy's own authority (local installs) issues certificates for hours at a time and renews them itself.
    const status: CertificateStatus = String(cert.issuer ?? '').includes('Caddy Local Authority')
        ? 'local'
        : seconds <= 0
          ? 'expired'
          : seconds < PanelHealth.WARN_DAYS * 86400
            ? 'expiring'
            : 'ok';

    return {
        ...result,
        status,
        expiresAt: now().setTimestamp(cert.expiresAt).toIso8601String(),
        daysLeft: Math.max(0, Math.trunc(seconds / 86400)),
        issuer: cert.issuer,
    };
}

async function checkTunnel(): Promise<PanelTunnel> {
    const checkedAt = now().toIso8601String();
    let response;
    try {
        // cloudflared's metrics server: 200 once it has a connection to Cloudflare, 503 while it has none.
        response = await Http.timeout(3).connectTimeout(2).acceptJson().get(String(config('serveros.tunnel_ready_url') ?? ''));
    } catch (e) {
        if (e instanceof ConnectionException) return { status: 'unknown', connections: null, checkedAt };
        throw e;
    }
    const connections = response.json('readyConnections');
    if (typeof connections !== 'number' || !Number.isInteger(connections) || ![200, 503].includes(response.status())) {
        return { status: 'unknown', connections: null, checkedAt };
    }

    return { status: response.ok() && connections > 0 ? 'connected' : 'down', connections, checkedAt };
}
