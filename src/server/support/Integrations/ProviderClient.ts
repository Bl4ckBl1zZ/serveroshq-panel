/**
 * App\Support\Integrations\ProviderClient (app/Support/Integrations/ProviderClient.php):
 * the HTTP side of a provider: short timeouts, a few tries when the provider is busy
 * or down, and every failure turned into an IntegrationFailed whose message can be
 * shown as it is.
 *
 *   class SlackClient extends ProviderClient {
 *       protected baseUrl() { return 'https://slack.com/api'; }
 *       protected providerName() { return 'Slack'; }
 *       protected headers() { return { Authorization: 'Bearer ' + this.token }; }
 *   }
 *   await new SlackClient(token).get('auth.test');
 */
import { ConnectionException, Http, type PendingRequest, RequestException, type Response } from '@/server/httpClient';
import { time } from '@/server/laravel/clock';
import { __, type Replace } from '@/server/laravel/translator';
import { ltrim, rtrim } from '@/server/laravel/php';
import { IntegrationFailed } from './IntegrationFailed';
import { mbSubstr } from './php';

export type Json = Record<string, unknown>;

export abstract class ProviderClient {
    protected static readonly TIMEOUT: number = 15;
    protected static readonly CONNECT_TIMEOUT: number = 5;
    protected static readonly TRIES: number = 3;
    protected static readonly LONGEST_WAIT: number = 8;

    protected abstract baseUrl(): string;

    protected abstract providerName(): string;

    protected abstract headers(): Record<string, string>;

    /** The provider's own words for a failed response, when its body has them. */
    protected providerMessage(_response: Response): string | null {
        return null;
    }

    /** A provider-specific failure, before the generic ones by status. */
    protected failure(_response: Response): IntegrationFailed | null {
        return null;
    }

    private statics(): typeof ProviderClient {
        return this.constructor as typeof ProviderClient;
    }

    async get(path: string, query: Record<string, unknown> = {}): Promise<Json> {
        return this.send('GET', path, Object.keys(query).length === 0 ? {} : { query });
    }

    async post(path: string, body: Record<string, unknown> = {}): Promise<Json> {
        return this.send('POST', path, Object.keys(body).length === 0 ? {} : { json: body });
    }

    /** A list body for APIs that replace a whole collection at once (Discord's commands). */
    async put(path: string, body: Record<string, unknown> | unknown[] = {}): Promise<Json> {
        return this.send('PUT', path, { json: body });
    }

    async patch(path: string, body: Record<string, unknown> = {}): Promise<Json> {
        return this.send('PATCH', path, { json: body });
    }

    async delete(path: string): Promise<Json> {
        return this.send('DELETE', path, {});
    }

    /** @throws IntegrationFailed */
    protected async send(method: string, path: string, options: Record<string, unknown>): Promise<Json> {
        let response: Response;
        try {
            response = await this.request().send(method, ltrim(path, '/'), options);
        } catch (e) {
            if (e instanceof ConnectionException) {
                throw new IntegrationFailed(this.t(':provider couldn’t be reached. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE);
            }
            throw e;
        }

        if (response.failed()) {
            throw this.failure(response) ?? this.byStatus(response);
        }

        return this.decode(response);
    }

    /** A successful response's body as an array. JSON unless the API answers in something else. */
    protected decode(response: Response): Json {
        const json = response.json();
        return json !== null && typeof json === 'object' ? (json as Json) : {};
    }

    protected request(): PendingRequest {
        const statics = this.statics();
        return Http.baseUrl(rtrim(this.baseUrl(), '/') + '/')
            .withHeaders(this.headers())
            .acceptJson()
            .asJson()
            .timeout(statics.TIMEOUT)
            .connectTimeout(statics.CONNECT_TIMEOUT)
            .retry(
                statics.TRIES,
                (attempt: number, e: Error | null | undefined) => this.backoff(attempt, e),
                (e: Error | null | undefined, _request: PendingRequest, method?: string) => this.retryable(e, method ?? null),
                false,
            );
    }

    /**
     * A POST is tried again only when the provider turned it away unread, so nothing is made twice.
     * A response that isn't a 2xx isn't a failure either (a redirect when they were turned off), so e can be null.
     */
    protected retryable(e: Error | null | undefined, method: string | null): boolean {
        const idempotent = ['GET', 'HEAD', 'PUT', 'DELETE'].includes(String(method ?? '').toUpperCase());
        if (!(e instanceof RequestException)) {
            return idempotent && e instanceof ConnectionException;
        }
        const status = e.response.status();
        if (status === 429) {
            return this.retryAfter(e.response) <= this.statics().LONGEST_WAIT;
        }

        return idempotent && status >= 500;
    }

    protected backoff(attempt: number, e: Error | null | undefined): number {
        if (e instanceof RequestException && e.response.status() === 429) {
            return Math.max(1, this.retryAfter(e.response)) * 1000;
        }

        return 500 * 3 ** (attempt - 1);
    }

    protected retryAfter(response: Response): number {
        const after = response.header('Retry-After');
        if (isNumeric(after)) return Math.trunc(Number(after));
        const reset = response.header('RateLimit-Reset');
        if (isNumeric(reset)) return Math.max(0, Math.trunc(Number(reset)) - time());

        return 1;
    }

    private byStatus(response: Response): IntegrationFailed {
        const status = response.status();
        let said = this.providerMessage(response);
        said = said === null || said.trim() === '' ? null : sentence(said);

        if (status === 401) return new IntegrationFailed(this.t(':provider turned the token down. Check it’s copied in full and hasn’t been deleted.'), IntegrationFailed.CREDENTIALS, status);
        if (status === 403) return new IntegrationFailed(said ?? this.t(':provider says this token isn’t allowed to do that. Check its permissions.'), IntegrationFailed.PERMISSION, status);
        if (status === 404) return new IntegrationFailed(this.t(':provider can’t find it. It may have been deleted there.'), IntegrationFailed.NOT_FOUND, status);
        if (status === 409 || status === 423) return new IntegrationFailed(said ?? this.t(':provider is busy with something else on it. Try again in a minute.'), IntegrationFailed.CONFLICT, status);
        if (status === 429) return new IntegrationFailed(this.t(':provider is limiting requests from this account right now. Try again in a few minutes.'), IntegrationFailed.RATE_LIMITED, status);
        if (status >= 500) return new IntegrationFailed(this.t(':provider isn’t answering properly right now. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE, status);

        return new IntegrationFailed(said ?? this.t(':provider turned the request down.'), IntegrationFailed.INVALID, status);
    }

    protected t(text: string, replace: Replace = {}): string {
        return __(text, { provider: this.providerName(), ...replace });
    }
}

function isNumeric(value: string | null): value is string {
    return value !== null && value.trim() !== '' && Number.isFinite(Number(value));
}

function sentence(text: string): string {
    text = text.trim();
    text = mbSubstr(text, 0, 1).toUpperCase() + mbSubstr(text, 1);

    return /[.!?]$/u.test(text) ? text : text + '.';
}
