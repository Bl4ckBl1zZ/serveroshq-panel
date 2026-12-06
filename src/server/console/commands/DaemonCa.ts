/**
 * app/Console/Commands/DaemonCa.php: `daemon:ca init` creates the daemon CA,
 * `daemon:ca issue-server --host= --out=` issues the gateway's TLS certificate.
 *
 *   php artisan daemon:ca init
 *   php artisan daemon:ca issue-server --host=gateway.example.com --out=/secure/dir
 *
 * CA: P-384 key, 3650 days, serial 0, basicConstraints critical CA:TRUE, keyUsage
 * critical keyCertSign+cRLSign. Gateway: P-384 key, 365 days, random 16-byte serial,
 * critical CA:FALSE, critical digitalSignature, serverAuth, SAN DNS:<host> (IP:<host> for an
 * address, upstream ced9e11d). Both
 * signed ecdsa-with-SHA256, names as openssl_csr_new makes them (see daemon/x509.ts).
 * Keys are PKCS#8 PEM ("BEGIN PRIVATE KEY", as PHP's openssl_pkey_export writes),
 * created 0600 with O_EXCL and never through a symlink; the process umask is restored.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Command, type CommandContext } from '@/server/console/Command';
import { config } from '@/server/laravel/config';
import { readCertificate, readPrivateKey } from '@/server/support/DaemonCertificateAuthority';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { KEY_USAGE, OID, basicConstraints, buildCertificate, certificateSubject, extendedKeyUsage, fromPem, isIpAddress, keyUsage, phpRequestName, subjectAltNameDns, subjectAltNameIp, toPem } from '@/server/support/daemon/x509';

export const signature = 'daemon:ca {action : init or issue-server} {--host=} {--out=}';

export const description = 'Create the daemon CA or issue a gateway TLS certificate';

export async function handle(cmd: CommandContext): Promise<number> {
    try {
        switch (cmd.argument('action')) {
            case 'init':
                init(cmd);
                break;
            case 'issue-server':
                issueServer(cmd);
                break;
            default:
                throw new RuntimeException('Use init or issue-server.');
        }
    } catch (e) {
        if (e instanceof RuntimeException) {
            cmd.error(e.message);
            return Command.FAILURE;
        }
        throw e;
    }
    return Command.SUCCESS;
}

function newKey() {
    return generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
}

function init(cmd: CommandContext): void {
    const certPath = String(config('daemon.ca_cert'));
    const keyPath = String(config('daemon.ca_key'));
    if (fs.existsSync(certPath) || fs.existsSync(keyPath)) {
        throw new RuntimeException('CA files already exist; refusing to replace them.');
    }

    ensureDirectory(path.dirname(keyPath));
    ensureDirectory(path.dirname(certPath));

    const { privateKey, publicKey } = newKey();
    const subject = phpRequestName('ServerOS daemon CA');
    let certPem: string;
    let keyPem: string;
    try {
        const der = buildCertificate({
            serial: Buffer.from([0]),
            issuer: subject,
            subject,
            publicKey: publicKey.export({ type: 'spki', format: 'der' }),
            days: 3650,
            extensions: [basicConstraints(true), keyUsage(KEY_USAGE.keyCertSign, KEY_USAGE.cRLSign)],
            signingKey: privateKey,
        });
        certPem = toPem(der, 'CERTIFICATE');
        keyPem = String(privateKey.export({ type: 'pkcs8', format: 'pem' }));
    } catch (e) {
        throw new RuntimeException('Could not generate the daemon CA.', { cause: e });
    }
    writeSecret(keyPath, keyPem);
    fs.writeFileSync(certPath, certPem);
    cmd.info(`Daemon CA created at ${certPath}. Keep ${keyPath} private and backed up.`);
}

function issueServer(cmd: CommandContext): void {
    const host = cmd.option('host');
    const out = cmd.option('out');
    if (typeof host !== 'string' || !/^[a-z0-9][a-z0-9.-]+$/i.test(host) || typeof out !== 'string' || out === '') {
        throw new RuntimeException('Provide --host=gateway.example.com and --out=/secure/directory.');
    }
    if (fs.existsSync(out + '/gateway.key') || fs.existsSync(out + '/gateway.crt')) {
        throw new RuntimeException('Gateway certificate files already exist; refusing to replace them.');
    }

    const caKeyPath = String(config('daemon.ca_key'));
    const caCertPath = String(config('daemon.ca_cert'));
    let caKeyPem: string | null = null;
    try {
        caKeyPem = fs.readFileSync(caKeyPath, 'utf8');
    } catch {
        caKeyPem = null;
    }
    if (caKeyPem === null) throw new RuntimeException('Run daemon:ca init first.');
    // PHP reads the certificate without @: a missing file is an ErrorException, not a RuntimeException.
    let caCert: string;
    try {
        caCert = fs.readFileSync(caCertPath, 'utf8');
    } catch {
        throw new Error(`file_get_contents(${caCertPath}): Failed to open stream: No such file or directory`);
    }
    const caKey = readPrivateKey(caKeyPem);
    if (caKey === null) throw new RuntimeException('The daemon CA private key is invalid.');

    ensureDirectory(out);
    // Machines check an address against an IP entry, never a DNS one.
    const name = isIpAddress(host) ? subjectAltNameIp(host) : subjectAltNameDns(host);
    const { privateKey, publicKey } = newKey();
    let certPem: string;
    let keyPem: string;
    try {
        const caDer = readCertificate(caCert) === null ? null : fromPem(caCert, 'CERTIFICATE');
        if (caDer === null) throw new Error('unreadable CA certificate');
        const der = buildCertificate({
            serial: randomBytes(16),
            issuer: certificateSubject(caDer),
            subject: phpRequestName(host),
            publicKey: publicKey.export({ type: 'spki', format: 'der' }),
            days: 365,
            extensions: [basicConstraints(false), keyUsage(KEY_USAGE.digitalSignature), extendedKeyUsage(OID.serverAuth), name],
            signingKey: caKey,
        });
        certPem = toPem(der, 'CERTIFICATE');
        keyPem = String(privateKey.export({ type: 'pkcs8', format: 'pem' }));
    } catch (e) {
        throw new RuntimeException('Could not issue the gateway certificate.', { cause: e });
    }
    writeSecret(out + '/gateway.key', keyPem);
    fs.writeFileSync(out + '/gateway.crt', certPem);
    fs.writeFileSync(out + '/ca.crt', caCert);
    cmd.info(`Gateway certificate written to ${out}.`);
}

/** Create the file 0600 with O_EXCL (never over anything there, never through a link). */
function writeSecret(file: string, contents: string): void {
    const umask = process.umask(0o077);
    try {
        let isLink = false;
        try {
            isLink = fs.lstatSync(file).isSymbolicLink();
        } catch {
            isLink = false;
        }
        let fd: number | null = null;
        if (!isLink) {
            try {
                fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
            } catch {
                fd = null;
            }
        }
        if (fd === null) {
            throw new RuntimeException(`Could not create ${file}; refusing to write a key over anything already there.`);
        }
        try {
            fs.fchmodSync(fd, 0o600);
            const written = fs.writeSync(fd, contents);
            if (written !== Buffer.byteLength(contents)) throw new RuntimeException(`Could not write ${file}.`);
        } finally {
            fs.closeSync(fd);
        }
    } finally {
        process.umask(umask);
    }
}

function ensureDirectory(dir: string): void {
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) return;
    try {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    } catch {
        throw new RuntimeException(`Could not create ${dir}.`);
    }
}
