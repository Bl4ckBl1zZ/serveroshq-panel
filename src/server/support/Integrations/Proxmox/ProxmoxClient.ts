/**
 * App\Support\Integrations\Proxmox\ProxmoxClient: the Proxmox VE API
 * (pve.proxmox.com/pve-docs/api-viewer) of one node or cluster, signed in with an API token.
 *
 * The address is resolved for every request and the connection pinned to that answer, so it
 * can't be pointed somewhere else between the check and the call. A private address is
 * refused unless this is a self-hosted panel with MONITORS_ALLOW_PRIVATE on, like monitors
 * and GitLab; link-local never works. Redirects aren't followed.
 *
 * Proxmox usually has a self-signed certificate. With a pinned SHA-256 fingerprint the
 * request goes to the checked address with the certificate checked against the pin during
 * the handshake, before the token is sent; without one the certificate must be trusted as usual.
 *
 *   await new ProxmoxClient('https://pve.example.com:8006', token, null).read('version');
 *
 * Deviation from PHP: the address is resolved in send() (HostResolver is async here), just
 * before the request is built, where PHP does it in request(). Same once-per-call lookup.
 */
import { ConnectionException, CURLOPT_RESOLVE, type PendingRequest, RequestException, type Response } from '@/server/httpClient';
import { config } from '@/server/laravel/config';
import { checkIp, filterIp } from '@/server/laravel/ip';
import { Edition } from '@/server/support/Edition';
import { hostResolver } from '@/server/support/Monitors/HostResolver';
import { IntegrationFailed } from '../IntegrationFailed';
import { parseUrl, truthy } from '../php';
import { type Json, ProviderClient } from '../ProviderClient';

const LINK_LOCAL = ['169.254.0.0/16', 'fe80::/10'];

/** Statuses worth another try: pveproxy's own "can't reach that node" ones, and a busy proxy in front. */
const RETRY = [502, 503, 504, 595, 596];

export class ProxmoxClient extends ProviderClient {
    static readonly PORT = 8006;

    private ip: string | null = null;

    private bareRequest = false;

    private transportError: string | null = null;

    constructor(
        private readonly address: string,
        private readonly token: string,
        private readonly pinned: string | null = null,
    ) {
        super();
    }

    /** The address as it's kept: https, a host and a port (8006 when none is given), nothing else. Null when it isn't one. */
    static normalise(url: string | null | undefined): string | null {
        let value = String(url ?? '').trim();
        if (value === '') return null;
        if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = 'https://' + value;
        const parts = parseUrl(value);
        if (
            parts === null ||
            (parts.scheme ?? '').toLowerCase() !== 'https' ||
            (parts.host ?? '') === '' ||
            parts.user !== undefined ||
            parts.pass !== undefined ||
            parts.query !== undefined ||
            parts.fragment !== undefined
        ) {
            return null;
        }
        const path = (parts.path ?? '').replace(/\/+$/, '');
        if (path !== '' && !/^\/api2\/json$/.test(path)) return null;
        const host = (parts.host ?? '').toLowerCase();
        if (!/^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*)$/.test(host)) return null;

        return `https://${host}:${parts.port ?? ProxmoxClient.PORT}`;
    }

    /** A SHA-256 fingerprint as 64 lowercase hex digits, from Proxmox's AB:CD:… form. Null when it isn't one. */
    static fingerprint(value: string | null | undefined): string | null {
        const hex = String(value ?? '')
            .trim()
            .replace(/^sha256\s*(?:fingerprint)?\s*[=:]?\s*/i, '')
            .replace(/[\s:]+/g, '')
            .toLowerCase();

        return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
    }

    /** "AB:CD:…", the way Proxmox shows it. */
    static showFingerprint(hex: string): string {
        return (hex.match(/.{1,2}/g) ?? ['']).join(':').toUpperCase();
    }

    /** The token as Proxmox's header wants it after "PVEAPIToken=": user@realm!tokenid=secret. Null when it isn't one. */
    static token(value: string | null | undefined): string | null {
        const token = String(value ?? '')
            .trim()
            .replace(/^PVEAPIToken[=\s]+/i, '');

        return /^[^\s@!=]+@[A-Za-z0-9._-]+![A-Za-z][A-Za-z0-9._-]*=[A-Za-z0-9-]{8,128}$/.test(token) ? token : null;
    }

    /** The token's id without its secret, like serveros@pve!panel. */
    static tokenId(token: string): string {
        const at = token.indexOf('=');
        return at === -1 ? token : token.slice(0, at);
    }

    static host(address: string): string {
        return parseUrl(address)?.host ?? '';
    }

    static port(address: string): number {
        return parseUrl(address)?.port ?? ProxmoxClient.PORT;
    }

    /** What a call returned, from Proxmox's {"data": …} envelope. */
    async read(path: string, query: Record<string, unknown> = {}): Promise<unknown> {
        return (await this.get(path, query)).data ?? null;
    }

    /** Proxmox answers changes with the task's UPID, or nothing. */
    async task(method: string, path: string, body: Record<string, unknown> = {}): Promise<string | null> {
        const answer = method === 'PUT' ? await this.put(path, body) : method === 'DELETE' ? await this.delete(path) : await this.post(path, body);
        const data = answer.data ?? null;

        return typeof data === 'string' && data.startsWith('UPID:') ? data : null;
    }

    override async post(path: string, body: Record<string, unknown> = {}): Promise<Json> {
        return Object.keys(body).length === 0 ? this.bare('POST', path) : super.post(path, body);
    }

    override async put(path: string, body: Record<string, unknown> | unknown[] = {}): Promise<Json> {
        return Object.keys(body).length === 0 ? this.bare('PUT', path) : super.put(path, body);
    }

    override async delete(path: string): Promise<Json> {
        return this.bare('DELETE', path);
    }

    /** The node a task runs on, from its UPID (UPID:node:pid:…). */
    static nodeOfTask(upid: string): string | null {
        const parts = upid.split(':');

        return parts[0] === 'UPID' && (parts[1] ?? '') !== '' ? parts[1] : null;
    }

    protected baseUrl(): string {
        if (this.pinned !== null && this.ip !== null) {
            const ip = this.ip.includes(':') ? `[${this.ip}]` : this.ip;

            return `https://${ip}:${ProxmoxClient.port(this.address)}/api2/json`;
        }

        return this.address + '/api2/json';
    }

    protected providerName(): string {
        return 'Proxmox';
    }

    protected headers(): Record<string, string> {
        const headers: Record<string, string> = { Authorization: 'PVEAPIToken=' + this.token, 'User-Agent': 'ServerOS' };

        return this.pinned === null ? headers : { ...headers, Host: this.hostHeader() };
    }

    protected override providerMessage(response: Response): string | null {
        const message = response.json('message');
        if (typeof message === 'string' && message.trim() !== '') return message.trim();
        const errors = response.json('errors');
        if (errors !== null && typeof errors === 'object' && Object.keys(errors).length > 0) {
            const lines = Array.isArray(errors) ? errors.map((line, i): [string | number, unknown] => [i, line]) : Object.entries(errors as Json);

            return lines
                .map(([key, line]) => (typeof line === 'string' ? (typeof key === 'string' && !/^(?:0|[1-9]\d*)$/.test(key) ? `${key}: ${line.trim()}` : line.trim()) : null))
                .filter((line) => truthy(line))
                .join(' ');
        }
        const reason = response.reason().trim();
        const standard: Record<number, string> = { 500: 'Internal Server Error', 400: 'Bad Request', 403: 'Forbidden', 401: 'Unauthorized', 404: 'Not Found' };

        return reason !== '' && reason !== (standard[response.status()] ?? null) ? reason : null;
    }

    protected override failure(response: Response): IntegrationFailed | null {
        const status = response.status();
        const said = this.providerMessage(response);
        if (status === 403) {
            return new IntegrationFailed(
                said === null
                    ? this.t('This token isn’t allowed to do that in Proxmox. Give it a role like PVEVMAdmin on /.')
                    : this.t('This token isn’t allowed to do that in Proxmox (:reason). Give it a role with that privilege, like PVEVMAdmin on /.', { reason: said.replace(/\.+$/, '') }),
                IntegrationFailed.PERMISSION,
                403,
            );
        }
        if (status === 595 || status === 596) {
            return new IntegrationFailed(this.t('Proxmox couldn’t reach the node for that. Check it’s online in the cluster.'), IntegrationFailed.UNAVAILABLE, status);
        }
        if ((status === 500 || status === 400) && said !== null) {
            const busy = /\b(?:is locked|can't lock|got timeout|already running|in progress)\b/i.test(said);

            return new IntegrationFailed(this.t('Proxmox said: :message', { message: finish(said) }), busy ? IntegrationFailed.CONFLICT : IntegrationFailed.INVALID, status);
        }

        return null;
    }

    protected override retryable(e: Error | null | undefined, method: string | null): boolean {
        if (e instanceof ConnectionException) {
            this.transportError = e.message;
            if (tlsProblem(e.message) !== null) return false;
        }
        if (e instanceof RequestException && e.response.status() >= 500 && !RETRY.includes(e.response.status())) return false;

        return super.retryable(e, method);
    }

    protected override async send(method: string, path: string, options: Record<string, unknown>): Promise<Json> {
        try {
            await this.resolve();
            return await super.send(method, path, options);
        } catch (e) {
            if (e instanceof IntegrationFailed) throw this.tlsFailure(e) ?? e;
            throw e;
        } finally {
            this.transportError = null;
        }
    }

    protected override request(): PendingRequest {
        const host = ProxmoxClient.host(this.address).replace(/^[[\]]+|[[\]]+$/g, '');
        const request = super.request();
        if (this.bareRequest) request.asForm();

        if (this.pinned !== null) {
            return request.withOptions({
                allow_redirects: false,
                verify: false,
                stream_context: { ssl: { peer_fingerprint: { sha256: this.pinned } } },
            });
        }

        const options: Record<string, unknown> = { allow_redirects: false };
        if (!filterIp(host) && this.ip !== null) {
            const ip = this.ip.includes(':') ? `[${this.ip}]` : this.ip;
            options.curl = { [CURLOPT_RESOLVE]: [`${host}:${ProxmoxClient.port(this.address)}:${ip}`] };
        }

        return request.withOptions(options);
    }

    /** PHP's first half of request(): the checked address every call is pinned to. */
    private async resolve(): Promise<void> {
        const host = ProxmoxClient.host(this.address).replace(/^[[\]]+|[[\]]+$/g, '');
        const addresses = await hostResolver().resolve(host);
        if (addresses.length === 0 || addresses.some((ip) => checkIp(ip, LINK_LOCAL))) {
            throw new IntegrationFailed(
                this.t('ServerOS can’t reach :host, or it points into a private network.', { host }) +
                    (Edition.selfHosted() && !config('monitors.allow_private') ? ' ' + this.t('To use a private address, set MONITORS_ALLOW_PRIVATE=true.') : ''),
                IntegrationFailed.INVALID,
                null,
                'url',
            );
        }
        this.ip = addresses[0];
    }

    // A connection that failed in the TLS handshake, said in words about the certificate, on the fingerprint field.
    private tlsFailure(e: IntegrationFailed): IntegrationFailed | null {
        const tls = e.reason === IntegrationFailed.UNAVAILABLE && this.transportError !== null ? tlsProblem(this.transportError) : null;
        const host = ProxmoxClient.host(this.address);
        if (tls === 'fingerprint') {
            return new IntegrationFailed(
                this.t('The certificate at :host doesn’t match the fingerprint you pinned. If you renewed it, connect again with the new fingerprint.', { host }),
                IntegrationFailed.INVALID,
                null,
                'fingerprint',
                this.t('The certificate there doesn’t match the fingerprint you pinned. If you renewed it, connect again with the new fingerprint.'),
            );
        }
        if (tls === 'untrusted') {
            return new IntegrationFailed(
                this.pinned === null
                    ? this.t('ServerOS doesn’t trust the certificate at :host. Proxmox makes its own, so pin it: paste its SHA-256 fingerprint from the node’s System › Certificates.', { host })
                    : this.t('The connection to :host couldn’t be secured. Check the address and port.', { host }),
                IntegrationFailed.INVALID,
                null,
                'fingerprint',
                this.pinned === null
                    ? this.t('ServerOS doesn’t trust that address’s certificate. Proxmox makes its own, so pin it: paste its SHA-256 fingerprint from the node’s System › Certificates.')
                    : null,
            );
        }

        return null;
    }

    private async bare(method: string, path: string): Promise<Json> {
        this.bareRequest = true;
        try {
            return await this.send(method, path, {});
        } finally {
            this.bareRequest = false;
        }
    }

    private hostHeader(): string {
        const host = ProxmoxClient.host(this.address);
        const port = ProxmoxClient.port(this.address);

        return port === 443 ? host : `${host}:${port}`;
    }
}

function tlsProblem(message: string): 'fingerprint' | 'untrusted' | null {
    if (message.includes('peer_fingerprint match failure')) return 'fingerprint';

    return /SSL certificate problem|self[- ]signed certificate|unable to get local issuer|certificate verify failed|no alternative certificate subject name|SSL: certificate subject name|cURL error (?:51|60)\b/i.test(message) ? 'untrusted' : null;
}

function finish(text: string): string {
    text = text.trim();

    return /[.!?]$/u.test(text) ? text : text + '.';
}
