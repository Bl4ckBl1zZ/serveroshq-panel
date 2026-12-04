/**
 * Regenerates the TypeScript-made daemon CA fixtures that PHP then checks
 * (verify-php.sh). Run from next/ after generate-php.sh:
 *
 *   npx tsx tests/fixtures/daemon/generate-ts.ts
 *   port/oracle/run.sh bash next/tests/fixtures/daemon/verify-php.sh > tests/fixtures/daemon/oracle-verification.txt
 *
 * Writes:
 *   ts-ca/ca.crt, ts-ca/ca.key, ts-ca/gateway/*      the ported `daemon:ca init` / `issue-server`
 *   ts-signed-by-php-ca.crt (+ .serial)              csr-p384.pem signed by the port with php-ca/
 *   ts-signed-by-ts-ca.crt (+ .serial)               csr-p384.pem signed by the port with ts-ca/
 *   ts-signed-{p256,ed25519,rsa}.crt                  the other openssl CSRs, signed with php-ca/
 *   ts-signed-serial-ff.crt, ts-signed-serial-0a.crt  fixed serials ff.. (needs a 00 pad) and 000a.. (leading zero bytes)
 */
import fs from 'node:fs';
import path from 'node:path';
import { setConfig } from '@/server/laravel/config';
import { DaemonCertificateAuthority } from '@/server/support/DaemonCertificateAuthority';
import { runDaemonCa } from '../../Support/Daemon';

const dir = path.resolve(import.meta.dirname);
const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');
const write = (file: string, contents: string) => fs.writeFileSync(path.join(dir, file), contents);

async function main(): Promise<void> {
    fs.rmSync(path.join(dir, 'ts-ca'), { recursive: true, force: true });
    setConfig({ 'daemon.ca_cert': path.join(dir, 'ts-ca/ca.crt'), 'daemon.ca_key': path.join(dir, 'ts-ca/ca.key') });
    for (const input of [{ action: 'init' }, { action: 'issue-server', '--host': 'gateway.serveros.test', '--out': path.join(dir, 'ts-ca/gateway') }]) {
        const result = await runDaemonCa(input);
        process.stdout.write(result.output);
        if (result.exitCode !== 0) throw new Error(`daemon:ca ${input.action} failed`);
    }
    const ca = new DaemonCertificateAuthority();
    const tsSigned = ca.sign(read('csr-p384.pem'));
    write('ts-signed-by-ts-ca.crt', tsSigned.certificate);
    write('ts-signed-by-ts-ca.serial', tsSigned.serial);

    setConfig({ 'daemon.ca_cert': path.join(dir, 'php-ca/ca.crt'), 'daemon.ca_key': path.join(dir, 'php-ca/ca.key') });
    const phpSigned = ca.sign(read('csr-p384.pem'));
    write('ts-signed-by-php-ca.crt', phpSigned.certificate);
    write('ts-signed-by-php-ca.serial', phpSigned.serial);
    for (const kind of ['p256', 'ed25519', 'rsa']) write(`ts-signed-${kind}.crt`, ca.sign(read(`csr-${kind}.pem`)).certificate);
    write('ts-signed-serial-ff.crt', ca.sign(read('csr-p384.pem'), Buffer.from('ff'.repeat(16), 'hex')).certificate);
    write('ts-signed-serial-0a.crt', ca.sign(read('csr-p384.pem'), Buffer.from('000a' + '11'.repeat(14), 'hex')).certificate);
}

await main();
