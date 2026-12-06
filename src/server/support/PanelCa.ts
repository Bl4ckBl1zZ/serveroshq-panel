/**
 * App\Support\PanelCa (app/Support/PanelCa.php, upstream ced9e11d): the CA behind the panel's
 * own HTTPS certificate, when it isn't a public one (DAEMON_PANEL_CA): a self-hosted panel on a
 * home network, with Caddy's local_certs. It's served at /panel-ca.crt, and the install command
 * checks it against its SHA-256 before anything trusts it.
 */
import fs from 'node:fs';
import { config } from '@/server/laravel/config';
import { filled } from '@/server/support/Integrations/php';

const CERTIFICATE = /-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----/g;

export const PanelCa = {
    configured(): boolean {
        return filled(config('daemon.panel_ca'));
    },

    /** The CA's certificates, never anything else in the file, or null when there isn't one (or it isn't written yet). */
    pem(): string | null {
        const path = config<unknown>('daemon.panel_ca');
        let file: string | null = null;
        if (typeof path === 'string' && path !== '') {
            try {
                file = fs.statSync(path).isFile() ? fs.readFileSync(path, 'latin1') : null;
            } catch {
                file = null;
            }
        }
        const blocks = file === null ? [] : (file.match(CERTIFICATE) ?? []);
        if (blocks.length === 0) return null;

        return blocks.join('\n') + '\n';
    },
};
