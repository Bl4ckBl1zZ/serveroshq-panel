/**
 * tests/Feature/DaemonCaCommandTest.php
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { X509Certificate, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { pestTest } from '@tests/harness';
import { artisan } from '@/server/console/kernel';
import { setConfig } from '@/server/laravel/config';
import { TlsCertificates } from '@/server/support/Health/TlsCertificates';

let dir: string;

beforeEach(() => {
    dir = path.join(os.tmpdir(), 'serveros-ca-cmd-' + randomBytes(5).toString('hex'));
    fs.mkdirSync(dir, { mode: 0o755 });
    setConfig({ 'daemon.ca_cert': dir + '/ca.crt', 'daemon.ca_key': dir + '/ca.key' });
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** PHP's umask($mask): set it and return the previous one. */
function umask(mask?: number): number {
    if (mask === undefined) {
        const current = process.umask(0o022);
        process.umask(current);
        return current;
    }
    return process.umask(mask);
}

test('the CA key and the gateway key are only readable by their owner, and the umask is left alone', async () => {
    const previous = umask(0o022);

    try {
        await artisan('daemon:ca', { action: 'init' }).assertSuccessful();
        await artisan('daemon:ca', { action: 'issue-server', '--host': 'gateway.serveros.test', '--out': dir + '/gateway' }).assertSuccessful();

        expect(fs.statSync(dir + '/ca.key').mode & 0o777).toBe(0o600);
        expect(fs.statSync(dir + '/gateway/gateway.key').mode & 0o777).toBe(0o600);
        expect(umask()).toBe(0o022);
    } finally {
        umask(previous);
    }
});

test('a key is never written through a link planted where it goes', async () => {
    fs.symlinkSync(dir + '/stolen.key', dir + '/ca.key');

    await artisan('daemon:ca', { action: 'init' }).assertFailed();

    expect(fs.existsSync(dir + '/stolen.key')).toBe(false);
    expect(fs.existsSync(dir + '/ca.crt')).toBe(false);
});

pestTest(
    'the gateway’s certificate names an IP address as an IP entry and a hostname as a DNS one',
    {
        'an address': ['192.168.1.20', 'IP Address:192.168.1.20'],
        'a hostname': ['gateway.serveros.test', 'DNS:gateway.serveros.test'],
    },
    async (host: string, entry: string) => {
        await artisan('daemon:ca', { action: 'init' }).assertSuccessful();
        await artisan('daemon:ca', { action: 'issue-server', '--host': host, '--out': dir + '/gateway' }).assertSuccessful();

        const pem = fs.readFileSync(dir + '/gateway/gateway.crt');
        expect(new X509Certificate(pem).subjectAltName).toBe(entry);
        expect(TlsCertificates.matchesHost(pem, host)).toBe(true);
        expect(TlsCertificates.matchesHost(pem, 'other.serveros.test')).toBe(false);
    },
);
