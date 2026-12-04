/**
 * PSR-7-ish building blocks shared by the client Request and Response: an ordered,
 * case-insensitive header bag and Guzzle's Uri normalisation (lowercase scheme and
 * host, default port dropped, invalid characters percent-encoded, `..` kept as is).
 *
 *   normalizeUrl('https://X.TEST:443/p/../a b?x=1 2')   // 'https://x.test/p/../a%20b?x=1%202'
 */

export type HeaderList = [string, string[]][];

export class Headers {
    private list: HeaderList;

    constructor(list: HeaderList = []) {
        this.list = list.map(([n, v]) => [n, [...v]]);
    }

    private index(name: string): number {
        const lower = name.toLowerCase();
        return this.list.findIndex(([n]) => n.toLowerCase() === lower);
    }

    has(name: string): boolean {
        return this.index(name) !== -1;
    }

    get(name: string): string[] {
        const i = this.index(name);
        return i === -1 ? [] : [...this.list[i][1]];
    }

    line(name: string): string {
        return this.get(name).join(', ');
    }

    /** Replace (keeps the position of an existing header, like PSR-7 withHeader). */
    set(name: string, value: string | string[]): this {
        const values = Array.isArray(value) ? value : [value];
        const i = this.index(name);
        if (i === -1) this.list.push([name, values]);
        else this.list[i] = [name, values];
        return this;
    }

    add(name: string, value: string | string[]): this {
        const values = Array.isArray(value) ? value : [value];
        const i = this.index(name);
        if (i === -1) this.list.push([name, values]);
        else this.list[i][1].push(...values);
        return this;
    }

    remove(name: string): this {
        const lower = name.toLowerCase();
        this.list = this.list.filter(([n]) => n.toLowerCase() !== lower);
        return this;
    }

    entries(): HeaderList {
        return this.list.map(([n, v]) => [n, [...v]]);
    }

    /** PSR `getHeaders()`: original names to value lists. */
    toObject(): Record<string, string[]> {
        const out: Record<string, string[]> = {};
        for (const [n, v] of this.list) out[n] = [...v];
        return out;
    }

    clone(): Headers {
        return new Headers(this.list);
    }
}

export interface UriParts {
    scheme: string;
    userInfo: string;
    host: string;
    port: number | null;
    path: string;
    query: string;
    fragment: string;
}

const DEFAULT_PORTS: Record<string, number> = { http: 80, https: 443 };

function filter(value: string, extra: string): string {
    const allowed = new RegExp(`(?:[^a-zA-Z0-9_\\-.~!$&'()*+,;=%:@/${extra}]+|%(?![A-Fa-f0-9]{2}))`, 'gu');
    return value.replace(allowed, (m) => encodeURIComponent(m).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()));
}

export function parseUri(url: string): UriParts {
    const m = /^(?:([a-zA-Z][a-zA-Z0-9+.-]*):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/su.exec(url);
    if (!m) throw new Error(`Unable to parse URI: ${url}`);
    const scheme = (m[1] ?? '').toLowerCase();
    let authority = m[2] ?? '';
    let userInfo = '';
    const at = authority.lastIndexOf('@');
    if (at !== -1) {
        userInfo = authority.slice(0, at);
        authority = authority.slice(at + 1);
    }
    let host = authority;
    let port: number | null = null;
    const portMatch = /^(.*):(\d*)$/su.exec(authority);
    if (portMatch && !(authority.startsWith('[') && !authority.includes(']:'))) {
        host = portMatch[1];
        port = portMatch[2] === '' ? null : Number(portMatch[2]);
    }
    host = host.toLowerCase();
    if (port !== null && DEFAULT_PORTS[scheme] === port) port = null;
    return { scheme, userInfo, host, port, path: filter(m[3] ?? '', ''), query: filter(m[4] ?? '', '?'), fragment: filter(m[5] ?? '', '?') };
}

export function composeUri(parts: UriParts): string {
    let out = '';
    if (parts.scheme !== '') out += parts.scheme + ':';
    const authority = (parts.userInfo !== '' ? parts.userInfo + '@' : '') + parts.host + (parts.port !== null ? ':' + parts.port : '');
    if (authority !== '' || parts.scheme === 'file') out += '//' + authority;
    let path = parts.path;
    if (authority !== '' && path !== '' && !path.startsWith('/')) path = '/' + path;
    out += path;
    if (parts.query !== '') out += '?' + parts.query;
    if (parts.fragment !== '') out += '#' + parts.fragment;
    return out;
}

/** Guzzle's `(string) new Uri($url)`. */
export function normalizeUrl(url: string): string {
    return composeUri(parseUri(url));
}

/** The URL with its query replaced (Guzzle's `query` request option). */
export function withQuery(url: string, query: string): string {
    const parts = parseUri(url);
    parts.query = filter(query, '?');
    return composeUri(parts);
}

/** `Host` header value: host, plus the port when it isn't the default. */
export function hostHeader(url: string): string {
    const parts = parseUri(url);
    return parts.host + (parts.port !== null ? ':' + parts.port : '');
}

/** RFC 3986 reference resolution (Guzzle UriResolver), for redirects. */
export function resolveUri(base: string, ref: string): string {
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(ref)) return normalizeUrl(ref);
    try {
        return normalizeUrl(new URL(ref, base).toString());
    } catch {
        return normalizeUrl(ref);
    }
}
