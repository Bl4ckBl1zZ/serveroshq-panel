/**
 * The daemon:ca command port (app/Console/Commands/DaemonCa.php): what it creates,
 * and each refusal with PHP's message.
 */
import { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { resetConfig, setConfig } from '@/server/laravel/config';
import { DaemonCertificateAuthority } from '@/server/support/DaemonCertificateAuthority';
import { certificateIssuer, certificateSubject, fromPem, phpRequestName } from '@/server/support/daemon/x509';
import { daemonCsr, runDaemonCa } from '@tests/Support/Daemon';

let dir: string;
const der = (file: string) => fromPem(fs.readFileSync(file, 'utf8'), 'CERTIFICATE') as Buffer;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'serveros-ca-unit-'));
    setConfig({ 'daemon.ca_cert': dir + '/private/ca.crt', 'daemon.ca_key': dir + '/private/ca.key' });
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    resetConfig();
});

describe('daemon:ca init', () => {
    test('creates a P-384 CA named as PHP names it, valid 3650 days, serial 0', async () => {
        const result = await runDaemonCa({ action: 'init' });
        expect(result.exitCode).toBe(0);
        expect(result.output).toBe(`Daemon CA created at ${dir}/private/ca.crt. Keep ${dir}/private/ca.key private and backed up.\n`);

        const ca = new X509Certificate(der(dir + '/private/ca.crt'));
        expect(ca.ca).toBe(true);
        expect(ca.subject).toBe('CN=ServerOS daemon CA\nC=AU\nST=Some-State\nO=Internet Widgits Pty Ltd');
        expect(certificateSubject(ca.raw).equals(phpRequestName('ServerOS daemon CA'))).toBe(true);
        expect(certificateIssuer(ca.raw).equals(certificateSubject(ca.raw))).toBe(true);
        expect(ca.serialNumber).toBe('0');
        expect(ca.verify(ca.publicKey)).toBe(true);
        expect(ca.publicKey.asymmetricKeyDetails?.namedCurve).toBe('secp384r1');
        expect((new Date(ca.validTo).getTime() - new Date(ca.validFrom).getTime()) / 86400000).toBe(3650);
        expect(fs.readFileSync(dir + '/private/ca.key', 'utf8')).toMatch(/^-----BEGIN PRIVATE KEY-----\n/);
        expect(fs.statSync(dir + '/private').mode & 0o777).toBe(0o700);
    });

    test('refuses to replace an existing CA', async () => {
        await runDaemonCa({ action: 'init' });
        const before = fs.readFileSync(dir + '/private/ca.crt', 'utf8');
        const result = await runDaemonCa({ action: 'init' });
        expect(result).toEqual({ exitCode: 1, output: 'CA files already exist; refusing to replace them.\n' });
        expect(fs.readFileSync(dir + '/private/ca.crt', 'utf8')).toBe(before);
    });

    test('the CA it makes signs daemon certificates', async () => {
        await runDaemonCa({ action: 'init' });
        const ca = new X509Certificate(der(dir + '/private/ca.crt'));
        const issued = new X509Certificate(fromPem(new DaemonCertificateAuthority().sign(daemonCsr()).certificate, 'CERTIFICATE') as Buffer);
        expect(issued.verify(ca.publicKey)).toBe(true);
    });

    test('an unknown action', async () => {
        expect(await runDaemonCa({ action: 'rotate' })).toEqual({ exitCode: 1, output: 'Use init or issue-server.\n' });
    });
});

describe('daemon:ca issue-server', () => {
    test('issues a gateway certificate for the host, and copies the CA next to it', async () => {
        await runDaemonCa({ action: 'init' });
        const result = await runDaemonCa({ action: 'issue-server', '--host': 'gateway.example.com', '--out': dir + '/gw' });
        expect(result).toEqual({ exitCode: 0, output: `Gateway certificate written to ${dir}/gw.\n` });

        const ca = new X509Certificate(der(dir + '/private/ca.crt'));
        const gateway = new X509Certificate(der(dir + '/gw/gateway.crt'));
        expect(gateway.verify(ca.publicKey)).toBe(true);
        expect(gateway.checkHost('gateway.example.com')).toBe('gateway.example.com');
        expect(gateway.subjectAltName).toBe('DNS:gateway.example.com');
        expect(gateway.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1']);
        expect(gateway.ca).toBe(false);
        expect(gateway.serialNumber).toMatch(/^[0-9A-F]+$/);
        expect(certificateIssuer(gateway.raw).equals(certificateSubject(ca.raw))).toBe(true);
        expect(certificateSubject(gateway.raw).equals(phpRequestName('gateway.example.com'))).toBe(true);
        expect((new Date(gateway.validTo).getTime() - new Date(gateway.validFrom).getTime()) / 86400000).toBe(365);
        expect(fs.readFileSync(dir + '/gw/ca.crt', 'utf8')).toBe(fs.readFileSync(dir + '/private/ca.crt', 'utf8'));
        expect(fs.statSync(dir + '/gw/gateway.key').mode & 0o777).toBe(0o600);
    });

    test('needs a host and a directory', async () => {
        const message = 'Provide --host=gateway.example.com and --out=/secure/directory.\n';
        expect(await runDaemonCa({ action: 'issue-server', '--out': dir })).toEqual({ exitCode: 1, output: message });
        expect(await runDaemonCa({ action: 'issue-server', '--host': 'gateway.example.com' })).toEqual({ exitCode: 1, output: message });
        expect(await runDaemonCa({ action: 'issue-server', '--host': '-bad host', '--out': dir })).toEqual({ exitCode: 1, output: message });
    });

    test('needs the CA first, and a readable key', async () => {
        expect(await runDaemonCa({ action: 'issue-server', '--host': 'gw.example.com', '--out': dir + '/gw' })).toEqual({ exitCode: 1, output: 'Run daemon:ca init first.\n' });
        await runDaemonCa({ action: 'init' });
        fs.chmodSync(dir + '/private/ca.key', 0o600);
        fs.writeFileSync(dir + '/private/ca.key', 'not a key');
        expect(await runDaemonCa({ action: 'issue-server', '--host': 'gw.example.com', '--out': dir + '/gw' })).toEqual({ exitCode: 1, output: 'The daemon CA private key is invalid.\n' });
    });

    test('refuses to replace gateway files', async () => {
        await runDaemonCa({ action: 'init' });
        await runDaemonCa({ action: 'issue-server', '--host': 'gw.example.com', '--out': dir + '/gw' });
        expect(await runDaemonCa({ action: 'issue-server', '--host': 'gw.example.com', '--out': dir + '/gw' })).toEqual({
            exitCode: 1,
            output: 'Gateway certificate files already exist; refusing to replace them.\n',
        });
    });
});
