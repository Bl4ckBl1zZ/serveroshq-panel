/**
 * App\Support\Health\TlsCertificates (app/Support/Health/TlsCertificates.php): reads the
 * certificate a host serves, with a plain TLS handshake. It doesn't verify the chain: an
 * expired or self-signed certificate is what we want to see, not a reason to stop.
 *
 * Resolve it with `TlsCertificates.make()` (the container, under the PHP class name), so a
 * test can bind a fake.
 */
import tls from 'node:tls';
import { app } from '@/server/laravel/container';

export interface ServedCertificate {
    expiresAt: number;
    issuer: string | null;
}

export class TlsCertificates {
    static phpClass = 'App\\Support\\Health\\TlsCertificates';

    static make(): TlsCertificates {
        return app.make<TlsCertificates>(TlsCertificates.phpClass, () => new TlsCertificates());
    }

    async fetch(host: string, port: number): Promise<ServedCertificate | null> {
        return new Promise((resolve) => {
            let settled = false;
            const done = (value: ServedCertificate | null) => {
                if (settled) return;
                settled = true;
                resolve(value);
            };
            const socket = tls.connect({ host, port, servername: host, rejectUnauthorized: false, timeout: 5000 }, () => {
                const cert = socket.getPeerCertificate();
                socket.end();
                if (!cert || !cert.valid_to) return done(null);
                const expires = Date.parse(cert.valid_to);
                if (Number.isNaN(expires)) return done(null);
                const issuer = (cert.issuer as Record<string, unknown> | undefined)?.O ?? (cert.issuer as Record<string, unknown> | undefined)?.CN ?? null;
                done({ expiresAt: Math.floor(expires / 1000), issuer: typeof issuer === 'string' ? issuer : null });
            });
            socket.on('error', () => done(null));
            socket.on('timeout', () => {
                socket.destroy();
                done(null);
            });
        });
    }
}
