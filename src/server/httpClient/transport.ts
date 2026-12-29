/**
 * The real network handler behind the Http facade (Guzzle's CurlHandler), on node:http
 * and node:https rather than fetch, because the app relies on options fetch can't
 * honour: pinning a host to an address it resolved itself (CURLOPT_RESOLVE, the SSRF
 * guard of PinnedAddress, monitors, registries...), `verify` (off or a CA bundle path),
 * a pinned peer certificate fingerprint (`stream_context.ssl.peer_fingerprint`),
 * `progress` (size caps while downloading), `stream` and `sink`.
 *
 * Failures become ConnectionException with curl's wording ("cURL error 28: ..."),
 * because app code matches on those codes (MonitorProbe, OpenBao, Proxmox).
 *
 * Proxies, as Guzzle and curl take them: the `proxy` option (a URL, or { http, https, no }),
 * else HTTPS_PROXY / https_proxy for https URLs and HTTP_PROXY / http_proxy for http URLs
 * (ALL_PROXY as the fallback), minus the hosts in NO_PROXY / no_proxy. HTTPS goes through a
 * CONNECT tunnel, so TLS is still checked end to end. A pinned address (CURLOPT_RESOLVE) is
 * kept through the proxy: the tunnel or the request line names the pinned address, so the
 * proxy can't be used to reach another one.
 */
import net from 'node:net';
import tls from 'node:tls';
import { createWriteStream, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { PassThrough, type Readable } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import zlib from 'node:zlib';
import { ConnectionException } from './exceptions';
import type { HeaderList } from './message';
import { parseUri } from './message';
import type { Request } from './Request';
import type { RawResponse } from './Response';

/** PHP's CURLOPT_RESOLVE constant: `withOptions({ curl: { [CURLOPT_RESOLVE]: ['host:443:1.2.3.4'] } })`. */
export const CURLOPT_RESOLVE = 10203;

const SEE = '(see https://curl.haxx.se/libcurl/c/libcurl-errors.html)';

export interface TransportOptions {
    timeout?: number;
    connect_timeout?: number;
    verify?: boolean | string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    curl?: Record<string | number, any>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    stream_context?: { ssl?: { peer_fingerprint?: string | { sha256?: string; [k: string]: any }; [k: string]: any } };
    progress?: (downloadTotal: number, downloaded: number, uploadTotal: number, uploaded: number) => void;
    stream?: boolean;
    sink?: string;
    decode_content?: boolean | string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
}

export interface ProxySettings {
    http?: string | null;
    https?: string | null;
    no?: string[];
}

function env(...names: string[]): string | null {
    for (const name of names) {
        const v = process.env[name];
        if (v !== undefined && v.trim() !== '') return v.trim();
    }
    return null;
}

/** Guzzle's Utils::isHostInNoProxy: `*`, the host itself, or a domain it ends in. */
export function isHostInNoProxy(host: string, noProxy: string[]): boolean {
    const name = host.toLowerCase().replace(/^\[|\]$/g, '');
    for (const raw of noProxy) {
        const area = raw.trim().toLowerCase().replace(/:\d+$/, '');
        if (area === '') continue;
        if (area === '*' || area === name) return true;
        const suffix = '.' + area.replace(/^\.+/, '');
        if (name.endsWith(suffix)) return true;
    }
    return false;
}

/** The proxy URL for a request, or null: the `proxy` option first, then the environment. */
export function proxyFor(scheme: 'http' | 'https', host: string, option: unknown = undefined): string | null {
    let settings: ProxySettings;
    if (typeof option === 'string') settings = { http: option, https: option };
    else if (option && typeof option === 'object') settings = option as ProxySettings;
    else
        settings = {
            http: env('HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'),
            https: env('HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'),
            no: (env('NO_PROXY', 'no_proxy') ?? '').replace(/ /g, '').split(',').filter(Boolean),
        };
    const proxy = settings[scheme] ?? null;
    if (!proxy) return null;
    if (settings.no && isHostInNoProxy(host, settings.no)) return null;
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(proxy) ? proxy : `http://${proxy}`;
}

function proxyAuthorization(proxy: URL): Record<string, string> {
    if (proxy.username === '' && proxy.password === '') return {};
    const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
    return { 'Proxy-Authorization': `Basic ${Buffer.from(credentials).toString('base64')}` };
}

/** Open a CONNECT tunnel through an HTTP proxy to host:port (curl's HTTPPROXYTUNNEL). */
function tunnel(proxy: URL, target: string, port: number, url: string, timeoutMs: number, started: number): Promise<net.Socket> {
    return new Promise((resolve, reject) => {
        let timer: NodeJS.Timeout | null = null;
        const settle = () => {
            if (timer) clearTimeout(timer);
        };
        const proxyPort = Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80));
        const authority = `${isIP(target) === 6 ? `[${target}]` : target}:${port}`;
        const req = (proxy.protocol === 'https:' ? https : http).request({
            host: proxy.hostname.replace(/^\[|\]$/g, ''),
            port: proxyPort,
            method: 'CONNECT',
            path: authority,
            headers: { Host: authority, ...proxyAuthorization(proxy) },
            agent: false,
        });
        if (timeoutMs > 0) {
            timer = setTimeout(() => {
                req.destroy();
                reject(curlError(28, `Connection timed out after ${Date.now() - started} milliseconds`, url));
            }, timeoutMs);
        }
        req.once('connect', (res, socket) => {
            settle();
            if (res.statusCode === 200) return resolve(socket);
            socket.destroy();
            reject(curlError(56, `CONNECT tunnel failed, response ${res.statusCode}`, url));
        });
        req.once('error', (error: NodeJS.ErrnoException) => {
            settle();
            const code = error.code ?? '';
            if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') reject(curlError(5, `Could not resolve proxy: ${proxy.hostname}`, url));
            else if (code === 'ECONNREFUSED') reject(curlError(7, `Failed to connect to ${proxy.hostname} port ${proxyPort}: Couldn't connect to server`, url));
            else reject(curlError(56, error.message, url));
        });
        req.end();
    });
}

function curlError(code: number, text: string, url: string): ConnectionException {
    return new ConnectionException(`cURL error ${code}: ${text} ${SEE} for ${url}`);
}

function resolvePins(options: TransportOptions): Map<string, string> {
    const pins = new Map<string, string>();
    const list = options.curl?.[CURLOPT_RESOLVE] ?? options.curl?.[String(CURLOPT_RESOLVE)];
    for (const entry of Array.isArray(list) ? list : []) {
        const m = /^\+?([^:]+):(\d+):(.+)$/.exec(String(entry));
        if (!m) continue;
        const ip = m[3].split(',')[0].replace(/^\[|\]$/g, '');
        pins.set(`${m[1].toLowerCase()}:${m[2]}`, ip);
    }
    return pins;
}

function fingerprintPin(options: TransportOptions): string | null {
    const pin = options.stream_context?.ssl?.peer_fingerprint;
    if (typeof pin === 'string') return pin.replace(/:/g, '').toLowerCase();
    if (pin && typeof pin === 'object' && typeof pin.sha256 === 'string') return pin.sha256.replace(/:/g, '').toLowerCase();
    return null;
}

function mapError(error: NodeJS.ErrnoException, url: string, host: string, port: number, elapsedMs: number): ConnectionException {
    const code = error.code ?? '';
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NONAME') return curlError(6, `Could not resolve host: ${host}`, url);
    if (code === 'ECONNREFUSED') return curlError(7, `Failed to connect to ${host} port ${port} after ${elapsedMs} ms: Couldn't connect to server`, url);
    if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return curlError(7, `Failed to connect to ${host} port ${port} after ${elapsedMs} ms: Network is unreachable`, url);
    if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') return curlError(60, `SSL: no alternative certificate subject name matches target host name '${host}'`, url);
    if (code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'SELF_SIGNED_CERT_IN_CHAIN') return curlError(60, 'SSL certificate problem: self-signed certificate', url);
    if (code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') return curlError(60, 'SSL certificate problem: unable to get local issuer certificate', url);
    if (code === 'CERT_HAS_EXPIRED') return curlError(60, 'SSL certificate problem: certificate has expired', url);
    if (/^(CERT_|ERR_TLS_CERT|UNABLE_TO_|INVALID_CA|ERR_SSL_.*CERTIFICATE)/.test(code)) return curlError(60, `SSL certificate problem: ${error.message}`, url);
    if (code.startsWith('ERR_SSL') || code === 'EPROTO') return curlError(35, `TLS connect error: ${error.message}`, url);
    if (code === 'ECONNRESET') return curlError(56, 'Recv failure: Connection reset by peer', url);
    if (code === 'EPIPE') return curlError(55, 'Send failure: Broken pipe', url);
    if (error.message === 'socket hang up') return curlError(52, 'Empty reply from server', url);
    return curlError(56, error.message, url);
}

function decoder(encoding: string): zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress | null {
    switch (encoding.trim().toLowerCase()) {
        case 'gzip':
        case 'x-gzip':
            return zlib.createGunzip();
        case 'deflate':
            return zlib.createInflate();
        case 'br':
            return zlib.createBrotliDecompress();
        default:
            return null;
    }
}

/** Send one request over the network (no redirects: the client follows those itself). */
export function sendOverNetwork(request: Request, options: TransportOptions): Promise<RawResponse> {
    const url = request.url();
    const parts = parseUri(url);
    if (parts.scheme !== 'http' && parts.scheme !== 'https') {
        return Promise.reject(curlError(1, `Protocol "${parts.scheme}" not supported`, url));
    }
    const secure = parts.scheme === 'https';
    const host = parts.host.replace(/^\[|\]$/g, '');
    const port = parts.port ?? (secure ? 443 : 80);
    const path = (parts.path === '' ? '/' : parts.path) + (parts.query !== '' ? '?' + parts.query : '');
    const pins = resolvePins(options);
    const pinned = pins.get(`${host}:${port}`);
    const pin = fingerprintPin(options);
    const decode = options.decode_content !== false;
    const started = Date.now();

    const headers: Record<string, string | string[]> = {};
    for (const [name, values] of request.headerList()) headers[name] = values.length === 1 ? values[0] : values;
    if (decode && !request.hasHeader('Accept-Encoding')) headers['Accept-Encoding'] = typeof options.decode_content === 'string' ? options.decode_content : 'deflate, gzip, br';

    const lookup: LookupFunction | undefined = pinned
        ? (_hostname, opts, callback) => {
              const family = isIP(pinned) || 4;
              // Later, as a DNS lookup answers. Answered at once, a connection that fails at once (IPv6 on a
              // server without it) does so before Node listens for the socket's errors, which ends the process.
              setImmediate(() => {
                  if ((opts as { all?: boolean }).all) (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: pinned, family }]);
                  else callback(null, pinned, family);
              });
          }
        : undefined;

    const proxyUrl = proxyFor(secure ? 'https' : 'http', host, options.proxy);
    const proxy = proxyUrl ? new URL(proxyUrl) : null;
    // Through a proxy, the pinned address (if any) is what the proxy is asked to reach.
    const target = pinned ?? host;

    const timeoutMs = Number(options.timeout ?? 0) * 1000;
    const connectMs = Number(options.connect_timeout ?? 0) * 1000;
    // Time already spent (the CONNECT tunnel) counts against both timeouts.
    const remaining = (ms: number) => (ms > 0 ? Math.max(1, ms - (Date.now() - started)) : 0);

    if (proxy && secure) {
        const tunnelMs = [timeoutMs, connectMs].filter((ms) => ms > 0).reduce((a, b) => Math.min(a, b), Infinity);
        return tunnel(proxy, target, port, url, Number.isFinite(tunnelMs) ? tunnelMs : 0, started).then((socket) =>
            send(() =>
                tls.connect({
                    socket,
                    servername: isIP(host) ? undefined : host,
                    rejectUnauthorized: pin === null && options.verify !== false,
                    ca: typeof options.verify === 'string' ? readFileSync(options.verify) : undefined,
                }),
            ),
        );
    }
    return send(null);

    function send(createConnection: (() => net.Socket) | null): Promise<RawResponse> {
    return new Promise<RawResponse>((resolve, reject) => {
        let settled = false;
        let connectTimer: NodeJS.Timeout | null = null;
        let totalTimer: NodeJS.Timeout | null = null;
        let received = 0;
        const clear = () => {
            if (connectTimer) clearTimeout(connectTimer);
            if (totalTimer) clearTimeout(totalTimer);
        };
        const fail = (error: unknown) => {
            clear();
            if (settled) return;
            settled = true;
            reject(error);
        };

        const transportOptions: https.RequestOptions = {
            method: request.method(),
            host,
            port,
            path,
            headers,
            lookup,
            agent: false,
        };
        if (proxy && !secure) {
            // Plain HTTP through a proxy: the absolute URL on the request line.
            const authority = `${isIP(target) === 6 ? `[${target}]` : target}:${port}`;
            transportOptions.host = proxy.hostname.replace(/^\[|\]$/g, '');
            transportOptions.port = Number(proxy.port || 80);
            transportOptions.path = `http://${authority}${path}`;
            transportOptions.lookup = undefined;
            transportOptions.headers = { Host: port === 80 ? parts.host : `${parts.host}:${port}`, ...headers, ...proxyAuthorization(proxy) };
        }
        if (createConnection) transportOptions.createConnection = createConnection;
        if (secure) {
            transportOptions.servername = isIP(host) ? undefined : host;
            transportOptions.rejectUnauthorized = pin === null && options.verify !== false;
            if (typeof options.verify === 'string') transportOptions.ca = readFileSync(options.verify);
        }

        const req = (secure ? https : http).request(transportOptions);

        if (timeoutMs > 0) {
            totalTimer = setTimeout(() => {
                req.destroy();
                fail(curlError(28, `Operation timed out after ${Date.now() - started} milliseconds with ${received} bytes received`, url));
            }, remaining(timeoutMs));
        }
        if (connectMs > 0) {
            connectTimer = setTimeout(() => {
                req.destroy();
                fail(curlError(28, `Connection timed out after ${Date.now() - started} milliseconds`, url));
            }, remaining(connectMs));
        }

        req.on('socket', (socket) => {
            const connected = () => {
                if (settled) return;
                if (connectTimer) clearTimeout(connectTimer);
                connectTimer = null;
                if (secure && pin !== null) {
                    const cert = (socket as TLSSocket).getPeerCertificate();
                    const actual = (cert?.fingerprint256 ?? '').replace(/:/g, '').toLowerCase();
                    if (actual !== pin) {
                        req.destroy();
                        fail(new ConnectionException('Error creating resource: [message] fopen(): peer_fingerprint match failure; [file] StreamHandler.php'));
                    }
                }
            };
            socket.once(secure ? 'secureConnect' : 'connect', connected);
        });

        req.on('error', (error: NodeJS.ErrnoException) => fail(mapError(error, url, host, port, Date.now() - started)));

        req.on('response', (res) => {
            const list: HeaderList = [];
            for (let i = 0; i < res.rawHeaders.length; i += 2) {
                const name = res.rawHeaders[i];
                const existing = list.find(([n]) => n.toLowerCase() === name.toLowerCase());
                if (existing) existing[1].push(res.rawHeaders[i + 1]);
                else list.push([name, [res.rawHeaders[i + 1]]]);
            }
            const total = Number(res.headers['content-length'] ?? 0) || 0;
            let body: Readable = res;
            const encoding = String(res.headers['content-encoding'] ?? '');
            const unzip = decode && encoding !== '' ? decoder(encoding) : null;
            if (unzip) {
                body = res.pipe(unzip);
                const enc = list.findIndex(([n]) => n.toLowerCase() === 'content-encoding');
                list.push(['x-encoded-content-encoding', list[enc][1]]);
                list.splice(enc, 1);
                const len = list.findIndex(([n]) => n.toLowerCase() === 'content-length');
                if (len !== -1) {
                    list.push(['x-encoded-content-length', list[len][1]]);
                    list.splice(len, 1);
                }
            }
            // With a decoder, size caps see the larger of the bytes received and the bytes
            // decoded, so a small compressed body can't expand without limit.
            let decoded = 0;
            const report = () => {
                if (!options.progress) return;
                try {
                    options.progress(total, Math.max(received, decoded), 0, 0);
                } catch (error) {
                    req.destroy();
                    body.destroy();
                    fail(error);
                }
            };
            res.on('data', (chunk: Buffer) => {
                received += chunk.length;
                report();
            });
            if (unzip) {
                unzip.on('data', (chunk: Buffer) => {
                    decoded += chunk.length;
                    report();
                });
            }
            body.on('error', (error: NodeJS.ErrnoException) => fail(mapError(error, url, host, port, Date.now() - started)));

            if (options.stream) {
                const out = new PassThrough();
                body.on('end', clear);
                body.pipe(out);
                settled = true;
                resolve({ status: res.statusCode ?? 0, reason: res.statusMessage, headers: list, body: '', stream: out });
                return;
            }
            const chunks: Buffer[] = [];
            const sink = typeof options.sink === 'string' ? createWriteStream(options.sink) : null;
            body.on('data', (chunk: Buffer) => {
                if (settled) return;
                if (sink) sink.write(chunk);
                else chunks.push(chunk);
            });
            body.on('end', () => {
                clear();
                if (settled) return;
                settled = true;
                const done = () => resolve({ status: res.statusCode ?? 0, reason: res.statusMessage, headers: list, body: Buffer.concat(chunks) });
                if (sink) sink.end(done);
                else done();
            });
        });

        const payload = request.bytes();
        if (payload.length > 0) req.write(payload);
        req.end();
    });
    }
}
