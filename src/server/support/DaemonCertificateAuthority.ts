/**
 * App\Support\DaemonCertificateAuthority: signs the certificate a daemon asks for
 * when it enrols, with the CA from `php artisan daemon:ca init` (or its port).
 *
 *   const ca = new DaemonCertificateAuthority();
 *   ca.certificate();                         // the CA certificate PEM (sent to daemons as `ca`)
 *   const { certificate, serial } = ca.sign(csrPem);
 *   machine.certificate_serial = serial;      // lowercase hex, no leading zeros
 *
 * Client certificates: 365 days, basicConstraints critical CA:FALSE, keyUsage
 * critical digitalSignature, extendedKeyUsage clientAuth, ecdsa-with-SHA256, a
 * 16-byte random serial; subject and key are the CSR's own, the issuer the CA
 * certificate's subject bytes. Paths: config('daemon.ca_cert') / config('daemon.ca_key').
 */
import { X509Certificate, createPrivateKey, randomBytes, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { config } from '@/server/laravel/config';
import { RuntimeException } from './daemon/RuntimeException';
import { KEY_USAGE, OID, basicConstraints, buildCertificate, certificateSubject, extendedKeyUsage, fromPem, keyUsage, parseCsr, toPem } from './daemon/x509';

export { RuntimeException };

function readFile(path: unknown): string | null {
    if (typeof path !== 'string') return null;
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return null;
    }
}

/** openssl_x509_read: a PEM that holds a parseable certificate. */
export function readCertificate(pem: string): X509Certificate | null {
    const der = fromPem(pem, 'CERTIFICATE');
    if (der === null) return null;
    try {
        return new X509Certificate(der);
    } catch {
        return null;
    }
}

/** openssl_pkey_get_private: PKCS#8 or SEC1 (EC) / PKCS#1 (RSA) PEM. */
export function readPrivateKey(pem: string): KeyObject | null {
    try {
        return createPrivateKey({ key: pem, format: 'pem' });
    } catch {
        return null;
    }
}

/** The serial as PHP stores it: ltrim(strtolower(bin2hex($bytes)), '0') ?: '0'. */
export function storedSerial(bytes: Buffer): string {
    return bytes.toString('hex').toLowerCase().replace(/^0+/, '') || '0';
}

export class DaemonCertificateAuthority {
    certificate(): string {
        const pem = readFile(config('daemon.ca_cert'));
        if (pem === null || readCertificate(pem) === null) {
            throw new RuntimeException('Daemon CA is not configured. Run npm run artisan -- daemon:ca init.');
        }
        return pem;
    }

    /** @param serial for tests: the 16 serial bytes to use instead of random ones */
    sign(csrPem: string, serial: Buffer = randomBytes(16)): { certificate: string; serial: string } {
        const der = fromPem(csrPem, 'CERTIFICATE REQUEST');
        let csr: ReturnType<typeof parseCsr> | null = null;
        if (der !== null) {
            try {
                csr = parseCsr(der);
            } catch {
                csr = null;
            }
        }
        if (csr === null || !csrPem.includes('BEGIN CERTIFICATE REQUEST')) {
            throw new RuntimeException('The daemon sent an invalid certificate request.');
        }

        const ca = this.certificate();
        const keyPem = readFile(config('daemon.ca_key'));
        const key = keyPem === null ? null : readPrivateKey(keyPem);
        if (key === null) {
            throw new RuntimeException('Daemon CA private key is unavailable.');
        }

        if (!csr.verified) {
            throw new RuntimeException('Could not sign the daemon certificate.');
        }
        let certificate: Buffer;
        try {
            const caDer = fromPem(ca, 'CERTIFICATE') as Buffer;
            certificate = buildCertificate({
                serial,
                issuer: certificateSubject(caDer),
                subject: csr.subject,
                publicKey: csr.publicKey,
                days: 365,
                extensions: [basicConstraints(false), keyUsage(KEY_USAGE.digitalSignature), extendedKeyUsage(OID.clientAuth)],
                signingKey: key,
            });
        } catch (e) {
            throw new RuntimeException('Could not sign the daemon certificate.', { cause: e });
        }

        return { certificate: toPem(certificate, 'CERTIFICATE'), serial: storedSerial(serial) };
    }
}
