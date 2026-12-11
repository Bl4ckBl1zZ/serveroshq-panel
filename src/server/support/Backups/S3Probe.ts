/**
 * App\Support\Backups\S3Probe (app/Support/Backups/S3Probe.php): checks an S3 bucket takes
 * uploads with a signed test PUT, sent to the address HostResolver vetted and never
 * following a redirect.
 *
 *   await S3Probe.make().check(settings)   // null when the upload went through, else why not
 */
import { ConnectionException, CURLOPT_RESOLVE, Http } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { hash } from '@/server/laravel/hmac';
import { rawurlencode } from '@/server/support/Integrations/cloud';
import { parseUrl } from '@/server/support/Integrations/php';
import { hostResolver } from '@/server/support/Monitors/HostResolver';
import { S3Bucket } from './S3Bucket';

export interface S3Settings {
    endpoint: string;
    region: string;
    bucket: string;
    access_key: string;
    secret_key: string;
    path_style: boolean;
    prefix: string;
}

const trimSlashes = (value: string): string => value.replace(/^\/+|\/+$/g, '');

/** gmdate('Ymd\THis\Z'). */
function gmdate(): string {
    return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

export class S3Probe {
    static readonly phpClass = 'App\\Support\\Backups\\S3Probe';

    /** app(S3Probe::class). */
    static make(): S3Probe {
        return app.make<S3Probe>(S3Probe.phpClass, () => new S3Probe());
    }

    async check(s: S3Settings): Promise<string | null> {
        const key = trimSlashes(s.prefix + '/.serveros-check');
        const body = 'ServerOS can write here.';
        const host = s.path_style ? s.endpoint : `${s.bucket}.${s.endpoint}`;
        const path = '/' + (s.path_style ? s.bucket + '/' : '') + key.split('/').map(rawurlencode).join('/');
        const headers = this.sign(s, host, path, body, gmdate());

        const parts = parseUrl(`https://${host}`);
        const name = String(parts?.host ?? '');
        const port = parts?.port ?? 443;
        const addresses = name === '' ? [] : await hostResolver().resolveOnLan(name);
        if (addresses.length === 0) {
            return `Couldn't reach ${s.endpoint}, or it points into a private network.`;
        }
        const ip = addresses[0].includes(':') ? `[${addresses[0]}]` : addresses[0];

        let response;
        try {
            response = await Http.withHeaders(headers)
                .withBody(body, 'text/plain')
                .timeout(15)
                .withOptions({ allow_redirects: false, curl: { [CURLOPT_RESOLVE]: [`${name}:${port}:${ip}`] } })
                .put(`https://${host}${path}`);
        } catch (e) {
            if (e instanceof ConnectionException) return `Couldn't reach ${s.endpoint}. Check the endpoint.`;
            throw e;
        }

        if (response.successful()) return null;

        return S3Bucket.explain(response, s.bucket);
    }

    sign(s: { region: string; access_key: string; secret_key: string }, host: string, path: string, body: string, timestamp: string): Record<string, string> {
        return S3Bucket.sign(s, 'PUT', host, path, {}, hash('sha256', body), timestamp);
    }
}
