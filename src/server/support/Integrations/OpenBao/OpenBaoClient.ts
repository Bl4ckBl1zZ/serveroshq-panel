/**
 * App\Support\Integrations\OpenBao\OpenBaoClient: OpenBao's HTTP API
 * (openbao.org/docs/api), signed in with a token in X-Vault-Token, in a namespace when one
 * is given. The address is pinned for every request (PinnedAddress).
 */
import { ConnectionException, type PendingRequest, type Response } from '@/server/httpClient';
import { nowMs } from '@/server/laravel/clock';
import { IntegrationFailed } from '../IntegrationFailed';
import { asRecord } from '../php';
import { PinnedAddress } from '../PinnedAddress';
import { type Json, ProviderClient } from '../ProviderClient';

function strings(values: unknown): string[] {
    return (Array.isArray(values) ? values : values !== null && typeof values === 'object' ? Object.values(values) : []).filter((v): v is string => typeof v === 'string' && v !== '');
}

/** Whether a connection failed in the TLS handshake because of the certificate (the same signs ProxmoxClient reads). */
function untrusted(error: string): boolean {
    return /SSL certificate problem|self[- ]signed certificate|unable to get local issuer|certificate verify failed|no alternative certificate subject name|SSL: certificate subject name|cURL error (?:51|60)\b/i.test(error);
}

export type SecretMetadata = { version: number; created: string | null; readable: boolean; destroyed: boolean };

export class OpenBaoClient extends ProviderClient {
    /** How long a deploy waits for OpenBao, in seconds, once, before it's refused: see quick(). */
    static readonly QUICK_TIMEOUT = 5;
    static readonly HTTPS_ONLY = 'ServerOS connects to OpenBao only over https, and this address uses http. Use the https:// address OpenBao answers at, like https://bao.example.com:8200.';

    /** How long a deploy waits for OpenBao in all, in seconds, however many secrets it reads: see quick(). */
    static readonly DEADLINE = 20;

    /** Why the last connection failed, when it failed before any response (a certificate it doesn't trust). */
    private transportError: string | null = null;
    /** OpenBao's own words for the last failed response, null when its body had none. */
    private said: string | null = null;
    private pinned: Record<string, unknown> = {};
    /** What a quick() request may wait, in seconds: the timeout, or what's left of the deadline. */
    private wait: number = OpenBaoClient.QUICK_TIMEOUT;

    /** `sharedLookup` is the host's lookup, shared by the clients made from one quick(). */
    constructor(
        private readonly address: string,
        private readonly token: string = '',
        private readonly namespace: string | null = null,
        private readonly wrapTtl: number = 0,
        private readonly isQuick: boolean = false,
        private readonly deadline: number | null = null,
        private readonly sharedLookup: { options?: Record<string, unknown> } | null = null,
    ) {
        super();
    }

    /**
     * The same client, asking once with a short timeout. For a deploy being sent: an OpenBao
     * that takes the connection and never answers then holds the request for seconds, not
     * the minute three tries can take.
     *
     * Every call it and the clients made from it make (the sign-in, each wrapped read,
     * giving the token back) shares one deadline, `within` seconds from now: each waits at
     * most what's left of it, and none is made once it has passed. Many secrets then can't
     * hold the request for minutes, and the first token is still fresh when the job goes.
     *
     * The host is looked up once for all of them, before the first call, and every call is
     * pinned to that answer (PinnedAddress). No lookup is started once the deadline has
     * passed, and one that ends after it refuses the deploy before anything is sent.
     */
    quick(within: number = OpenBaoClient.DEADLINE): OpenBaoClient {
        return new OpenBaoClient(this.address, this.token, this.namespace, this.wrapTtl, true, OpenBaoClient.now() + within, {});
    }

    /** The address as it's kept, from what was typed (a /v1 on the end is dropped). */
    static normalise(url: string | null): string | null {
        return PinnedAddress.normalise(url, '#/v1$#');
    }

    /** Whether the server is set up and unsealed, and its version. It needs no token, and answers 200 when it's a standby, sealed or new. */
    async health(): Promise<Json> {
        return new OpenBaoClient(this.address).get('sys/health', { standbyok: 'true', perfstandbyok: 'true', sealedcode: 200, uninitcode: 200 });
    }

    /**
     * Swaps an AppRole's role ID and secret ID for a short-lived token, at the AppRole
     * mounted at auth/{path}. OpenBao answers a login it has no route for with 403
     * "permission denied", and a role ID or secret ID it doesn't accept with 400 "invalid
     * role or secret ID", so a 403 here is about the path, never the IDs. Another 400 is
     * shown in OpenBao's words when it gave some; one with no words is about the IDs, the
     * only thing the login sends. @throws IntegrationFailed
     */
    async login(roleId: string, secretId: string, path = 'approle'): Promise<{ token: string; policies: string[] }> {
        let auth: unknown;
        const bare = new OpenBaoClient(this.address, '', this.namespace, 0, this.isQuick, this.deadline, this.sharedLookup);
        try {
            auth = (await bare.post('auth/' + path + '/login', { role_id: roleId, secret_id: secretId })).auth ?? null;
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            const said = String(bare.said ?? '').toLowerCase();
            if (e.field !== null) throw e;
            if ([403, 404].includes(e.status ?? 0) || said.includes('missing client token')) {
                throw new IntegrationFailed(
                    this.t('OpenBao has no AppRole sign-in at auth/:path. Turn AppRole on there, or check the AppRole path and the namespace.', { path }),
                    IntegrationFailed.NOT_FOUND,
                    e.status,
                    'auth_mount',
                    this.t('OpenBao has no AppRole sign-in at that path. Turn AppRole on there, or check the AppRole path and the namespace.'),
                );
            }
            if (e.status === 400 && said !== '' && !/invalid (?:role|secret)/.test(said)) {
                throw new IntegrationFailed(this.t('OpenBao turned the sign-in down: :reason', { reason: e.message }), IntegrationFailed.CREDENTIALS, 400);
            }
            if (e.status === 400) {
                throw IntegrationFailed.hint(
                    this.t('OpenBao turned the role ID and secret ID down. Check both are copied in full and the secret ID hasn’t expired or run out of uses.'),
                    IntegrationFailed.CREDENTIALS,
                    400,
                );
            }
            throw e;
        }
        const a = asRecord(auth);
        const token = a.client_token ?? null;
        if (typeof token !== 'string' || token === '') {
            throw new IntegrationFailed(this.t('OpenBao didn’t give a token for that AppRole.'), IntegrationFailed.UNAVAILABLE);
        }

        return { token, policies: [...new Set([...strings(a.token_policies ?? []), ...strings(a.policies ?? [])])] };
    }

    /** What the token is: its policies and when it runs out. @throws IntegrationFailed */
    async lookup(): Promise<{ policies: string[]; expires: string | null }> {
        let data: unknown;
        try {
            data = (await this.get('auth/token/lookup-self')).data ?? [];
        } catch (e) {
            if (e instanceof IntegrationFailed && e.status === 403) {
                throw IntegrationFailed.hint(this.t('OpenBao turned the token down. Check it’s copied in full, hasn’t expired and has the default policy.'), IntegrationFailed.CREDENTIALS, 403);
            }
            throw e;
        }
        const d = asRecord(data);
        const expires = d.expire_time ?? null;

        return {
            policies: strings(d.policies ?? []),
            expires: typeof expires === 'string' && !Number.isNaN(Date.parse(expires)) ? expires : null,
        };
    }

    /** The mount a path is in, as this token sees it: its own path, its type and, for a key-value mount, its version. @throws IntegrationFailed */
    async mount(mount: string): Promise<{ path: string; type: string; version: number }> {
        const data = asRecord((await this.get('sys/internal/ui/mounts/' + mount)).data ?? []);
        const options = data.options !== null && typeof data.options === 'object' ? asRecord(data.options) : {};

        return {
            path: (typeof data.path === 'string' ? data.path : '').replace(/^\/+|\/+$/g, ''),
            type: typeof data.type === 'string' ? data.type : '',
            version: Math.trunc(Number(options.version ?? 1)) === 2 ? 2 : 1,
        };
    }

    /** Gives back a token login() made, so checks don't leave tokens behind. */
    async revokeSelf(): Promise<void> {
        try {
            await this.post('auth/token/revoke-self');
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
        }
    }

    withToken(token: string): OpenBaoClient {
        return new OpenBaoClient(this.address, token, this.namespace, 0, this.isQuick, this.deadline, this.sharedLookup);
    }

    /**
     * Reads a secret wrapped: OpenBao keeps the answer and gives a single-use token for it
     * that runs out after `ttl` seconds, so the values never come here. Whoever unwraps the
     * token gets them, once. Also says when it runs out, in Unix seconds (wrap_info's
     * creation_time plus its ttl), or null when OpenBao didn't say.
     *
     * `path` is the API path, like secret/data/shop. @throws IntegrationFailed
     */
    async wrapped(path: string, ttl: number, version: number | null = null): Promise<{ token: string; expires_at: number | null }> {
        const answer = await new OpenBaoClient(this.address, this.token, this.namespace, Math.max(1, ttl), this.isQuick, this.deadline, this.sharedLookup).get(path, version === null ? {} : { version });
        const info = answer.wrap_info;
        const token = info !== null && typeof info === 'object' ? (info as Json).token : null;
        // A proxy that drops X-Vault-Wrap-TTL gets the plain secret here instead: it's refused, never kept, logged or put in the message.
        if (typeof token !== 'string' || token === '') {
            throw new IntegrationFailed(this.t('OpenBao answered without a one-time token for the secret. Check nothing between ServerOS and OpenBao drops the X-Vault-Wrap-TTL header.'), IntegrationFailed.UNAVAILABLE);
        }
        const created = (info as Json).creation_time ?? null;
        const lasts = (info as Json).ttl ?? null;
        let expires: number | null = null;
        if (typeof created === 'string' && typeof lasts === 'number' && Number.isInteger(lasts) && lasts > 0) {
            // RFC 3339, with up to nine digits of a second: only whole seconds are needed.
            const ms = Date.parse(created.replace(/(\.\d{3})\d+/, '$1'));
            expires = Number.isNaN(ms) ? null : Math.floor(ms / 1000) + lasts;
        }

        return { token, expires_at: expires };
    }

    /** Version 0 means no such secret. A denied metadata request leaves the version unknown. */
    async metadata(path: string): Promise<SecretMetadata | null> {
        let data;
        try {
            data = asRecord((await this.get(path)).data);
        } catch (e) {
            if (e instanceof IntegrationFailed && e.field === null) {
                if (e.status === 403) return null;
                if (e.status === 404) return { version: 0, created: null, readable: false, destroyed: false };
            }
            throw e;
        }
        const version = data.current_version;
        if (typeof version !== 'number' || !Number.isInteger(version)) return null;
        const created = typeof data.created_time === 'string' && data.created_time !== '' ? data.created_time : null;
        if (version < 1) return { version: 0, created, readable: false, destroyed: false };
        const newest = asRecord(asRecord(data.versions)[version]);
        const deletion = newest.deletion_time;
        const deleted = typeof deletion === 'string' && deletion !== '' && !(Date.parse(deletion) > nowMs());
        const destroyed = newest.destroyed === true;

        return { version, created, readable: !deleted && !destroyed, destroyed };
    }

    protected baseUrl(): string {
        return this.address + '/v1';
    }

    protected providerName(): string {
        return 'OpenBao';
    }

    protected headers(): Record<string, string> {
        const headers: Record<string, string> = {
            'User-Agent': 'ServerOS',
            'X-Vault-Token': this.token,
            'X-Vault-Namespace': String(this.namespace ?? ''),
            'X-Vault-Wrap-TTL': this.wrapTtl > 0 ? String(this.wrapTtl) : '',
        };

        return Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== ''));
    }

    /** A namespace OpenBao doesn't have, which it answers on any route with 404 "namespace not found" before it looks at the token or the path. */
    protected override failure(response: Response): IntegrationFailed | null {
        this.said = this.providerMessage(response);
        if (response.status() === 404 && this.namespace !== null && String(this.providerMessage(response) ?? '').toLowerCase().includes('namespace not found')) {
            return new IntegrationFailed(
                this.t('OpenBao has no namespace :namespace. Check its path, or leave it empty for the root namespace.', { namespace: this.namespace }),
                IntegrationFailed.NOT_FOUND,
                404,
                'namespace',
                this.t('OpenBao has no namespace at that path. Check it, or leave it empty for the root namespace.'),
            );
        }

        return null;
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('errors.0');
        return typeof message === 'string' && message.trim() !== '' ? message.trim() : null;
    }

    protected override request(): PendingRequest {
        if (!this.isQuick) return super.request().withOptions(this.pinned);

        return super.request().withOptions(this.pinned).timeout(this.wait).connectTimeout(this.wait).retry(1, 0, null, false);
    }

    /** Seconds left before the deadline, to the millisecond, or QUICK_TIMEOUT when there's none. @throws IntegrationFailed once it has passed */
    private timeLeft(): number {
        if (this.deadline === null) return OpenBaoClient.QUICK_TIMEOUT;
        const left = Math.round((this.deadline - OpenBaoClient.now()) * 1000) / 1000;
        if (left <= 0) throw this.late();

        return left;
    }

    /**
     * PinnedAddress's options for the address, looked up once and kept for every client made
     * from the same quick() one, so a deploy waits on one lookup however many calls it makes.
     * @throws IntegrationFailed
     */
    private async pinnedOptions(): Promise<Record<string, unknown>> {
        if (this.sharedLookup === null) return PinnedAddress.options(this.address);
        this.sharedLookup.options ??= await PinnedAddress.options(this.address);

        return this.sharedLookup.options;
    }

    private late(): IntegrationFailed {
        return new IntegrationFailed(
            this.t('OpenBao took longer than :seconds seconds in all to answer for this deploy. Check it’s answering quickly, then deploy again.', { seconds: OpenBaoClient.DEADLINE }),
            IntegrationFailed.UNAVAILABLE,
        );
    }

    /** Now in Unix seconds, to the millisecond, from the app's clock so tests can move it. */
    private static now(): number {
        return nowMs() / 1000;
    }

    // A certificate problem is kept to be said in words, and not tried again: it won't fix itself in a second.
    protected override retryable(e: Error | null | undefined, method: string | null): boolean {
        if (e instanceof ConnectionException) {
            this.transportError = e.message;
            if (untrusted(e.message)) return false;
        }

        return super.retryable(e, method);
    }

    protected override async send(method: string, path: string, options: Record<string, unknown>): Promise<Json> {
        if (!/^https:\/\//i.test(this.address)) throw IntegrationFailed.hint(this.t(OpenBaoClient.HTTPS_ONLY), IntegrationFailed.INSECURE, null, 'url');
        try {
            if (this.isQuick) {
                // The deadline before the host is looked up, and again after: a slow lookup counts too.
                this.timeLeft();
                this.pinned = await this.pinnedOptions();
                this.wait = Math.min(OpenBaoClient.QUICK_TIMEOUT, this.timeLeft());
            } else {
                this.pinned = await PinnedAddress.options(this.address);
            }
            return await super.send(method, path, options);
        } catch (e) {
            // A call cut short by the deadline says so, not that OpenBao couldn't be reached.
            const late = (): boolean => e instanceof IntegrationFailed && e.reason === IntegrationFailed.UNAVAILABLE && e.status === null && this.deadline !== null && OpenBaoClient.now() >= this.deadline;
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.UNAVAILABLE && e.status === null && this.transportError !== null && untrusted(this.transportError)) {
                throw new IntegrationFailed(
                    this.t('ServerOS doesn’t trust the certificate at :host. Use an address whose certificate is from a public authority, like Let’s Encrypt, and names that host.', {
                        host: PinnedAddress.host(this.address),
                    }),
                    IntegrationFailed.INVALID,
                    null,
                    'url',
                    this.t('ServerOS doesn’t trust that address’s certificate. Use an address whose certificate is from a public authority, like Let’s Encrypt, and names that host.'),
                );
            }
            if (late()) throw this.late();
            throw e;
        } finally {
            this.transportError = null;
        }
    }
}
