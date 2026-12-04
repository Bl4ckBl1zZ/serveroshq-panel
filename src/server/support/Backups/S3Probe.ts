/**
 * App\Support\Backups\S3Probe (app/Support/Backups/S3Probe.php): checks an S3 bucket takes
 * uploads with a signed test PUT, sent to the address HostResolver vetted and never
 * following a redirect.
 *
 *   await S3Probe.make().check(settings)   // null when the upload went through, else why not
 */
import { ConnectionException, CURLOPT_RESOLVE, Http } from '@/server/httpClient';
import { app } from '@/server/laravel/container';
import { hash, hashHmac } from '@/server/laravel/hmac';
import { rawurlencode } from '@/server/support/Integrations/cloud';
import { parseUrl } from '@/server/support/Integrations/php';
import { hostResolver } from '@/server/support/Monitors/HostResolver';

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

        const match = /<Code>([A-Za-z]{1,64})<\/Code>/.exec(response.body());
        const code = match ? match[1] : null;

        switch (code) {
            case 'NoSuchBucket':
                return `There's no bucket called ${s.bucket} there.`;
            case 'InvalidAccessKeyId':
            case 'SignatureDoesNotMatch':
                return 'Those keys were turned down. Check the access key and secret.';
            case 'AccessDenied':
                return `The keys can't write to ${s.bucket}.`;
            case 'AuthorizationHeaderMalformed':
            case 'IllegalLocationConstraintException':
                return 'The region looks wrong for this bucket.';
            default:
                return `The storage answered HTTP ${response.status()}` + (code ? ` (${code})` : '') + '.';
        }
    }

    sign(s: { region: string; access_key: string; secret_key: string }, host: string, path: string, body: string, timestamp: string): Record<string, string> {
        const date = timestamp.slice(0, 8);
        const bodyHash = hash('sha256', body);
        const canonical = `PUT\n${path}\n\nhost:${host}\nx-amz-content-sha256:${bodyHash}\nx-amz-date:${timestamp}\n\nhost;x-amz-content-sha256;x-amz-date\n${bodyHash}`;
        const scope = `${date}/${s.region}/s3/aws4_request`;
        const toSign = `AWS4-HMAC-SHA256\n${timestamp}\n${scope}\n` + hash('sha256', canonical);

        let key = hashHmac('sha256', date, 'AWS4' + s.secret_key, true);
        key = hashHmac('sha256', s.region, key, true);
        key = hashHmac('sha256', 's3', key, true);
        key = hashHmac('sha256', 'aws4_request', key, true);

        return {
            'x-amz-date': timestamp,
            'x-amz-content-sha256': bodyHash,
            Authorization: `AWS4-HMAC-SHA256 Credential=${s.access_key}/${scope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=` + hashHmac('sha256', toSign, key),
        };
    }
}
