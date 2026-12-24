/**
 * App\Support\Health\TlsCertificates (app/Support/Health/TlsCertificates.php): reads the
 * certificate a host serves, with a plain TLS handshake. It doesn't verify the chain: an
 * expired or self-signed certificate is what we want to see, not a reason to stop.
 *
 * Resolve it with `TlsCertificates.make()` (the container, under the PHP class name), so a
 * test can bind a fake.
 */
import tls from 'node:tls';
import { isIP } from 'node:net';
import { X509Certificate } from 'node:crypto';
import { app } from '@/server/laravel/container';

export interface ServedCertificate {
    expiresAt: number;
    issuer: string | null;
    matchesHost: boolean;
}

export class TlsCertificates {
    static phpClass = 'App\\Support\\Health\\TlsCertificates';

    static make(): TlsCertificates {
        return app.make<TlsCertificates>(TlsCertificates.phpClass, () => new TlsCertificates());
    }

    /** Where to connect: Node takes an IPv6 address without the brackets a URL needs. */
    static address(host: string, port: number): { host: string; port: number } {
        return { host: host.replace(/^\[+|\]+$/g, ''), port };
    }

    static matchesHost(raw: Buffer, host: string): boolean {
        try {
            const cert = new X509Certificate(raw);
            if (isIP(host)) return !!cert.checkIP(host);
            return !!cert.checkHost(host, { subject: cert.subjectAltName ? 'never' : 'default', partialWildcards: false, multiLabelWildcards: false });
        } catch {
            return false;
        }
    }

    async fetch(host: string, port: number, connectHost?: string): Promise<ServedCertificate | null> {
        return new Promise((resolve) => {
            let settled = false;
            const done = (value: ServedCertificate | null) => {
                if (settled) return;
                settled = true;
                resolve(value);
            };
            const socket = tls.connect({ ...TlsCertificates.address(connectHost ?? host, port), servername: isIP(host) ? undefined : host, rejectUnauthorized: false, timeout: 5000 }, () => {
                const cert = socket.getPeerCertificate();
                socket.end();
                if (!cert || !cert.valid_to) return done(null);
                const expires = Date.parse(cert.valid_to);
                if (Number.isNaN(expires)) return done(null);
                const issuer = (cert.issuer as Record<string, unknown> | undefined)?.O ?? (cert.issuer as Record<string, unknown> | undefined)?.CN ?? null;
                done({ expiresAt: Math.floor(expires / 1000), issuer: typeof issuer === 'string' ? issuer : null, matchesHost: TlsCertificates.matchesHost(cert.raw, host) });
            });
            socket.on('error', () => done(null));
            socket.on('timeout', () => {
                socket.destroy();
                done(null);
            });
        });
    }
}
