/**
 * The daemon CA port against the PHP one. Fixtures in tests/fixtures/daemon were made by
 * `php artisan daemon:ca` and openssl (generate-php.sh) and by the port (generate-ts.ts);
 * PHP's checks of the port's files are in oracle-verification.txt (verify-php.sh).
 */
import { X509Certificate, createPrivateKey, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { resetConfig, setConfig } from '@/server/laravel/config';
import { travelBack, travelTo } from '@/server/laravel/clock';
import { DaemonCertificateAuthority, RuntimeException, storedSerial } from '@/server/support/DaemonCertificateAuthority';
import { buildCsr, certificateIssuer, certificateSubject, children, commonNameOnly, fromPem, parseCsr, read, toPem } from '@/server/support/daemon/x509';
import { daemonCsr, x509Parse } from '@tests/Support/Daemon';

const fixtures = path.resolve(__dirname, '../../fixtures/daemon');
const fixture = (file: string) => fs.readFileSync(path.join(fixtures, file), 'utf8');
const der = (pem: string) => fromPem(pem, 'CERTIFICATE') as Buffer;
const cert = (pem: string) => new X509Certificate(der(pem));

function usePhpCa(): void {
    setConfig({ 'daemon.ca_cert': path.join(fixtures, 'php-ca/ca.crt'), 'daemon.ca_key': path.join(fixtures, 'php-ca/ca.key') });
}

/** The extensions field ([3] EXPLICIT) of a certificate, DER. */
function extensionsOf(pem: string): Buffer {
    const fields = children(children(read(der(pem)))[0]);
    return fields[fields.length - 1].raw;
}

let tmp: string;
beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'serveros-ca-'));
});
afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    resetConfig();
    travelBack();
});

describe('signing a daemon CSR with the CA php artisan daemon:ca init made', () => {
    test('the certificate chains to the PHP CA, names are copied byte for byte, extensions equal what PHP writes', () => {
        usePhpCa();
        const csr = fixture('csr-p384.pem');
        const { certificate, serial } = new DaemonCertificateAuthority().sign(csr);
        const ca = cert(fixture('php-ca/ca.crt'));
        const issued = cert(certificate);

        expect(issued.verify(ca.publicKey)).toBe(true);
        expect(issued.checkIssued(ca)).toBe(true);
        expect(certificateIssuer(der(certificate)).equals(certificateSubject(der(fixture('php-ca/ca.crt'))))).toBe(true);
        expect(certificateSubject(der(certificate)).equals(parseCsr(fromPem(csr, 'CERTIFICATE REQUEST') as Buffer).subject)).toBe(true);
        expect(extensionsOf(certificate).equals(extensionsOf(fixture('php-signed-client.crt')))).toBe(true);
        expect(issued.ca).toBe(false);
        expect(issued.keyUsage).toEqual(['1.3.6.1.5.5.7.3.2']);
        expect(issued.subject).toBe('CN=pending');
        expect(issued.publicKey.export({ type: 'spki', format: 'der' }).equals(parseCsr(fromPem(csr, 'CERTIFICATE REQUEST') as Buffer).publicKey)).toBe(true);
        expect(serial).toMatch(/^[1-9a-f][0-9a-f]{0,31}$/);
        expect(x509Parse(certificate).serialNumberHex.toLowerCase().replace(/^0+/, '')).toBe(serial);
        expect(certificate).toMatch(/^-----BEGIN CERTIFICATE-----\n([A-Za-z0-9+/=]{64}\n)*[A-Za-z0-9+/=]{1,64}\n-----END CERTIFICATE-----\n$/);
    });

    test('it is valid from now for 365 days, signed ecdsa-with-SHA256', () => {
        usePhpCa();
        travelTo('2026-05-01T10:00:00Z');
        const { certificate } = new DaemonCertificateAuthority().sign(fixture('csr-p384.pem'));
        const parsed = x509Parse(certificate);
        expect(parsed.validFrom.toISOString()).toBe('2026-05-01T10:00:00.000Z');
        expect(parsed.validTo.toISOString()).toBe('2027-05-01T10:00:00.000Z');
        const tbs = children(read(der(certificate)));
        expect(tbs[1].raw.toString('hex')).toBe('300a06082a8648ce3d040302');
    });

    test('CSRs for other key types sign too (PHP accepts any key)', () => {
        usePhpCa();
        const ca = cert(fixture('php-ca/ca.crt'));
        for (const kind of ['p256', 'ed25519', 'rsa']) {
            const issued = cert(new DaemonCertificateAuthority().sign(fixture(`csr-${kind}.pem`)).certificate);
            expect(issued.verify(ca.publicKey)).toBe(true);
        }
    });

    test('serials are positive and stored as PHP stores them', () => {
        usePhpCa();
        const ca = new DaemonCertificateAuthority();
        const high = ca.sign(fixture('csr-p384.pem'), Buffer.from('ff'.repeat(16), 'hex'));
        expect(high.serial).toBe('ff'.repeat(16));
        expect(x509Parse(high.certificate).serialNumberHex).toBe('FF'.repeat(16));
        expect(children(children(read(der(high.certificate)))[0])[1].raw.toString('hex')).toBe('021100' + 'ff'.repeat(16));

        const low = ca.sign(fixture('csr-p384.pem'), Buffer.from('000a' + '11'.repeat(14), 'hex'));
        expect(low.serial).toBe('a' + '11'.repeat(14));
        expect(x509Parse(low.certificate).serialNumberHex).toBe('0A' + '11'.repeat(14));
        expect(storedSerial(Buffer.from('00000001', 'hex'))).toBe('1');
        expect(storedSerial(Buffer.alloc(4))).toBe('0');
    });

    test('a CA key in SEC1 form ("BEGIN EC PRIVATE KEY") works too', () => {
        const key = createPrivateKey(fixture('php-ca/ca.key'));
        fs.writeFileSync(path.join(tmp, 'ca.key'), key.export({ type: 'sec1', format: 'pem' }));
        setConfig({ 'daemon.ca_cert': path.join(fixtures, 'php-ca/ca.crt'), 'daemon.ca_key': path.join(tmp, 'ca.key') });
        const issued = cert(new DaemonCertificateAuthority().sign(daemonCsr()).certificate);
        expect(issued.verify(cert(fixture('php-ca/ca.crt')).publicKey)).toBe(true);
    });

    test('the committed certificates the port signed still verify (PHP checked the same files)', () => {
        const phpCa = cert(fixture('php-ca/ca.crt'));
        const tsCa = cert(fixture('ts-ca/ca.crt'));
        for (const file of ['ts-signed-by-php-ca.crt', 'ts-signed-p256.crt', 'ts-signed-ed25519.crt', 'ts-signed-rsa.crt', 'ts-signed-serial-ff.crt', 'ts-signed-serial-0a.crt']) {
            expect(cert(fixture(file)).verify(phpCa.publicKey)).toBe(true);
        }
        expect(cert(fixture('ts-signed-by-ts-ca.crt')).verify(tsCa.publicKey)).toBe(true);
        expect(fixture('oracle-verification.txt')).not.toMatch(/^FAIL/m);
        expect(fixture('oracle-verification.txt')).toMatch(/^OK {3}PHP signed csr-p384\.pem with ts-ca/m);
    });
});

describe('the errors PHP gives, in its order', () => {
    test('something that is not a CSR', () => {
        usePhpCa();
        expect(() => new DaemonCertificateAuthority().sign('nonsense')).toThrow(new RuntimeException('The daemon sent an invalid certificate request.'));
        expect(() => new DaemonCertificateAuthority().sign(fixture('php-ca/ca.crt'))).toThrow('The daemon sent an invalid certificate request.');
    });

    test('an invalid CSR is reported before a missing CA', () => {
        setConfig({ 'daemon.ca_cert': path.join(tmp, 'missing.crt'), 'daemon.ca_key': path.join(tmp, 'missing.key') });
        expect(() => new DaemonCertificateAuthority().sign('nonsense')).toThrow('The daemon sent an invalid certificate request.');
        expect(() => new DaemonCertificateAuthority().sign(daemonCsr())).toThrow('Daemon CA is not configured. Run npm run artisan -- daemon:ca init.');
        expect(() => new DaemonCertificateAuthority().certificate()).toThrow('Daemon CA is not configured. Run npm run artisan -- daemon:ca init.');
    });

    test('a CA certificate without its key', () => {
        setConfig({ 'daemon.ca_cert': path.join(fixtures, 'php-ca/ca.crt'), 'daemon.ca_key': path.join(tmp, 'missing.key') });
        expect(() => new DaemonCertificateAuthority().sign(daemonCsr())).toThrow('Daemon CA private key is unavailable.');
        fs.writeFileSync(path.join(tmp, 'garbage.key'), 'not a key');
        setConfig({ 'daemon.ca_key': path.join(tmp, 'garbage.key') });
        expect(() => new DaemonCertificateAuthority().sign(daemonCsr())).toThrow('Daemon CA private key is unavailable.');
    });

    test('a CSR whose signature does not match its key is not signed', () => {
        usePhpCa();
        expect(() => new DaemonCertificateAuthority().sign(fixture('csr-bad-signature.pem'))).toThrow('Could not sign the daemon certificate.');
        const other = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
        const mine = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
        const forged = toPem(buildCsr(commonNameOnly('pending'), other.privateKey, mine.publicKey), 'CERTIFICATE REQUEST');
        expect(() => new DaemonCertificateAuthority().sign(forged)).toThrow('Could not sign the daemon certificate.');
    });

    test('certificate() returns the CA PEM as stored', () => {
        usePhpCa();
        expect(new DaemonCertificateAuthority().certificate()).toBe(fixture('php-ca/ca.crt'));
    });
});

describe('the test CSR helper', () => {
    test('daemonCsr() makes a P-384 CSR that verifies', () => {
        const parsed = parseCsr(fromPem(daemonCsr(), 'CERTIFICATE REQUEST') as Buffer);
        expect(parsed.verified).toBe(true);
        expect(parsed.subject.equals(commonNameOnly('pending'))).toBe(true);
    });
});
