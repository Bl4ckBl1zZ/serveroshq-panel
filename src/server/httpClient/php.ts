/**
 * The PHP functions the HTTP client relies on, with PHP's exact output:
 * `json_encode` (escaped slashes and \u escapes, as Guzzle sends), `http_build_query`
 * (RFC 3986 for queries, RFC 1738 for forms), `parse_str`, `Str::is` and `data_get`.
 *
 *   phpJsonEncode({ url: 'https://a/b' })        // '{"url":"https:\/\/a\/b"}'
 *   httpBuildQuery({ a: 'b c', t: true })         // 'a=b%20c&t=1'
 *   strIs('api.github.com/*', url)
 */

/** PHP `json_encode($value)` with default flags: `/` becomes `\/`, non-ASCII becomes `\uXXXX`. */
export function phpJsonEncode(value: unknown): string {
    const json = JSON.stringify(value === undefined ? null : value);
    if (json === undefined) return 'null';
    return json.replace(/\//g, '\\/').replace(/[\u0080-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

/** PHP `rawurlencode` (RFC 3986): everything but A-Z a-z 0-9 - _ . ~ is percent-encoded. */
export function rawurlencode(value: string): string {
    return encodeURIComponent(value).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/** PHP `urlencode` (RFC 1738): like rawurlencode, but space is `+` and `~` is encoded. */
export function urlencode(value: string): string {
    return rawurlencode(value).replace(/%20/g, '+').replace(/~/g, '%7E');
}

function scalarString(value: unknown): string {
    if (value === true) return '1';
    if (value === false) return '0';
    if (typeof value === 'number') {
        if (Number.isNaN(value)) return 'NAN';
        if (value === Infinity) return 'INF';
        if (value === -Infinity) return '-INF';
    }
    return String(value);
}

/**
 * PHP `http_build_query($data, '', '&', $encType)`. Nulls are skipped, booleans become
 * 1/0, nested arrays become `key[sub]` (brackets encoded).
 */
export function httpBuildQuery(data: unknown, encType: 'RFC3986' | 'RFC1738' = 'RFC1738'): string {
    const enc = encType === 'RFC3986' ? rawurlencode : urlencode;
    const parts: string[] = [];
    const walk = (value: unknown, prefix: string): void => {
        if (value === null || value === undefined) return;
        if (typeof value === 'object') {
            const entries = Array.isArray(value) ? value.map((v, i) => [String(i), v] as const) : Object.entries(value as Record<string, unknown>);
            for (const [k, v] of entries) walk(v, prefix === '' ? k : `${prefix}[${k}]`);
            return;
        }
        parts.push(`${enc(prefix)}=${enc(scalarString(value))}`);
    };
    if (data !== null && typeof data === 'object') {
        const entries = Array.isArray(data) ? data.map((v, i) => [String(i), v] as const) : Object.entries(data as Record<string, unknown>);
        for (const [k, v] of entries) walk(v, k);
    }
    return parts.join('&');
}

function decodeComponent(value: string): string {
    const plus = value.replace(/\+/g, ' ');
    try {
        return decodeURIComponent(plus);
    } catch {
        return plus.replace(/%([0-9a-f]{2})/gi, (m, h: string) => {
            try {
                return decodeURIComponent(m);
            } catch {
                return String.fromCharCode(parseInt(h, 16));
            }
        });
    }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PhpArray = Record<string, any>;

/** PHP `parse_str`: `a[b][]=1&c=2` into nested arrays. Lists come back as JS arrays. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseStr(query: string): Record<string, any> {
    const root: PhpArray = {};
    for (const pair of query.split('&')) {
        if (pair === '') continue;
        const eq = pair.indexOf('=');
        const rawKey = decodeComponent(eq === -1 ? pair : pair.slice(0, eq));
        const value = eq === -1 ? '' : decodeComponent(pair.slice(eq + 1));
        const open = rawKey.indexOf('[');
        let base = open > 0 ? rawKey.slice(0, open) : rawKey;
        base = base.replace(/^\s+/, '').replace(/[ .]/g, '_');
        if (base === '') continue;
        const keys: string[] = [base];
        if (open > 0) {
            const rest = rawKey.slice(open);
            const re = /\[([^\]]*)\]/g;
            let m: RegExpExecArray | null;
            let consumed = 0;
            while ((m = re.exec(rest)) !== null && m.index === consumed) {
                keys.push(m[1]);
                consumed = m.index + m[0].length;
            }
        }
        let cur: PhpArray = root;
        for (let i = 0; i < keys.length; i++) {
            let key = keys[i];
            const last = i === keys.length - 1;
            if (key === '') {
                const numeric = Object.keys(cur).filter((k) => /^\d+$/.test(k)).map(Number);
                key = String(numeric.length ? Math.max(...numeric) + 1 : 0);
            }
            if (last) {
                cur[key] = value;
            } else {
                if (cur[key] === null || typeof cur[key] !== 'object') cur[key] = {};
                cur = cur[key];
            }
        }
    }
    return listify(root) as PhpArray;
}

/** Turn objects whose keys are 0..n-1 into arrays, as PHP lists json_encode as arrays. */
function listify(value: unknown): unknown {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
    const obj = value as PhpArray;
    for (const k of Object.keys(obj)) obj[k] = listify(obj[k]);
    const keys = Object.keys(obj);
    if (keys.length > 0 && keys.every((k, i) => k === String(i))) return keys.map((k) => obj[k]);
    return obj;
}

/** Laravel `Str::is($pattern, $value)`: `*` is a wildcard, the whole string must match. */
export function strIs(pattern: string | string[], value: string, ignoreCase = false): boolean {
    for (const p of Array.isArray(pattern) ? pattern : [pattern]) {
        if (p === '*' || p === value) return true;
        if (ignoreCase && p.toLowerCase() === value.toLowerCase()) return true;
        const source = p.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/\\\*/g, '.*');
        if (new RegExp(`^${source}$`, ignoreCase ? 'isu' : 'su').test(value)) return true;
    }
    return false;
}

/** Laravel `data_get` with dot paths and `*` wildcards. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function dataGet(target: unknown, key: string | number | null | undefined, fallback?: unknown): any {
    if (key === null || key === undefined) return target;
    const segments = String(key).split('.');
    let cur: unknown = target;
    for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];
        if (segment === '*') {
            if (cur === null || typeof cur !== 'object') return typeof fallback === 'function' ? fallback() : fallback;
            const values = Object.values(cur as PhpArray);
            const rest = segments.slice(i + 1).join('.');
            const out = rest === '' ? values : values.map((v) => dataGet(v, rest, fallback));
            return segments.slice(i + 1).includes('*') ? out.flat() : out;
        }
        if (cur !== null && typeof cur === 'object' && segment in (cur as PhpArray)) {
            cur = (cur as PhpArray)[segment];
        } else {
            return typeof fallback === 'function' ? fallback() : fallback;
        }
    }
    return cur;
}
