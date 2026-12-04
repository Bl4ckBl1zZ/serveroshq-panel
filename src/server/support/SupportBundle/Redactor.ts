/**
 * App\Support\SupportBundle\Redactor (app/Support/SupportBundle/Redactor.php): strips secrets
 * from what goes into a support bundle: by key name in arrays, and by value pattern in free text
 * such as log lines. When in doubt it redacts, since a bundle is meant to be shared.
 */
import { configFiles } from '@/server/config';
import { config } from '@/server/laravel/config';

const MASK = '[redacted]';

// A key whose name contains any of these is treated as a secret.
const KEYWORDS = 'key|secret|token|passw|pass|pwd|dsn|auth|cookie|credential|private|signature|salt|bearer|session_?id|_session';

// Config keys whose values are removed from logs word for word.
const CONFIG_KEYWORDS = 'key|secret|token|passw|dsn|private|salt|credential';

const NAME = String.raw`[A-Za-z0-9_.\-]*(?:${KEYWORDS})[A-Za-z0-9_.\-]*`;

/** preg_replace patterns, in PHP's order. JS `$` without the m flag is PCRE's `\z`. */
const PATTERNS: [RegExp, string][] = [
    // PEM private keys, whole, or up to the next log entry when the tail cut the end off.
    [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:.*?-----END [A-Z0-9 ]*PRIVATE KEY-----|.*?(?=\n\[\d{4}-|$))/gs, MASK],
    // A line of bare base64, such as the body of a key whose BEGIN line the tail cut off.
    [/^[A-Za-z0-9+/]{60,}={0,2}$/gm, MASK],
    // Credentials in URLs and DSNs: scheme://user:pass@host and scheme://token@host.
    [/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1' + MASK + '@'],
    // Authorization and cookie headers, to the end of the line.
    [/\b((?:Proxy-)?Authorization|Set-Cookie|Cookie)(\s*[:=]\s*)[^\r\n]+/gi, '$1$2' + MASK],
    [/\b(Bearer)(\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1$2' + MASK],
    // "password": "..." in JSON, including arrays and objects as values.
    [new RegExp(String.raw`("${NAME}"\s*:\s*)(\[[^\]\n]*\]|\{[^{}\n]*\}|"(?:[^"\\\n]|\\.)*"|[^,}\]\s]+)`, 'gi'), '$1"' + MASK + '"'],
    // 'password' => '...' in PHP dumps.
    [new RegExp(String.raw`(['"]?${NAME}['"]?\s*=>\s*)('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|[^\s,)\]]+)`, 'gi'), '$1' + MASK],
    // PASSWORD=..., token: ..., ?api_key=... in env files, headers and query strings.
    [new RegExp(String.raw`(?<![A-Za-z0-9_\-\/.\\])(${NAME})(\s*[=:]\s*)("[^"\n]*"|'[^'\n]*'|[^\s&,;"'<>]+)`, 'gi'), '$1$2' + MASK],
    // Token shapes that show up without a name next to them.
    [/\bbase64:[A-Za-z0-9+/]{16,}={0,2}/g, MASK],
    [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, MASK],
    [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,})/g, MASK],
    [/\b(?:sk|rk|pk|whsec)_(?:live|test)_[A-Za-z0-9]{10,}/g, MASK],
    [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, MASK],
    [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, MASK],
    [/\bsk-[A-Za-z0-9_-]{20,}/g, MASK],
];

const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

/** PHP turns "0", "12" array keys into ints. */
const intKey = (key: string): boolean => /^(0|-?[1-9]\d*)$/.test(key);

const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);

export class Redactor {
    static readonly MASK = MASK;

    private readonly known: string[];

    /** `known`: secret values to remove wherever they appear, such as APP_KEY. */
    constructor(known: Iterable<string> = []) {
        const values = [...known].filter((value) => bytes(value) >= 6);
        // Longest first, so a secret that contains another is removed whole.
        values.sort((a, b) => bytes(b) - bytes(a));
        this.known = [...new Set(values)];
    }

    /** Every secret-looking string value in the app's config, so it is removed if it turns up in a log. */
    static fromConfig(): Redactor {
        const all: Record<string, unknown> = {};
        for (const name of Object.keys(configFiles)) all[name] = config(name);

        return new Redactor(Redactor.secretsIn(all));
    }

    static sensitiveKey(key: string | number): boolean {
        return typeof key === 'string' && !intKey(key) && new RegExp(KEYWORDS, 'i').test(key);
    }

    array<T>(data: T): T {
        if (Array.isArray(data)) return data.map((value) => this.value(value)) as T;
        if (!isPlainObject(data)) return data;
        const clean: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(data)) {
            clean[key] = Redactor.sensitiveKey(key) && value !== null && value !== undefined && value !== '' && typeof value !== 'boolean' ? MASK : this.value(value);
        }

        return clean as T;
    }

    private value(value: unknown): unknown {
        if (Array.isArray(value) || isPlainObject(value)) return this.array(value);
        if (typeof value === 'string') return this.text(value);

        return value;
    }

    text(text: string): string {
        for (const secret of this.known) text = text.replaceAll(secret, MASK);
        for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement);

        return text;
    }

    // A config value like "password" or "App\\Models\\User" sits under a secret-sounding key
    // without being a secret; removing it everywhere would wreck the log.
    private static secretShaped(value: string): boolean {
        return bytes(value) >= 8 && !/[\s\\]|^\//.test(value) && (bytes(value) >= 16 || /\d/.test(value));
    }

    private static secretsIn(data: unknown, sensitive = false): string[] {
        const found: string[] = [];
        const entries: [string | number, unknown][] = Array.isArray(data) ? data.map((v, i) => [i, v]) : isPlainObject(data) ? Object.entries(data) : [];
        for (const [key, value] of entries) {
            const secret = typeof key === 'number' || intKey(key) ? sensitive : new RegExp(CONFIG_KEYWORDS, 'i').test(key);
            if (Array.isArray(value) || isPlainObject(value)) {
                found.push(...Redactor.secretsIn(value, secret));
            } else if (secret && typeof value === 'string' && Redactor.secretShaped(value)) {
                found.push(value);
            }
        }

        return found;
    }
}
