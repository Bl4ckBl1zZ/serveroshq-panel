/**
 * App\Support\Integrations\Tailscale\TailscaleClient: the Tailscale API v2
 * (tailscale.com/api), with an API access token or an OAuth client (devices:core and
 * auth_keys scopes). An OAuth client's secret is swapped for an hour-long access token at
 * /oauth/token, kept encrypted in the cache until just before it runs out.
 */
import { ConnectionException, Http, type Response } from '@/server/httpClient';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { decryptString, encryptString } from '@/server/laravel/encrypter';
import { hashHmac } from '@/server/laravel/hmac';
import { rawurlencode } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { asList, mbSubstr } from '../php';
import { type Json, ProviderClient } from '../ProviderClient';

export interface TailscaleKey {
    id: string;
    key: string;
    expires: string | null;
}

export class TailscaleClient extends ProviderClient {
    static readonly URL = 'https://api.tailscale.com/api/v2';
    static readonly DEFAULT_TAILNET = '-';

    private accessTokenValue: string | null = null;

    constructor(
        private readonly token: string,
        private readonly tailnet: string = TailscaleClient.DEFAULT_TAILNET,
        private readonly clientId: string | null = null,
    ) {
        super();
    }

    oauth(): boolean {
        return this.clientId !== null && this.clientId !== '';
    }

    protected baseUrl(): string {
        return TailscaleClient.URL;
    }

    protected providerName(): string {
        return 'Tailscale';
    }

    protected headers(): Record<string, string> {
        return { Authorization: 'Bearer ' + (this.oauth() ? (this.accessTokenValue ?? '') : this.token) };
    }

    protected override async send(method: string, path: string, options: Record<string, unknown>): Promise<Json> {
        await this.accessToken();
        return super.send(method, path, options);
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('message');
        return typeof message === 'string' ? message : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        const said = String(this.providerMessage(response) ?? '').toLowerCase();
        const status = response.status();
        if (status === 400 && said.includes('tag')) {
            return new IntegrationFailed(
                this.t('Tailscale won’t make a key with those tags. Add each tag to tagOwners in your tailnet’s access controls, or change the tags ServerOS uses.'),
                IntegrationFailed.PERMISSION,
                400,
            );
        }
        if (status === 403) {
            return new IntegrationFailed(
                this.oauth()
                    ? this.t('Tailscale says this OAuth client isn’t allowed to do that. Give it the devices:core and auth_keys scopes, with the tags ServerOS uses.')
                    : this.t('Tailscale says this token isn’t allowed to do that. Make a new access token as an admin of the tailnet.'),
                IntegrationFailed.PERMISSION,
                403,
            );
        }
        if (status === 404 && said.includes('tailnet')) {
            return new IntegrationFailed(this.t('Tailscale can’t find that tailnet. Use - for the token’s own tailnet, or the name in Settings › General.'), IntegrationFailed.NOT_FOUND, 404);
        }

        return null;
    }

    /** Every device on the tailnet, with all fields. @throws IntegrationFailed */
    async devices(): Promise<Json[]> {
        const devices = asList((await this.get(this.tailnetPath('devices'), { fields: 'all' })).devices ?? []);
        return devices.filter((d): d is Json => d !== null && typeof d === 'object');
    }

    /** A one-off, pre-authorized key for one device, that runs out in minutes. @throws IntegrationFailed */
    async createKey(tags: string[], seconds: number, description: string): Promise<TailscaleKey> {
        const create: Json = { reusable: false, ephemeral: false, preauthorized: true };
        if (tags.length > 0) create.tags = tags;
        const body = await this.post(this.tailnetPath('keys'), {
            capabilities: { devices: { create } },
            expirySeconds: seconds,
            description: TailscaleClient.description(description),
        });
        const id = body.id ?? null;
        const key = body.key ?? null;
        if (typeof id !== 'string' || id === '' || typeof key !== 'string' || key === '') {
            throw new IntegrationFailed(this.t('Tailscale didn’t send a key back. Try again in a minute.'), IntegrationFailed.UNAVAILABLE);
        }

        return { id, key, expires: typeof body.expires === 'string' ? body.expires : null };
    }

    /** @throws IntegrationFailed */
    async deleteKey(id: string): Promise<void> {
        try {
            await this.delete(this.tailnetPath('keys/' + rawurlencode(id)));
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
        }
    }

    /** @throws IntegrationFailed */
    async deleteDevice(id: string): Promise<void> {
        try {
            await this.delete('device/' + rawurlencode(id));
        } catch (e) {
            if (!(e instanceof IntegrationFailed) || e.reason !== IntegrationFailed.NOT_FOUND) throw e;
        }
    }

    private tailnetPath(path: string): string {
        const tailnet = this.tailnet.trim() === '' ? TailscaleClient.DEFAULT_TAILNET : this.tailnet.trim();
        return 'tailnet/' + rawurlencode(tailnet) + '/' + path;
    }

    /** At most 50 letters, digits, spaces and hyphens, as the API asks. */
    static description(text: string): string {
        text = text.replace(/[^A-Za-z0-9 -]+/g, '-').replace(/\s+/g, ' ').trim();
        return mbSubstr(text === '' ? 'ServerOS' : text, 0, 50);
    }

    /** @throws IntegrationFailed */
    private async accessToken(): Promise<string> {
        if (!this.oauth()) return this.token;
        if (this.accessTokenValue !== null) return this.accessTokenValue;

        const key = 'integrations:tailscale:oauth:' + hashHmac('sha256', this.clientId + '\n' + this.token, String(config('app.key') ?? ''));
        const cached = await Cache.get<unknown>(key);
        if (typeof cached === 'string') {
            try {
                return (this.accessTokenValue = decryptString(cached));
            } catch {
                await Cache.forget(key);
            }
        }

        let response: Response;
        try {
            response = await Http.asForm()
                .acceptJson()
                .timeout(15)
                .connectTimeout(5)
                .post(TailscaleClient.URL + '/oauth/token', { client_id: this.clientId, client_secret: this.token, grant_type: 'client_credentials' });
        } catch (e) {
            if (e instanceof ConnectionException) {
                throw new IntegrationFailed(this.t(':provider couldn’t be reached. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE);
            }
            throw e;
        }

        const token = response.json('access_token');
        if (!response.successful() || typeof token !== 'string' || token === '') {
            if (response.status() >= 500) {
                throw new IntegrationFailed(this.t(':provider isn’t answering properly right now. Try again in a few minutes.'), IntegrationFailed.UNAVAILABLE, response.status());
            }
            throw IntegrationFailed.hint(
                this.t('Tailscale turned the OAuth client down. Check the client ID and secret are copied in full and the client hasn’t been deleted.'),
                IntegrationFailed.CREDENTIALS,
                response.status(),
            );
        }

        const seconds = Math.trunc(Number(response.json('expires_in') ?? 3600)) || 0;
        await Cache.put(key, encryptString(token), now().addSeconds(Math.max(60, seconds - 120)));

        return (this.accessTokenValue = token);
    }
}
