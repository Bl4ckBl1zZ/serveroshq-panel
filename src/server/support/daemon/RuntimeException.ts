/**
 * PHP's RuntimeException, as the daemon support classes throw it
 * (DaemonGatewayClient, DaemonCertificateAuthority, the daemon:ca command).
 *
 *   throw new RuntimeException('The daemon gateway is unreachable.', { cause: e });   // `previous: $e`
 */
export class RuntimeException extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = 'RuntimeException';
    }
}
