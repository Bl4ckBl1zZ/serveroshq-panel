/**
 * App\Support\Domains\Cloudflare (app/Support/Domains/Cloudflare.php): Cloudflare for SaaS
 * custom hostnames, which give workspaces' own domains a certificate on serveros.com.
 *
 *   Cloudflare.enabled()                 // token and zone set
 *   await cloudflare().create('ops.example.com')
 *
 * Errors are CloudflareException (a RuntimeException) with Cloudflare's message and the
 * HTTP status as `code`, like PHP's RuntimeException($message, $status).
 */
import { ConnectionException } from '@/server/httpClient/exceptions';
import { Http } from '@/server/httpClient';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { filled } from '@/server/support/Integrations/php';

const API = 'https://api.cloudflare.com/client/v4';

type Result = Record<string, unknown>;

export class CloudflareException extends RuntimeException {
    constructor(
        message: string,
        readonly code: number = 0,
    ) {
        super(message);
    }
}

export class Cloudflare {
    static readonly KEY = 'App\\Support\\Domains\\Cloudflare';

    static enabled(): boolean {
        return filled(config('services.cloudflare.token')) && filled(config('services.cloudflare.zone_id'));
    }

    static cnameTarget(): string {
        return String(config('services.cloudflare.cname_target') ?? '');
    }

    async create(hostname: string): Promise<Result> {
        return this.send('post', '/custom_hostnames', {
            hostname,
            ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } },
        });
    }

    async get(id: string): Promise<Result> {
        return this.send('get', '/custom_hostnames/' + encodeURIComponent(id));
    }

    async delete(id: string): Promise<void> {
        try {
            await this.send('delete', '/custom_hostnames/' + encodeURIComponent(id));
        } catch (e) {
            if (!(e instanceof CloudflareException) || e.code !== 404) throw e;
        }
    }

    async recheck(id: string): Promise<Result> {
        return this.send('patch', '/custom_hostnames/' + encodeURIComponent(id), {
            ssl: { method: 'http', type: 'dv', settings: { min_tls_version: '1.2' } },
        });
    }

    private async send(method: 'get' | 'post' | 'patch' | 'delete', path: string, body: Result = {}): Promise<Result> {
        if (!Cloudflare.enabled()) {
            throw new CloudflareException('Custom domains aren’t set up on this panel yet (CLOUDFLARE_API_TOKEN and CLOUDFLARE_ZONE_ID).');
        }

        const client = Http.baseUrl(API).withToken(String(config('services.cloudflare.token') ?? '')).acceptJson().timeout(15);
        const url = '/zones/' + String(config('services.cloudflare.zone_id') ?? '') + path;
        let response;
        try {
            const data = Object.keys(body).length === 0 ? undefined : body;
            response = method === 'get' ? await client.get(url) : await client[method](url, data);
        } catch (e) {
            if (e instanceof ConnectionException) {
                throw new CloudflareException('Couldn’t reach Cloudflare. Try again in a minute.');
            }
            throw e;
        }

        const json = response.json() as Result | null;
        if (!response.successful() || json?.success !== true) {
            const errors = Array.isArray(json?.errors) ? (json.errors as Result[]) : [];
            const message =
                errors
                    .map((error) => error?.message)
                    .filter((m) => typeof m === 'string' && m !== '')
                    .join(' ') || `Cloudflare answered HTTP ${response.status()}.`;

            throw new CloudflareException(message, response.status());
        }

        return json.result !== null && typeof json.result === 'object' && !Array.isArray(json.result) ? (json.result as Result) : {};
    }
}

/** app(Cloudflare::class). */
export function cloudflare(): Cloudflare {
    return app.make<Cloudflare>(Cloudflare.KEY, () => new Cloudflare());
}
