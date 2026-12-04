/**
 * Test helpers for the daemon side of the panel.
 *
 *   daemonCsr()                  // PHP tests' daemonCsr(): a fresh P-384 key's CSR, CN=pending
 *   x509Parse(pem).serialNumberHex   // the bits of openssl_x509_parse() tests read
 *   await runDaemonCa({ action: 'init' })   // the daemon:ca command, without the artisan registry
 */
import { X509Certificate, generateKeyPairSync } from 'node:crypto';
import { BufferedOutput, CommandContext, parseInput, parseSignature, type CommandInput } from '@/server/console/Command';
import * as DaemonCa from '@/server/console/commands/DaemonCa';
import { buildCsr, commonNameOnly, fromPem, toPem } from '@/server/support/daemon/x509';

/**
 * openssl_csr_new(['commonName' => $cn], openssl_pkey_new(EC secp384r1)) exported as PEM.
 * (The PHP CSR also carries openssl.cnf's default C/ST/O; nothing reads them.)
 */
export function daemonCsr(commonName = 'pending', namedCurve = 'secp384r1'): string {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve });
    return toPem(buildCsr(commonNameOnly(commonName), privateKey, publicKey), 'CERTIFICATE REQUEST');
}

/** The fields of openssl_x509_parse() the tests use. */
export function x509Parse(pem: string): { serialNumberHex: string; subject: string; issuer: string; validFrom: Date; validTo: Date } {
    const cert = new X509Certificate(fromPem(pem, 'CERTIFICATE') as Buffer);
    return { serialNumberHex: cert.serialNumber, subject: cert.subject, issuer: cert.issuer, validFrom: new Date(cert.validFrom), validTo: new Date(cert.validTo) };
}

/** Run the daemon:ca command module directly (exit code and output). */
export async function runDaemonCa(input: CommandInput): Promise<{ exitCode: number; output: string }> {
    const parsed = parseInput(parseSignature(DaemonCa.signature), input);
    const output = new BufferedOutput(null, false);
    const ctx = new CommandContext({ name: 'daemon:ca', input: parsed, output });
    const exitCode = await DaemonCa.handle(ctx);
    return { exitCode, output: output.contents() };
}
