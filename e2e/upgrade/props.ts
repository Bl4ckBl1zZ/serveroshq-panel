/**
 * Compares the Inertia props the PHP panel gave for a page with what Next gives for the same
 * page and data. `shape` lists missing keys and type changes (a number that became a string, an
 * array that became an object): the class of bug a database driver
 * change brings. `values` lists the rest, for reading: relative times, data that moved on between
 * the two runs (null on one side), props only Next sends.
 */
export interface PropsDiff {
    shape: string[];
    values: string[];
}

/** Props that change from one render to the next on either app. */
const VOLATILE = /(^|\.)(request|csrf_token|nonce|version|panelVersion|celebrate|ago|now|serverTime|checkedAgo|generatedAt|expires_at|challenge)$/i;

function kind(v: unknown): string {
    if (v === null || v === undefined) return 'null';
    if (Array.isArray(v)) return 'array';
    return typeof v;
}

export function diffProps(php: unknown, next: unknown, at = '', out: PropsDiff = { shape: [], values: [] }): PropsDiff {
    if (VOLATILE.test(at)) return out;
    const a = kind(php);
    const b = kind(next);
    if (a !== b && (a === 'null' || b === 'null')) {
        // Data that moved on between the two runs (a monitor checked, a token used): a value change.
        out.values.push(`${at}: ${JSON.stringify(php)?.slice(0, 60)} vs ${JSON.stringify(next)?.slice(0, 60)}`);
        return out;
    }
    if (a !== b) {
        // An empty PHP array is `[]` in JSON whatever it held; an empty object can come out as [] too.
        const emptyish = (k: string, v: unknown) => (k === 'array' && (v as unknown[]).length === 0) || (k === 'object' && Object.keys(v as object).length === 0);
        if (!(emptyish(a, php) && emptyish(b, next))) out.shape.push(`${at || '(root)'}: ${a} on PHP, ${b} on Next (${JSON.stringify(php)?.slice(0, 60)} vs ${JSON.stringify(next)?.slice(0, 60)})`);
        return out;
    }
    if (a === 'array') {
        const pa = php as unknown[];
        const na = next as unknown[];
        if (pa.length !== na.length) out.values.push(`${at}: ${pa.length} items on PHP, ${na.length} on Next`);
        for (let i = 0; i < Math.min(pa.length, na.length); i++) diffProps(pa[i], na[i], `${at}.${i}`, out);
        return out;
    }
    if (a === 'object') {
        const po = php as Record<string, unknown>;
        const no = next as Record<string, unknown>;
        for (const k of Object.keys(po)) {
            const p = at ? `${at}.${k}` : k;
            if (VOLATILE.test(p)) continue;
            if (!(k in no)) out.shape.push(`${p}: missing on Next`);
            else diffProps(po[k], no[k], p, out);
        }
        // Extra props on Next break nothing a page reads; they are listed, not failed on.
        for (const k of Object.keys(no)) if (!(k in po) && !VOLATILE.test(at ? `${at}.${k}` : k)) out.values.push(`${at ? `${at}.${k}` : k}: only on Next`);
        return out;
    }
    if (php !== next) out.values.push(`${at}: ${JSON.stringify(php)?.slice(0, 80)} vs ${JSON.stringify(next)?.slice(0, 80)}`);
    return out;
}
