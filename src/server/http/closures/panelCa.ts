/**
 * routes/web.php: `GET panel-ca.crt` (daemon.panel-ca, upstream ced9e11d), the CA behind the
 * panel's own certificate (support/PanelCa.ts). The install command checks it against its
 * SHA-256 before trusting it.
 */
import { HttpException, response } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';
import { PanelCa } from '@/server/support/PanelCa';

export const routeKey = 'daemon.panel-ca';

export const handler: Handler = () => {
    const pem = PanelCa.pem();
    if (pem === null) throw new HttpException(404);

    return response(pem, 200, { 'Content-Type': 'application/x-x509-ca-cert', 'X-Content-Type-Options': 'nosniff' });
};
