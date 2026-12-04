/**
 * App\Casts\WorkflowGraph: a workflow's graph as JSON, with the secret rules of
 * `http` nodes (`rules.url`, `rules.body`) stored as 'encrypted:' + Crypt::encryptString(v).
 *
 * Reading decrypts those values; writing encrypts every non-empty one. The stored
 * JSON is what PHP's json_encode wrote (`/` escaped as `\/`), so rows written by
 * either side read the same.
 */
import { decryptString, encryptString } from '@/server/laravel/encrypter';
import type { CastsAttributes } from '@/server/orm/casts';

export type WorkflowGraphValue = Record<string, unknown>;

export const PREFIX = 'encrypted:';

export const SECRET_RULES = ['url', 'body'] as const;

/** PHP json_encode() defaults: escaped slashes and non-ASCII as \uXXXX. */
export function phpJsonEncode(value: unknown): string {
    return JSON.stringify(value)
        .replace(/\//g, '\\/')
        .replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

const isArrayLike = (v: unknown): v is Record<string, unknown> | unknown[] => v !== null && typeof v === 'object';

/** WorkflowGraph::map(): apply `change` to every string secret rule of every http node. */
export function map(graph: WorkflowGraphValue, change: (value: string) => string): WorkflowGraphValue {
    const nodes = graph.nodes;
    if (!isArrayLike(nodes)) return graph;
    const out: WorkflowGraphValue = { ...graph };
    const mapped: Record<string, unknown> | unknown[] = Array.isArray(nodes) ? [...nodes] : { ...nodes };
    let changed = false;
    for (const [i, raw] of Object.entries(nodes)) {
        const node = (isArrayLike(raw) ? { ...raw } : { 0: raw }) as Record<string, unknown>;
        const rules = node.rules;
        if (node.kind !== 'http' || !isArrayLike(rules)) continue;
        const nextRules = { ...(rules as Record<string, unknown>) };
        for (const rule of SECRET_RULES) {
            const v = nextRules[rule];
            if (typeof v === 'string') nextRules[rule] = change(v);
        }
        (mapped as Record<string, unknown>)[i] = { ...node, rules: nextRules };
        changed = true;
    }
    if (changed) out.nodes = mapped;
    return out;
}

export const WorkflowGraph: CastsAttributes<WorkflowGraphValue | null, WorkflowGraphValue | null> & {
    readonly PREFIX: string;
    readonly SECRET_RULES: readonly string[];
    map: typeof map;
} = {
    PREFIX,
    SECRET_RULES,
    map,

    get(_model, _key, value) {
        let graph: unknown = null;
        if (typeof value === 'string') {
            try {
                graph = JSON.parse(value);
            } catch {
                graph = null;
            }
        }
        if (!isArrayLike(graph)) return null;
        return map(graph as WorkflowGraphValue, (v) => (v.startsWith(PREFIX) ? decryptString(v.slice(PREFIX.length)) : v));
    },

    set(_model, _key, value) {
        if (!isArrayLike(value)) return null;
        return phpJsonEncode(map(value as WorkflowGraphValue, (v) => (v === '' ? v : PREFIX + encryptString(v))));
    },
};
