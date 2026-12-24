/**
 * App\Support\Integrations\OVHcloud\OVHcloudClient: the OVHcloud API v1 (api.ovh.com).
 * Every call is signed with the application secret and consumer key: "$1$" + SHA1 of the
 * secret, consumer key, method, full URL, body and timestamp joined with "+", on
 * OVHcloud's clock (from /auth/time). The signature is made from the request exactly as
 * it's sent, so the body and query are never encoded twice.
 *
 *   await new OVHcloudClient('ovh-eu', appKey, appSecret, consumerKey).get('me');
 */
import { createHash } from 'node:crypto';
import { ConnectionException, Http, type PendingRequest, type Response } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now, time } from '@/server/laravel/clock';
import { rtrim } from '@/server/laravel/php';
import { IntegrationFailed } from '../IntegrationFailed';
import { type Json, ProviderClient } from '../ProviderClient';

const CLOCK_MINUTES = 60;

export class OVHcloudClient extends ProviderClient {
    static readonly ENDPOINTS: Record<string, string> = {
        'ovh-eu': 'https://eu.api.ovh.com/1.0',
        'ovh-ca': 'https://ca.api.ovh.com/1.0',
        'ovh-us': 'https://api.us.ovhcloud.com/1.0',
    };

    /** failure() saw OVHcloud say the clock was off: send() forgets the cached delta before it throws. */
    private clockOff = false;

    /** Seconds between OVHcloud's clock and this one, for the request being sent. */
    private delta = 0;

    constructor(
        private readonly endpoint: string,
        private readonly applicationKey: string,
        private readonly applicationSecret: string,
        private readonly consumerKey: string,
        private readonly signed = true,
    ) {
        super();
    }

    /** The same API without keys, for the calls OVHcloud answers for anyone (its catalogue). */
    anonymous(): OVHcloudClient {
        return new OVHcloudClient(this.endpoint, '', '', '', false);
    }

    static signature(secret: string, consumerKey: string, method: string, url: string, body: string, timestamp: number): string {
        return '$1$' + createHash('sha1').update([secret, consumerKey, method.toUpperCase(), url, body, String(timestamp)].join('+'), 'utf8').digest('hex');
    }

    static url(endpoint: string): string {
        return OVHcloudClient.ENDPOINTS[endpoint] ?? OVHcloudClient.ENDPOINTS['ovh-eu'];
    }

    protected baseUrl(): string {
        return OVHcloudClient.url(this.endpoint);
    }

    protected providerName(): string {
        return 'OVHcloud';
    }

    protected headers(): Record<string, string> {
        return this.signed ? { 'X-Ovh-Application': this.applicationKey, 'X-Ovh-Consumer': this.consumerKey } : {};
    }

    /** OVHcloud's answers can be JSON lists as well as objects; they come back as decoded. */
    async list(path: string, query: Record<string, unknown> = {}): Promise<unknown[]> {
        const body: unknown = await this.get(path, query);
        if (Array.isArray(body)) return body;

        return body !== null && typeof body === 'object' ? Object.values(body as Json) : [];
    }

    protected override decode(response: Response): Json {
        const json = response.json();
        return json !== null && typeof json === 'object' ? (json as Json) : {};
    }

    protected override async send(method: string, path: string, options: Record<string, unknown>): Promise<Json> {
        // PHP reads the clock inside request(); it's async here, so it's read just before.
        this.delta = this.signed ? await this.clockDelta() : 0;
        try {
            return await super.send(method, path, options);
        } catch (e) {
            if (this.clockOff) {
                this.clockOff = false;
                await Cache.forget(this.clockKey());
            }
            throw e;
        }
    }

    protected override request(): PendingRequest {
        const request = super.request();
        if (!this.signed) return request;
        const delta = this.delta;

        return request.withRequestMiddleware((outgoing) => {
            const timestamp = time() + delta;
            const body = outgoing.getBody();

            return outgoing
                .withHeader('X-Ovh-Timestamp', String(timestamp))
                .withHeader('X-Ovh-Signature', OVHcloudClient.signature(this.applicationSecret, this.consumerKey, outgoing.method(), outgoing.url(), body, timestamp));
        });
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('message');
        return typeof message === 'string' ? message : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        const errorCode = response.json('errorCode');
        const code = typeof errorCode === 'string' ? errorCode : '';
        const said = (this.providerMessage(response) ?? '').toLowerCase();
        const status = response.status();

        if (code === 'QUERY_TIME_OUT' || said.includes('query out of time')) {
            this.clockOff = true;

            return new IntegrationFailed(this.t('OVHcloud says the request’s clock was off. Try again.'), IntegrationFailed.UNAVAILABLE, status);
        }

        const refused = [400, 401, 403].includes(status);
        if (code === 'INVALID_SIGNATURE' || (refused && said.includes('invalid signature'))) {
            return IntegrationFailed.hint(this.t('OVHcloud turned the application secret down. Check it’s copied in full.'), IntegrationFailed.CREDENTIALS, status, 'application_secret');
        }
        if (code === 'INVALID_KEY' || (refused && said.includes('application key'))) {
            return IntegrationFailed.hint(
                this.t('OVHcloud doesn’t know this application key. Check it’s copied in full and that the region is where you made it.'),
                IntegrationFailed.CREDENTIALS,
                status,
                'application_key',
            );
        }
        if (code === 'INVALID_CREDENTIAL' || code === 'NOT_CREDENTIAL' || (refused && said.includes('credential'))) {
            return IntegrationFailed.hint(
                this.t('OVHcloud turned the consumer key down. It may have expired or been revoked. Make new keys and connect again.'),
                IntegrationFailed.CREDENTIALS,
                status,
                'consumer_key',
            );
        }
        if (code === 'NOT_GRANTED_CALL' || (refused && said.includes('not been granted'))) {
            return IntegrationFailed.hint(this.t('These keys aren’t allowed to do that. Make new keys from the link in the connect form, which asks for what ServerOS needs.'), IntegrationFailed.PERMISSION, status);
        }
        if (status === 401) return new IntegrationFailed(this.t('OVHcloud turned the keys down. Check all three are copied in full.'), IntegrationFailed.CREDENTIALS, status);

        return null;
    }

    /** Seconds between OVHcloud's clock and this one, which every signature uses. */
    private async clockDelta(): Promise<number> {
        const statics = this.constructor as unknown as { TIMEOUT: number; CONNECT_TIMEOUT: number };
        const delta = await Cache.remember<number>(this.clockKey(), now().addMinutes(CLOCK_MINUTES), async () => {
            let response: Response;
            try {
                response = await Http.baseUrl(rtrim(this.baseUrl(), '/') + '/')
                    .acceptJson()
                    .timeout(statics.TIMEOUT)
                    .connectTimeout(statics.CONNECT_TIMEOUT)
                    .get('auth/time');
            } catch (e) {
                if (e instanceof ConnectionException) {
                    throw new IntegrationFailed(this.t(':provider couldn’t be reached. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE);
                }
                throw e;
            }
            const stamp = response.body().trim();
            if (!response.successful() || !/^\d+$/.test(stamp)) {
                throw new IntegrationFailed(this.t(':provider isn’t answering properly right now. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE, response.status());
            }

            return Number(stamp) - time();
        });

        return Math.trunc(Number(delta));
    }

    private clockKey(): string {
        return 'integrations:ovhcloud:clock:' + this.endpoint;
    }
}
